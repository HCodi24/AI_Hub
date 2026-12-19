use crate::core::process::{configure_hidden, git_output, run_with_timeout};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::{io::AsyncWriteExt, process::Command};

const CI_RUNNING_TTL: Duration = Duration::from_secs(10);
const CI_IDLE_TTL: Duration = Duration::from_secs(20);
const CI_UNAUTH_IDLE_TTL: Duration = Duration::from_secs(45);
const CI_FORCE_MIN_GAP: Duration = Duration::from_secs(3);
const CI_HTTP_TIMEOUT: Duration = Duration::from_secs(6);
const TOKEN_CMD_TIMEOUT: Duration = Duration::from_secs(3);
const TOKEN_CACHE_TTL: Duration = Duration::from_secs(10 * 60);
const MAX_RATE_LIMIT_BACKOFF: Duration = Duration::from_secs(15 * 60);
const CI_JOBS_RETRY: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GitCiStatus {
    /// `"running"` | `"failure"` | `"success"`
    pub(super) state: &'static str,
    pub(super) active_count: u32,
    pub(super) workflow_name: String,
    pub(super) html_url: String,
    pub(super) updated_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    failure_step: Option<GitCiFailureStep>,
    #[serde(skip)]
    failed_run: Option<FailedRun>,
    #[serde(skip)]
    jobs_retry_at: Option<Instant>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct GitCiFailureStep {
    name: String,
    log_url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FailedRun {
    id: u64,
    attempt: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
struct GitHubRepo {
    owner: String,
    name: String,
}

#[derive(Clone)]
struct CiCacheEntry {
    in_flight: bool,
    last_started: Instant,
    last_completed: Option<Instant>,
    backoff_until: Option<Instant>,
    etag: Option<String>,
    authenticated: bool,
    status: Option<GitCiStatus>,
}

impl CiCacheEntry {
    fn new_in_flight(now: Instant) -> Self {
        Self {
            in_flight: true,
            last_started: now,
            last_completed: None,
            backoff_until: None,
            etag: None,
            authenticated: false,
            status: None,
        }
    }

    fn ttl(&self) -> Duration {
        if self
            .status
            .as_ref()
            .is_some_and(|status| status.state == "running")
        {
            CI_RUNNING_TTL
        } else if self.authenticated {
            CI_IDLE_TTL
        } else {
            CI_UNAUTH_IDLE_TTL
        }
    }
}

#[derive(Clone)]
struct TokenCache {
    token: Option<String>,
    checked_at: Instant,
}

static CI_CACHE: OnceLock<Mutex<HashMap<(PathBuf, String), CiCacheEntry>>> = OnceLock::new();
static TOKEN_CACHE: OnceLock<Mutex<Option<TokenCache>>> = OnceLock::new();
static HTTP_CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();

#[derive(Debug, Deserialize)]
struct WorkflowRunsResponse {
    #[serde(default)]
    workflow_runs: Vec<WorkflowRun>,
}

#[derive(Debug, Deserialize)]
struct WorkflowRun {
    id: Option<u64>,
    run_attempt: Option<u64>,
    #[serde(default)]
    workflow_id: Option<u64>,
    #[serde(default)]
    name: Option<String>,
    #[serde(default)]
    head_sha: Option<String>,
    #[serde(default)]
    status: Option<String>,
    #[serde(default)]
    conclusion: Option<String>,
    #[serde(default)]
    html_url: Option<String>,
    #[serde(default)]
    updated_at: Option<String>,
}

#[derive(Deserialize)]
struct WorkflowJobsResponse {
    total_count: u64,
    jobs: Vec<WorkflowJob>,
}

#[derive(Deserialize)]
struct WorkflowJob {
    conclusion: Option<String>,
    html_url: Option<String>,
    #[serde(default)]
    steps: Vec<WorkflowStep>,
}

#[derive(Deserialize)]
struct WorkflowStep {
    name: String,
    conclusion: Option<String>,
    number: u64,
}

fn http_client() -> Option<&'static reqwest::Client> {
    HTTP_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(CI_HTTP_TIMEOUT)
                .user_agent("MutiS")
                .build()
                .ok()
        })
        .as_ref()
}

/// Reads the cached GitHub Actions status for `(dir, branch)` without blocking.
/// When `spawn_refresh` is true and the cache entry is missing or stale, spawns a background
/// check so subsequent polls pick up fresh status without slowing down local Git inspection.
pub(super) fn ci_status_for(
    dir: &Path,
    branch: Option<&str>,
    remote: Option<&str>,
    spawn_refresh: bool,
    force: bool,
) -> Option<GitCiStatus> {
    let branch = branch.map(str::trim).filter(|b| !b.is_empty())?;
    let key = (dir.to_path_buf(), branch.to_owned());
    let cache = CI_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let now = Instant::now();

    let (cached_status, should_spawn, etag) = {
        let Ok(mut guard) = cache.lock() else {
            return None;
        };
        match guard.get_mut(&key) {
            Some(entry) => {
                let status = entry.status.clone();
                let in_backoff = entry.backoff_until.is_some_and(|until| now < until);
                let elapsed = entry
                    .last_completed
                    .unwrap_or(entry.last_started)
                    .elapsed();
                let due = if force {
                    elapsed >= CI_FORCE_MIN_GAP
                } else {
                    elapsed >= entry.ttl()
                };
                if spawn_refresh && !entry.in_flight && !in_backoff && due {
                    entry.in_flight = true;
                    entry.last_started = now;
                    (status, true, entry.etag.clone())
                } else {
                    (status, false, None)
                }
            }
            None => {
                if spawn_refresh {
                    guard.insert(key.clone(), CiCacheEntry::new_in_flight(now));
                    (None, true, None)
                } else {
                    (None, false, None)
                }
            }
        }
    };

    if should_spawn {
        let previous = cached_status.clone();
        let dir_owned = dir.to_path_buf();
        let branch_owned = branch.to_owned();
        let remote_owned = remote.map(str::to_owned);
        tokio::spawn(async move {
            refresh_ci_entry(dir_owned, branch_owned, remote_owned, etag, previous).await;
        });
    }

    cached_status
}

/// Triggers an immediate (debounced) background CI refresh, e.g. after pushing or manual refresh.
pub(super) fn trigger_ci_refresh(dir: &Path, branch: Option<&str>, remote: Option<&str>) {
    let _ = ci_status_for(dir, branch, remote, true, true);
}

async fn refresh_ci_entry(
    dir: PathBuf,
    branch: String,
    remote: Option<String>,
    etag: Option<String>,
    previous: Option<GitCiStatus>,
) {
    let key = (dir.clone(), branch.clone());
    let Some(repo) = resolve_github_repo(&dir, remote.as_deref()).await else {
        finish_ci_entry(&key, CiFetchOutcome::NoGitHubRepo);
        return;
    };

    let outcome = fetch_github_ci(&repo, &branch, etag, previous).await;
    finish_ci_entry(&key, outcome);
}

enum CiFetchOutcome {
    NoGitHubRepo,
    Updated {
        status: Option<GitCiStatus>,
        etag: Option<String>,
        authenticated: bool,
    },
    RateLimited { backoff: Duration },
    TransientError,
}

fn finish_ci_entry(key: &(PathBuf, String), outcome: CiFetchOutcome) {
    let cache = CI_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let Ok(mut guard) = cache.lock() else {
        return;
    };
    let now = Instant::now();
    let entry = guard
        .entry(key.clone())
        .or_insert_with(|| CiCacheEntry::new_in_flight(now));
    entry.in_flight = false;
    entry.last_completed = Some(now);

    match outcome {
        CiFetchOutcome::NoGitHubRepo => {
            entry.status = None;
            entry.etag = None;
            entry.authenticated = false;
            entry.backoff_until = Some(now + Duration::from_secs(300));
        }
        CiFetchOutcome::Updated {
            status,
            etag,
            authenticated,
        } => {
            entry.status = status;
            entry.etag = etag;
            entry.authenticated = authenticated;
            entry.backoff_until = None;
        }
        CiFetchOutcome::RateLimited { backoff } => {
            entry.backoff_until = Some(now + backoff.min(MAX_RATE_LIMIT_BACKOFF));
        }
        CiFetchOutcome::TransientError => {
            entry.backoff_until = Some(now + Duration::from_secs(60));
        }
    }
}

async fn resolve_github_repo(dir: &Path, preferred_remote: Option<&str>) -> Option<GitHubRepo> {
    let candidates: [&str; 2] = match preferred_remote.filter(|r| !r.is_empty() && !r.starts_with('-')) {
        Some(remote) if remote != "origin" => [remote, "origin"],
        Some(remote) => [remote, ""],
        None => ["origin", ""],
    };

    for remote in candidates {
        if remote.is_empty() {
            continue;
        }
        let Ok(output) = git_output(dir, &["remote", "get-url", remote]).await else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        let url = String::from_utf8_lossy(&output.stdout);
        if let Some(repo) = parse_github_remote(url.trim()) {
            return Some(repo);
        }
    }
    None
}

fn parse_github_remote(raw: &str) -> Option<GitHubRepo> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let path_part = if let Some(rest) = trimmed.strip_prefix("git@") {
        let (host, path) = rest.split_once(':')?;
        if !host.eq_ignore_ascii_case("github.com") {
            return None;
        }
        path
    } else if let Some((_, rest)) = trimmed.split_once("://") {
        let (authority, path) = rest.split_once('/')?;
        let host_port = authority.rsplit('@').next().unwrap_or(authority);
        let host = host_port.split(':').next().unwrap_or(host_port);
        if !host.eq_ignore_ascii_case("github.com") {
            return None;
        }
        path
    } else {
        return None;
    };

    let clean_path = path_part.trim_start_matches('/').trim_end_matches('/');
    let mut segments = clean_path.split('/');
    let owner = segments.next()?;
    let raw_repo = segments.next()?;
    if segments.next().is_some() {
        return None;
    }
    let repo = raw_repo.strip_suffix(".git").unwrap_or(raw_repo);
    if !is_valid_github_segment(owner) || !is_valid_github_segment(repo) {
        return None;
    }
    Some(GitHubRepo {
        owner: owner.to_owned(),
        name: repo.to_owned(),
    })
}

fn is_valid_github_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

async fn resolve_github_token() -> Option<String> {
    let cache = TOKEN_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some(entry) = guard.as_ref() {
            if entry.checked_at.elapsed() < TOKEN_CACHE_TTL {
                return entry.token.clone();
            }
        }
    }

    let token = match read_gh_cli_token().await {
        Some(t) => Some(t),
        None => read_git_credential_token().await,
    };

    if let Ok(mut guard) = cache.lock() {
        *guard = Some(TokenCache {
            token: token.clone(),
            checked_at: Instant::now(),
        });
    }
    token
}

fn invalidate_token_cache() {
    let cache = TOKEN_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = cache.lock() {
        *guard = None;
    }
}

async fn read_gh_cli_token() -> Option<String> {
    let mut command = Command::new("gh");
    command
        .args(["auth", "token", "--hostname", "github.com"])
        .stdin(Stdio::null())
        .env("GH_PROMPT_DISABLED", "1");
    configure_hidden(&mut command);
    let output = run_with_timeout(&mut command, TOKEN_CMD_TIMEOUT)
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (!token.is_empty()).then_some(token)
}

async fn read_git_credential_token() -> Option<String> {
    let mut command = Command::new("git");
    command
        .args(["credential", "fill"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GCM_GUI_PROMPT", "false")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .kill_on_drop(true);
    configure_hidden(&mut command);

    let mut child = command.spawn().ok()?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin
            .write_all(b"protocol=https\nhost=github.com\n\n")
            .await;
        let _ = stdin.shutdown().await;
    }
    let output = tokio::time::timeout(TOKEN_CMD_TIMEOUT, child.wait_with_output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_git_credential_password(&String::from_utf8_lossy(&output.stdout))
}

fn parse_git_credential_password(stdout: &str) -> Option<String> {
    for line in stdout.lines() {
        if let Some(password) = line.strip_prefix("password=") {
            let trimmed = password.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_owned());
            }
        }
    }
    None
}

async fn fetch_github_ci(
    repo: &GitHubRepo,
    branch: &str,
    mut etag: Option<String>,
    previous: Option<GitCiStatus>,
) -> CiFetchOutcome {
    let mut token = resolve_github_token().await;
    let mut response =
        send_github_runs_request(repo, branch, token.as_deref(), etag.as_deref()).await;
    if matches!(response, RawGitHubResponse::Unauthorized) && token.is_some() {
        invalidate_token_cache();
        // Retry once without a token in case the repo is public and the local token expired.
        token = None;
        etag = None;
        response = send_github_runs_request(repo, branch, None, None).await;
    }

    let (mut status, next_etag) = match response {
        RawGitHubResponse::NotModified => (previous, etag),
        RawGitHubResponse::Ok { runs, etag } => {
            let mut status = summarize_workflow_runs(&runs);
            if let Some(status) = status.as_mut() {
                reuse_failure_step(status, previous.as_ref());
            }
            (status, etag)
        }
        RawGitHubResponse::RateLimited(backoff) => return CiFetchOutcome::RateLimited { backoff },
        RawGitHubResponse::NotFound | RawGitHubResponse::Unauthorized => (None, None),
        RawGitHubResponse::Error => return CiFetchOutcome::TransientError,
    };
    if let Some(status) = status.as_mut() {
        refresh_failure_step(repo, status, token.as_deref()).await;
    }
    CiFetchOutcome::Updated {
        status,
        etag: next_etag,
        authenticated: token.is_some(),
    }
}

fn reuse_failure_step(status: &mut GitCiStatus, previous: Option<&GitCiStatus>) {
    if let Some(previous) = previous
        .filter(|previous| status.failed_run.is_some() && status.failed_run == previous.failed_run)
    {
        status.failure_step.clone_from(&previous.failure_step);
        status.jobs_retry_at = previous.jobs_retry_at;
    }
}

async fn refresh_failure_step(repo: &GitHubRepo, status: &mut GitCiStatus, token: Option<&str>) {
    let Some(run) = status.failed_run else {
        return;
    };
    if status.failure_step.is_some() || status.jobs_retry_at.is_some_and(|at| Instant::now() < at) {
        return;
    }
    let result = tokio::time::timeout(CI_HTTP_TIMEOUT, fetch_failure_step(repo, run, token))
        .await
        .unwrap_or(Err(CI_JOBS_RETRY));
    match result {
        Ok(Some(step)) => {
            status.failure_step = Some(step);
            status.jobs_retry_at = None;
        }
        Ok(None) => status.jobs_retry_at = Some(Instant::now() + CI_JOBS_RETRY),
        Err(backoff) => status.jobs_retry_at = Some(Instant::now() + backoff),
    }
}

async fn fetch_failure_step(
    repo: &GitHubRepo,
    run: FailedRun,
    token: Option<&str>,
) -> Result<Option<GitCiFailureStep>, Duration> {
    let client = http_client().ok_or(CI_JOBS_RETRY)?;
    let url = format!(
        "https://api.github.com/repos/{}/{}/actions/runs/{}/attempts/{}/jobs",
        repo.owner, repo.name, run.id, run.attempt
    );
    let mut page = 1_u64;
    let mut checked = 0_u64;
    loop {
        let response = github_get(client, &url, token)
            .query(&[("per_page", 100_u64), ("page", page)])
            .send()
            .await
            .map_err(|_| CI_JOBS_RETRY)?;
        if !response.status().is_success() {
            let backoff = if github_rate_limited(&response) {
                CI_JOBS_RETRY.max(rate_limit_backoff(response.headers()))
            } else {
                CI_JOBS_RETRY
            };
            return Err(backoff);
        }
        let body = response
            .json::<WorkflowJobsResponse>()
            .await
            .map_err(|_| CI_JOBS_RETRY)?;
        if let Some(step) = find_failure_step(&body.jobs) {
            return Ok(Some(step));
        }
        checked += body.jobs.len() as u64;
        if body.jobs.is_empty() || checked >= body.total_count {
            return Ok(None);
        }
        page += 1;
    }
}

fn find_failure_step(jobs: &[WorkflowJob]) -> Option<GitCiFailureStep> {
    jobs.iter()
        .filter(|job| is_failure_conclusion(job.conclusion.as_deref()))
        .find_map(|job| {
            let url = job
                .html_url
                .as_deref()
                .filter(|url| is_safe_github_url(url))?;
            let mut url = reqwest::Url::parse(url).ok()?;
            let step = job.steps.iter().find(|step| {
                is_failure_conclusion(step.conclusion.as_deref())
                    && step.number > 0
                    && !step.name.trim().is_empty()
            })?;
            url.set_fragment(Some(&format!("step:{}:1", step.number)));
            Some(GitCiFailureStep {
                name: step.name.trim().to_owned(),
                log_url: url.to_string(),
            })
        })
}

enum RawGitHubResponse {
    Ok {
        runs: Vec<WorkflowRun>,
        etag: Option<String>,
    },
    NotModified,
    Unauthorized,
    NotFound,
    RateLimited(Duration),
    Error,
}

fn github_get(client: &reqwest::Client, url: &str, token: Option<&str>) -> reqwest::RequestBuilder {
    let request = client
        .get(url)
        .header("Accept", "application/vnd.github+json")
        .header("X-GitHub-Api-Version", "2022-11-28");
    match token {
        Some(token) => request.bearer_auth(token),
        None => request,
    }
}

async fn send_github_runs_request(
    repo: &GitHubRepo,
    branch: &str,
    token: Option<&str>,
    etag: Option<&str>,
) -> RawGitHubResponse {
    let Some(client) = http_client() else {
        return RawGitHubResponse::Error;
    };
    let url = format!(
        "https://api.github.com/repos/{}/{}/actions/runs",
        repo.owner, repo.name
    );
    let mut request =
        github_get(client, &url, token).query(&[("branch", branch), ("per_page", "10")]);
    if let Some(etag) = etag {
        request = request.header("If-None-Match", etag);
    }

    let Ok(response) = request.send().await else {
        return RawGitHubResponse::Error;
    };

    let status = response.status();
    if status == reqwest::StatusCode::NOT_MODIFIED {
        return RawGitHubResponse::NotModified;
    }
    if status == reqwest::StatusCode::UNAUTHORIZED {
        return RawGitHubResponse::Unauthorized;
    }
    if status == reqwest::StatusCode::NOT_FOUND {
        return RawGitHubResponse::NotFound;
    }
    if github_rate_limited(&response) {
        return RawGitHubResponse::RateLimited(rate_limit_backoff(response.headers()));
    }
    if !status.is_success() {
        return RawGitHubResponse::Error;
    }

    let next_etag = response
        .headers()
        .get(reqwest::header::ETAG)
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);

    let Ok(body) = response.json::<WorkflowRunsResponse>().await else {
        return RawGitHubResponse::Error;
    };

    RawGitHubResponse::Ok {
        runs: body.workflow_runs,
        etag: next_etag,
    }
}

fn github_rate_limited(response: &reqwest::Response) -> bool {
    response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS
        || (response.status() == reqwest::StatusCode::FORBIDDEN
            && response
                .headers()
                .get("x-ratelimit-remaining")
                .and_then(|value| value.to_str().ok())
                == Some("0"))
}

fn rate_limit_backoff(headers: &reqwest::header::HeaderMap) -> Duration {
    let now_secs = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if let Some(reset) = headers
        .get("x-ratelimit-reset")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<u64>().ok())
    {
        if reset > now_secs {
            return Duration::from_secs(reset - now_secs + 5).min(MAX_RATE_LIMIT_BACKOFF);
        }
    }
    Duration::from_secs(120)
}

fn is_active_run_status(status: Option<&str>) -> bool {
    matches!(
        status.map(str::trim),
        Some("queued" | "in_progress" | "waiting" | "requested" | "pending")
    )
}

fn is_failure_conclusion(conclusion: Option<&str>) -> bool {
    matches!(
        conclusion.map(str::trim),
        Some("failure" | "timed_out" | "startup_failure" | "action_required")
    )
}

fn run_workflow_label(run: &WorkflowRun) -> String {
    run.name
        .as_deref()
        .map(str::trim)
        .filter(|name| !name.is_empty())
        .unwrap_or("GitHub Actions")
        .to_owned()
}

fn is_safe_github_url(url: &str) -> bool {
    url.starts_with("https://github.com/")
}

fn summarize_workflow_runs(runs: &[WorkflowRun]) -> Option<GitCiStatus> {
    if runs.is_empty() {
        return None;
    }

    // 1. Any active (queued/in_progress/waiting) run on the branch takes top priority.
    let active_runs: Vec<&WorkflowRun> = runs
        .iter()
        .filter(|run| is_active_run_status(run.status.as_deref()))
        .collect();
    if let Some(primary) = active_runs.first() {
        let html_url = primary.html_url.clone().unwrap_or_default();
        if is_safe_github_url(&html_url) {
            return Some(GitCiStatus {
                state: "running",
                active_count: active_runs.len() as u32,
                workflow_name: run_workflow_label(primary),
                html_url,
                updated_at: primary.updated_at.clone(),
                failure_step: None,
                failed_run: None,
                jobs_retry_at: None,
            });
        }
    }

    // 2. Otherwise inspect the latest run of each workflow on the newest commit SHA.
    let latest_sha = runs.first().and_then(|run| run.head_sha.as_deref());
    let mut seen_workflows = HashSet::new();
    let mut latest_per_workflow: Vec<&WorkflowRun> = Vec::new();
    for run in runs {
        if let (Some(target_sha), Some(run_sha)) = (latest_sha, run.head_sha.as_deref()) {
            if run_sha != target_sha {
                continue;
            }
        }
        let workflow_key = run
            .workflow_id
            .map(|id| format!("id:{id}"))
            .unwrap_or_else(|| format!("name:{}", run_workflow_label(run)));
        if seen_workflows.insert(workflow_key) {
            latest_per_workflow.push(run);
        }
    }

    if let Some(failed) = latest_per_workflow
        .iter()
        .find(|run| is_failure_conclusion(run.conclusion.as_deref()))
    {
        let html_url = failed.html_url.clone().unwrap_or_default();
        if is_safe_github_url(&html_url) {
            return Some(GitCiStatus {
                state: "failure",
                active_count: 0,
                workflow_name: run_workflow_label(failed),
                html_url,
                updated_at: failed.updated_at.clone(),
                failure_step: None,
                failed_run: failed
                    .id
                    .zip(failed.run_attempt)
                    .map(|(id, attempt)| FailedRun { id, attempt }),
                jobs_retry_at: None,
            });
        }
    }

    if let Some(passed) = latest_per_workflow
        .iter()
        .find(|run| run.conclusion.as_deref() == Some("success"))
    {
        let html_url = passed.html_url.clone().unwrap_or_default();
        if is_safe_github_url(&html_url) {
            return Some(GitCiStatus {
                state: "success",
                active_count: 0,
                workflow_name: run_workflow_label(passed),
                html_url,
                updated_at: passed.updated_at.clone(),
                failure_step: None,
                failed_run: None,
                jobs_retry_at: None,
            });
        }
    }

    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_run(
        workflow_id: u64,
        name: &str,
        sha: &str,
        status: &str,
        conclusion: Option<&str>,
    ) -> WorkflowRun {
        WorkflowRun {
            id: Some(workflow_id),
            run_attempt: Some(1),
            workflow_id: Some(workflow_id),
            name: Some(name.to_owned()),
            head_sha: Some(sha.to_owned()),
            status: Some(status.to_owned()),
            conclusion: conclusion.map(str::to_owned),
            html_url: Some(format!("https://github.com/acme/app/actions/runs/{workflow_id}")),
            updated_at: Some("2026-12-18T07:00:00Z".to_owned()),
        }
    }

    #[test]
    fn parses_github_https_and_ssh_remotes() {
        assert_eq!(
            parse_github_remote("https://github.com/octocat/hello-world.git"),
            Some(GitHubRepo {
                owner: "octocat".into(),
                name: "hello-world".into(),
            })
        );
        assert_eq!(
            parse_github_remote("https://user@github.com/octocat/my.repo/"),
            Some(GitHubRepo {
                owner: "octocat".into(),
                name: "my.repo".into(),
            })
        );
        assert_eq!(
            parse_github_remote("git@github.com:octocat/hello-world.git"),
            Some(GitHubRepo {
                owner: "octocat".into(),
                name: "hello-world".into(),
            })
        );
        assert_eq!(
            parse_github_remote("ssh://git@github.com:22/octocat/hello-world.git"),
            Some(GitHubRepo {
                owner: "octocat".into(),
                name: "hello-world".into(),
            })
        );
        assert_eq!(
            parse_github_remote("https://gitlab.com/octocat/hello-world.git"),
            None
        );
        assert_eq!(
            parse_github_remote("C:\\temp\\origin.git"),
            None
        );
        assert_eq!(
            parse_github_remote("https://github.com/octocat/hello-world/extra"),
            None
        );
    }

    #[test]
    fn summarizes_running_failure_and_success_across_workflows() {
        assert_eq!(summarize_workflow_runs(&[]), None);

        // Running takes top priority even when another workflow failed on the same commit.
        let running = summarize_workflow_runs(&[
            sample_run(1, "Lint", "abc123", "completed", Some("failure")),
            sample_run(2, "Build", "abc123", "in_progress", None),
            sample_run(3, "Deploy", "abc123", "queued", None),
        ])
        .unwrap();
        assert_eq!(running.state, "running");
        assert_eq!(running.active_count, 2);
        assert_eq!(running.workflow_name, "Build");

        // On the latest commit, a failure in any workflow beats a success in another workflow.
        let failed = summarize_workflow_runs(&[
            sample_run(1, "Lint", "def456", "completed", Some("success")),
            sample_run(2, "Tests", "def456", "completed", Some("failure")),
            sample_run(2, "Tests", "old111", "completed", Some("success")),
        ])
        .unwrap();
        assert_eq!(failed.state, "failure");
        assert_eq!(failed.active_count, 0);
        assert_eq!(failed.workflow_name, "Tests");

        // A rerun that succeeded on the same workflow overrides its older failed attempt on the same SHA.
        let recovered = summarize_workflow_runs(&[
            sample_run(2, "Tests", "def456", "completed", Some("success")),
            sample_run(2, "Tests", "def456", "completed", Some("failure")),
        ])
        .unwrap();
        assert_eq!(recovered.state, "success");
        assert_eq!(recovered.workflow_name, "Tests");

        // Older failures on previous commits do not pollute a green latest commit.
        let green = summarize_workflow_runs(&[
            sample_run(1, "CI", "new999", "completed", Some("success")),
            sample_run(1, "CI", "old111", "completed", Some("failure")),
        ])
        .unwrap();
        assert_eq!(green.state, "success");
        assert_eq!(green.workflow_name, "CI");

        // Cancelled-only runs return None instead of a misleading dot.
        assert_eq!(
            summarize_workflow_runs(&[sample_run(
                1,
                "CI",
                "new999",
                "completed",
                Some("cancelled")
            )]),
            None
        );
    }

    #[test]
    fn finds_first_failed_step_with_a_github_log_link() {
        let body: WorkflowJobsResponse = serde_json::from_value(serde_json::json!({
            "total_count": 4,
            "jobs": [
                {"conclusion": "success", "html_url": "https://github.com/acme/app/actions/runs/1/job/2",
                 "steps": [{"name": "Allowed to fail", "conclusion": "failure", "number": 2}]},
                {"conclusion": "failure", "html_url": "https://example.com/job",
                 "steps": [{"name": "Unexpected host", "conclusion": "failure", "number": 2}]},
                {"conclusion": "failure", "html_url": "https://github.com/acme/app/actions/runs/1/job/3"},
                {"conclusion": "failure", "html_url": "https://github.com/acme/app/actions/runs/1/job/4",
                 "steps": [
                    {"name": "Setup", "conclusion": "success", "number": 1},
                    {"name": " Typecheck ", "conclusion": "failure", "number": 3},
                    {"name": "Tests", "conclusion": "skipped", "number": 4}
                 ]}
            ]
        }))
        .unwrap();
        assert_eq!(find_failure_step(&body.jobs[..3]), None);
        assert_eq!(
            find_failure_step(&body.jobs),
            Some(GitCiFailureStep {
                name: "Typecheck".into(),
                log_url: "https://github.com/acme/app/actions/runs/1/job/4#step:3:1".into(),
            })
        );
    }

    #[test]
    fn reuses_failure_details_only_for_the_same_run_attempt() {
        let mut run = sample_run(1, "Web CI", "abc", "completed", Some("failure"));
        let mut previous = summarize_workflow_runs(std::slice::from_ref(&run)).unwrap();
        let mut same = previous.clone();
        previous.failure_step = Some(GitCiFailureStep {
            name: "Typecheck".into(),
            log_url: "https://github.com/acme/app/actions/runs/1/job/4#step:3:1".into(),
        });
        reuse_failure_step(&mut same, Some(&previous));
        let json = serde_json::to_value(&same).unwrap();
        assert_eq!(json["failureStep"]["name"], "Typecheck");
        assert_eq!(
            json["failureStep"]["logUrl"],
            "https://github.com/acme/app/actions/runs/1/job/4#step:3:1"
        );
        assert!(json.get("failedRun").is_none());
        assert!(json.get("jobsRetryAt").is_none());

        run.run_attempt = Some(2);
        let mut rerun = summarize_workflow_runs(&[run]).unwrap();
        reuse_failure_step(&mut rerun, Some(&previous));
        assert!(rerun.failure_step.is_none());
        assert!(serde_json::to_value(&rerun)
            .unwrap()
            .get("failureStep")
            .is_none());
    }

    #[test]
    fn extracts_password_from_git_credential_output() {
        let stdout = "protocol=https\nhost=github.com\nusername=octocat\npassword=ghp_secret123\n";
        assert_eq!(
            parse_git_credential_password(stdout).as_deref(),
            Some("ghp_secret123")
        );
        assert_eq!(parse_git_credential_password("protocol=https\npassword=\n"), None);
    }
}

use super::auth::{invalidate_token_cache, resolve_github_token, GitHubRepo};
use super::{
    http_client, CiFetchOutcome, FailedRun, GitCiFailureStep, GitCiStatus, CI_HTTP_TIMEOUT,
    MAX_RATE_LIMIT_BACKOFF,
};
use serde::Deserialize;
use std::{
    collections::HashSet,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

const CI_JOBS_RETRY: Duration = Duration::from_secs(5 * 60);

#[derive(Debug, Deserialize)]
struct WorkflowRunsResponse {
    #[serde(default)]
    workflow_runs: Vec<WorkflowRun>,
}

#[derive(Debug, Deserialize)]
pub(super) struct WorkflowRun {
    pub(super) id: Option<u64>,
    pub(super) run_attempt: Option<u64>,
    #[serde(default)]
    pub(super) workflow_id: Option<u64>,
    #[serde(default)]
    pub(super) name: Option<String>,
    #[serde(default)]
    pub(super) head_sha: Option<String>,
    #[serde(default)]
    pub(super) status: Option<String>,
    #[serde(default)]
    pub(super) conclusion: Option<String>,
    #[serde(default)]
    pub(super) html_url: Option<String>,
    #[serde(default)]
    pub(super) updated_at: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct WorkflowJobsResponse {
    total_count: u64,
    pub(super) jobs: Vec<WorkflowJob>,
}

#[derive(Deserialize)]
pub(super) struct WorkflowJob {
    pub(super) conclusion: Option<String>,
    pub(super) html_url: Option<String>,
    #[serde(default)]
    pub(super) steps: Vec<WorkflowStep>,
}

#[derive(Deserialize)]
pub(super) struct WorkflowStep {
    pub(super) name: String,
    pub(super) conclusion: Option<String>,
    pub(super) number: u64,
}

pub(super) async fn fetch_github_ci(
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

pub(super) fn reuse_failure_step(status: &mut GitCiStatus, previous: Option<&GitCiStatus>) {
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

pub(super) fn find_failure_step(jobs: &[WorkflowJob]) -> Option<GitCiFailureStep> {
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

fn github_get(
    client: &reqwest::Client,
    url: &str,
    token: Option<&str>,
) -> reqwest::RequestBuilder {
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

pub(super) fn summarize_workflow_runs(runs: &[WorkflowRun]) -> Option<GitCiStatus> {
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

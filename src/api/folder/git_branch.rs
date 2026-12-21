use super::git_ci::{ci_status_for, trigger_ci_refresh, GitCiStatus};
use crate::api::{ApiError, ApiResult};
use crate::core::process::{configure_hidden, git_output, run_with_timeout};
use axum::{http::StatusCode, Json};
use futures_util::future::join_all;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::{Output, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::process::Command;

const BACKGROUND_FETCH_INTERVAL: Duration = Duration::from_secs(180);
const FETCH_TIMEOUT: Duration = Duration::from_secs(15);
const PULL_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_DISCOVERED_REPOS: usize = 12;

#[derive(Clone, Copy)]
struct FetchEntry {
    in_flight: bool,
    last_started: Instant,
    last_fetched_at: Option<u64>,
}

static FETCH_STATE: OnceLock<Mutex<HashMap<PathBuf, FetchEntry>>> = OnceLock::new();

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
enum GitMergeState {
    #[default]
    None,
    Pending,
    Ready,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct GitBranchInfo {
    pub(super) branch: Option<String>,
    pub(super) detached_head: Option<String>,
    pub(super) branches: Vec<String>,
    pub(super) remote: Option<String>,
    pub(super) upstream: Option<String>,
    pub(super) ahead: u32,
    pub(super) behind: u32,
    pub(super) dirty_count: u32,
    pub(super) has_conflicts: bool,
    merge_state: GitMergeState,
    pub(super) last_fetched_at: Option<u64>,
    pub(super) fetching: bool,
    pub(super) ci: Option<GitCiStatus>,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub(super) struct RepoBranchEntry {
    pub(super) name: String,
    pub(super) path: String,
    pub(super) info: GitBranchInfo,
}

#[derive(Deserialize)]
pub(crate) struct SwitchGitBranchRequest {
    path: String,
    branch: String,
}

#[derive(Deserialize)]
pub(crate) struct PathRequest {
    pub(super) path: String,
}

#[derive(Deserialize)]
pub(crate) struct PullGitBranchRequest {
    path: String,
    #[serde(default, rename = "mergeBranch")]
    merge_branch: Option<String>,
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

fn repo_entry_json(entry: &RepoBranchEntry) -> Value {
    json!({
        "name": entry.name,
        "path": entry.path,
        "branch": entry.info.branch,
        "detachedHead": entry.info.detached_head,
        "branches": entry.info.branches,
        "remote": entry.info.remote,
        "upstream": entry.info.upstream,
        "ahead": entry.info.ahead,
        "behind": entry.info.behind,
        "dirtyCount": entry.info.dirty_count,
        "hasConflicts": entry.info.has_conflicts,
        "mergeState": entry.info.merge_state,
        "lastFetchedAt": entry.info.last_fetched_at,
        "fetching": entry.info.fetching,
        "ci": entry.info.ci,
    })
}

pub(super) fn branch_json(info: GitBranchInfo, repos: &[RepoBranchEntry]) -> Value {
    branch_json_with_status(info, repos, false)
}

fn branch_json_with_status(
    info: GitBranchInfo,
    repos: &[RepoBranchEntry],
    git_missing: bool,
) -> Value {
    json!({
        "branch": info.branch,
        "detachedHead": info.detached_head,
        "branches": info.branches,
        "remote": info.remote,
        "upstream": info.upstream,
        "ahead": info.ahead,
        "behind": info.behind,
        "dirtyCount": info.dirty_count,
        "hasConflicts": info.has_conflicts,
        "mergeState": info.merge_state,
        "lastFetchedAt": info.last_fetched_at,
        "fetching": info.fetching,
        "ci": info.ci,
        "gitMissing": git_missing,
        "repos": repos.iter().map(repo_entry_json).collect::<Vec<_>>(),
    })
}

fn folder_label(dir: &Path) -> String {
    dir.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| dir.to_string_lossy().into_owned())
}

fn skip_nested_dir(name: &str) -> bool {
    name.starts_with('.')
        || matches!(
            name,
            "node_modules" | "target" | "dist" | "build" | "venv" | "__pycache__"
        )
}

fn direct_nested_repo_dirs(dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found: Vec<(String, PathBuf)> = entries
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_dir() || !path.join(".git").exists() {
                return None;
            }
            let name = entry.file_name().into_string().ok()?;
            if name.is_empty() || skip_nested_dir(&name) {
                return None;
            }
            let canonical = path.canonicalize().ok()?;
            let canonical = crate::core::text::strip_verbatim(canonical);
            Some((name, canonical))
        })
        .collect();
    found.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()).then(a.0.cmp(&b.0)));
    found
}

fn has_git_marker(dir: &Path) -> bool {
    dir.ancestors().any(|ancestor| ancestor.join(".git").exists())
        || !direct_nested_repo_dirs(dir).is_empty()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum WorkTreeProbe {
    Inside,
    Outside,
    GitNotFound,
}

async fn probe_work_tree_with(dir: &Path, program: &str) -> WorkTreeProbe {
    let mut command = Command::new(program);
    command
        .args(["rev-parse", "--is-inside-work-tree"])
        .current_dir(dir);
    configure_hidden(&mut command);
    match run_with_timeout(&mut command, Duration::from_secs(30)).await {
        Ok(output)
            if output.status.success()
                && String::from_utf8_lossy(&output.stdout).trim() == "true" =>
        {
            WorkTreeProbe::Inside
        }
        Ok(_) => WorkTreeProbe::Outside,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => WorkTreeProbe::GitNotFound,
        Err(_) => WorkTreeProbe::Outside,
    }
}

async fn probe_work_tree(dir: &Path) -> WorkTreeProbe {
    probe_work_tree_with(dir, "git").await
}

async fn discover_repos_in_dir(
    dir: &Path,
    spawn_fetch: bool,
) -> (GitBranchInfo, Vec<RepoBranchEntry>, bool) {
    let probe = probe_work_tree(dir).await;
    discover_repos_with_probe(dir, spawn_fetch, probe).await
}

async fn discover_repos_with_probe(
    dir: &Path,
    spawn_fetch: bool,
    probe: WorkTreeProbe,
) -> (GitBranchInfo, Vec<RepoBranchEntry>, bool) {
    if probe == WorkTreeProbe::GitNotFound {
        return (GitBranchInfo::default(), Vec::new(), has_git_marker(dir));
    }
    let root_inside = probe == WorkTreeProbe::Inside;
    let mut targets: Vec<(String, PathBuf, bool)> = Vec::new();
    if root_inside {
        targets.push((folder_label(dir), dir.to_path_buf(), true));
    }
    for (name, child) in direct_nested_repo_dirs(dir) {
        if targets.len() >= MAX_DISCOVERED_REPOS {
            break;
        }
        if targets.iter().any(|(_, existing, _)| existing == &child) {
            continue;
        }
        targets.push((name, child, false));
    }

    if targets.is_empty() {
        return (GitBranchInfo::default(), Vec::new(), false);
    }

    let entries: Vec<(bool, RepoBranchEntry)> = join_all(targets.into_iter().map(
        |(name, repo_dir, is_root)| async move {
            if !is_root && !is_inside_work_tree(&repo_dir).await {
                return None;
            }
            let mut info = git_branch_info_in_dir(&repo_dir).await;
            if info.branch.is_none() && info.detached_head.is_none() {
                return None;
            }
            if spawn_fetch {
                if let Some(remote) = info.remote.clone() {
                    let (fetching, last_fetched_at) =
                        maybe_spawn_background_fetch(&repo_dir, &remote);
                    info.fetching = fetching;
                    info.last_fetched_at = last_fetched_at;
                }
            }
            info.ci = ci_status_for(
                &repo_dir,
                info.branch.as_deref(),
                info.remote.as_deref(),
                spawn_fetch,
                false,
            );
            Some((
                is_root,
                RepoBranchEntry {
                    name,
                    path: repo_dir.to_string_lossy().into_owned(),
                    info,
                },
            ))
        },
    ))
    .await
    .into_iter()
    .flatten()
    .collect();

    let top = entries
        .iter()
        .find(|(is_root, _)| *is_root)
        .map(|(_, entry)| GitBranchInfo {
            branch: entry.info.branch.clone(),
            detached_head: entry.info.detached_head.clone(),
            branches: entry.info.branches.clone(),
            remote: entry.info.remote.clone(),
            upstream: entry.info.upstream.clone(),
            ahead: entry.info.ahead,
            behind: entry.info.behind,
            dirty_count: entry.info.dirty_count,
            has_conflicts: entry.info.has_conflicts,
            merge_state: entry.info.merge_state,
            last_fetched_at: entry.info.last_fetched_at,
            fetching: entry.info.fetching,
            ci: entry.info.ci.clone(),
        })
        .unwrap_or_default();

    let repos = entries.into_iter().map(|(_, entry)| entry).collect();
    (top, repos, false)
}

/// Current branch (or short commit when HEAD is detached), local branches, upstream
/// ahead/behind counts, and all discovered Git repos (root and/or direct nested repos)
/// inside `path`.
pub(crate) async fn git_branch(
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let path = q.get("path").cloned().unwrap_or_default();
    let Some(dir) = valid_workdir(&path) else {
        return Ok(Json(branch_json(GitBranchInfo::default(), &[])));
    };
    let (info, repos, git_missing) = discover_repos_in_dir(&dir, true).await;
    Ok(Json(branch_json_with_status(info, &repos, git_missing)))
}

/// Switches the Git worktree containing `body.path` to an existing local branch `body.branch`.
pub(crate) async fn switch_git_branch(
    Json(body): Json<SwitchGitBranchRequest>,
) -> ApiResult<Json<Value>> {
    let info = switch_branch_in_worktree(&body.path, &body.branch).await?;
    Ok(Json(branch_json(info, &[])))
}

/// Explicitly fetches the tracked remote of the current branch and returns fresh counts.
pub(crate) async fn fetch_git_branch(Json(body): Json<PathRequest>) -> ApiResult<Json<Value>> {
    let info = fetch_branch_in_worktree(&body.path).await?;
    Ok(Json(branch_json(info, &[])))
}

/// Pulls incoming commits on the current branch using `--ff-only`, or merges the
/// tracked upstream into `mergeBranch` when the request names the checked-out branch.
pub(crate) async fn pull_git_branch(
    Json(body): Json<PullGitBranchRequest>,
) -> ApiResult<Json<Value>> {
    let info = match body.merge_branch.as_deref() {
        Some(branch) => merge_pull_branch_in_worktree(&body.path, branch).await?,
        None => pull_branch_in_worktree(&body.path).await?,
    };
    Ok(Json(branch_json(info, &[])))
}

pub(crate) async fn continue_git_merge(Json(body): Json<PathRequest>) -> ApiResult<Json<Value>> {
    let info = continue_merge_in_worktree(&body.path).await?;
    Ok(Json(branch_json(info, &[])))
}

pub(super) async fn git_network_output(
    repo: &Path,
    args: &[&str],
    limit: Duration,
) -> std::io::Result<Output> {
    let mut command = Command::new("git");
    command
        .args(args)
        .current_dir(repo)
        .stdin(Stdio::null())
        // Never block waiting for interactive credential or SSH prompts.
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("SSH_ASKPASS_REQUIRE", "never");
    configure_hidden(&mut command);
    run_with_timeout(&mut command, limit).await
}

fn fetch_state_for(dir: &Path) -> (bool, Option<u64>) {
    let cache = FETCH_STATE.get_or_init(|| Mutex::new(HashMap::new()));
    cache
        .lock()
        .ok()
        .and_then(|guard| guard.get(dir).copied())
        .map(|entry| (entry.in_flight, entry.last_fetched_at))
        .unwrap_or((false, None))
}

pub(super) fn record_fetch_done(dir: &Path, succeeded: bool) -> Option<u64> {
    let cache = FETCH_STATE.get_or_init(|| Mutex::new(HashMap::new()));
    let now = Instant::now();
    let stamp = succeeded.then(now_unix_secs);
    if let Ok(mut guard) = cache.lock() {
        let entry = guard.entry(dir.to_path_buf()).or_insert(FetchEntry {
            in_flight: false,
            last_started: now,
            last_fetched_at: None,
        });
        entry.in_flight = false;
        entry.last_started = now;
        if let Some(ts) = stamp {
            entry.last_fetched_at = Some(ts);
        }
        return entry.last_fetched_at;
    }
    stamp
}

fn maybe_spawn_background_fetch(dir: &Path, remote: &str) -> (bool, Option<u64>) {
    if remote.is_empty() || remote.starts_with('-') {
        return (false, None);
    }
    let cache = FETCH_STATE.get_or_init(|| Mutex::new(HashMap::new()));
    let should_spawn = {
        let Ok(mut guard) = cache.lock() else {
            return (false, None);
        };
        match guard.get_mut(dir) {
            Some(entry) if entry.in_flight => return (true, entry.last_fetched_at),
            Some(entry) if entry.last_started.elapsed() < BACKGROUND_FETCH_INTERVAL => {
                return (false, entry.last_fetched_at);
            }
            Some(entry) => {
                entry.in_flight = true;
                entry.last_started = Instant::now();
                true
            }
            None => {
                guard.insert(
                    dir.to_path_buf(),
                    FetchEntry {
                        in_flight: true,
                        last_started: Instant::now(),
                        last_fetched_at: None,
                    },
                );
                true
            }
        }
    };

    if should_spawn {
        let dir_owned = dir.to_path_buf();
        let remote_owned = remote.to_owned();
        tokio::spawn(async move {
            let ok = git_network_output(
                &dir_owned,
                &["fetch", "--quiet", "--no-tags", &remote_owned],
                FETCH_TIMEOUT,
            )
            .await
            .is_ok_and(|output| output.status.success());
            record_fetch_done(&dir_owned, ok);
        });
    }

    fetch_state_for(dir)
}

pub(super) async fn is_inside_work_tree(dir: &Path) -> bool {
    probe_work_tree(dir).await == WorkTreeProbe::Inside
}

async fn list_local_branches(dir: &Path) -> Vec<String> {
    // Read full refs and strip `refs/heads/` so a tag sharing a branch name never turns into `heads/<name>`.
    let Ok(output) = git_output(
        dir,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)",
            "refs/heads",
        ],
    )
    .await
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.trim().strip_prefix("refs/heads/"))
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect()
}

async fn upstream_tracking_info(
    dir: &Path,
    branch: &str,
) -> (Option<String>, Option<String>, u32, u32) {
    let Ok(upstream_out) =
        git_output(dir, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).await
    else {
        return (None, None, 0, 0);
    };
    if !upstream_out.status.success() {
        return (None, None, 0, 0);
    }
    let upstream = String::from_utf8_lossy(&upstream_out.stdout)
        .trim()
        .to_owned();
    if upstream.is_empty() {
        return (None, None, 0, 0);
    }

    let remote_key = format!("branch.{branch}.remote");
    let remote = git_output(dir, &["config", "--get", &remote_key])
        .await
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            upstream
                .split_once('/')
                .map(|(prefix, _)| prefix.to_owned())
                .filter(|value| !value.is_empty())
        });

    let (ahead, behind) = match git_output(
        dir,
        &["rev-list", "--left-right", "--count", "HEAD...@{u}"],
    )
    .await
    {
        Ok(output) if output.status.success() => parse_ahead_behind(&output.stdout),
        _ => (0, 0),
    };

    (remote, Some(upstream), ahead, behind)
}

fn valid_ref_value(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('-')
        && !value.contains('\0')
        && !value.contains(':')
        && !value.chars().any(char::is_whitespace)
}

async fn upstream_remote_ref(dir: &Path, branch: &str) -> Option<String> {
    let key = format!("branch.{branch}.merge");
    let output = git_output(dir, &["config", "--get", &key]).await.ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    valid_ref_value(&value).then_some(value)
}

async fn upstream_tracking_ref(dir: &Path) -> Option<String> {
    let output = git_output(dir, &["rev-parse", "--symbolic-full-name", "@{u}"])
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    valid_ref_value(&value).then_some(value)
}

fn parse_ahead_behind(stdout: &[u8]) -> (u32, u32) {
    let text = String::from_utf8_lossy(stdout);
    let mut parts = text.split_whitespace();
    let ahead = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    let behind = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    (ahead, behind)
}

#[cfg(test)]
async fn git_branch_info(path: &str) -> GitBranchInfo {
    let Some(dir) = valid_workdir(path) else {
        return GitBranchInfo::default();
    };
    if !is_inside_work_tree(&dir).await {
        return GitBranchInfo::default();
    }
    git_branch_info_in_dir(&dir).await
}

/// Shared XY conflict detection with the Commit box status classification.
pub(super) fn is_conflict_status(x: char, y: char) -> bool {
    x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D')
}

fn parse_porcelain_summary(stdout: &[u8]) -> (u32, bool) {
    let mut count = 0u32;
    let mut has_conflicts = false;
    let mut parts = stdout.split(|b| *b == 0);
    while let Some(entry) = parts.next() {
        if entry.len() < 3 {
            continue;
        }
        let x = entry[0] as char;
        let y = entry[1] as char;
        if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
            // Porcelain v1 -z puts the original path in the next NUL-delimited field.
            let _ = parts.next();
        }
        if is_conflict_status(x, y) {
            has_conflicts = true;
        }
        count = count.saturating_add(1);
    }
    (count, has_conflicts)
}

async fn worktree_status_summary(dir: &Path) -> Option<(u32, bool)> {
    let output = git_output(dir, &["status", "--porcelain=v1", "-z"])
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(parse_porcelain_summary(&output.stdout))
}

async fn dirty_entry_count(dir: &Path) -> Option<u32> {
    worktree_status_summary(dir).await.map(|(count, _)| count)
}

pub(super) async fn git_branch_info_in_dir(dir: &Path) -> GitBranchInfo {
    let (mut branches, status, merging) = tokio::join!(
        list_local_branches(dir),
        worktree_status_summary(dir),
        merge_in_progress(dir)
    );
    let merge_state = match (merging, status) {
        (Some(true), Some((_, false))) => GitMergeState::Ready,
        (Some(true), _) => GitMergeState::Pending,
        _ => GitMergeState::None,
    };
    let (dirty_count, has_conflicts) = status.unwrap_or((0, false));
    let (fetching, last_fetched_at) = fetch_state_for(dir);

    // symbolic-ref also works before the first commit, when HEAD points to an unborn branch.
    // The full ref is read because `--short` answers `heads/<name>` when a tag shares the branch name.
    if let Ok(output) = git_output(dir, &["symbolic-ref", "--quiet", "HEAD"]).await {
        if output.status.success() {
            let reference = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            if let Some(branch) = reference.strip_prefix("refs/heads/") {
                if !branch.is_empty() {
                    branches.retain(|item| item != branch);
                    branches.insert(0, branch.to_owned());
                    let (remote, upstream, ahead, behind) =
                        upstream_tracking_info(dir, branch).await;
                    let ci = ci_status_for(dir, Some(branch), remote.as_deref(), false, false);
                    return GitBranchInfo {
                        branch: Some(branch.to_owned()),
                        detached_head: None,
                        branches,
                        remote,
                        upstream,
                        ahead,
                        behind,
                        dirty_count,
                        has_conflicts,
                        merge_state,
                        last_fetched_at,
                        fetching,
                        ci,
                    };
                }
            }
        } else if output.status.code() == Some(1) {
            // Exit code 1 with --quiet means HEAD is not a symbolic ref; other codes are real errors.
            if let Ok(output) = git_output(dir, &["rev-parse", "--short", "HEAD"]).await {
                if output.status.success() {
                    let commit = String::from_utf8_lossy(&output.stdout).trim().to_owned();
                    if !commit.is_empty() {
                        return GitBranchInfo {
                            branch: None,
                            detached_head: Some(commit),
                            branches,
                            remote: None,
                            upstream: None,
                            ahead: 0,
                            behind: 0,
                            dirty_count,
                            has_conflicts,
                            merge_state,
                            last_fetched_at,
                            fetching,
                            ci: None,
                        };
                    }
                }
            }
        }
    }

    GitBranchInfo::default()
}

async fn switch_branch_in_worktree(path: &str, branch: &str) -> ApiResult<GitBranchInfo> {
    let Some(dir) = valid_workdir(path) else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Thư mục không hợp lệ.",
        ));
    };
    if !is_inside_work_tree(&dir).await {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Thư mục không thuộc kho Git.",
        ));
    }
    if branch.is_empty() || branch.starts_with('-') || branch.contains('\0') {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Tên nhánh không hợp lệ.",
        ));
    }

    let current = git_branch_info_in_dir(&dir).await;
    if current.branch.as_deref() == Some(branch) {
        return Ok(current);
    }
    let local_branches = list_local_branches(&dir).await;
    if !local_branches.iter().any(|name| name == branch) {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            format!("Không tìm thấy nhánh cục bộ «{branch}»."),
        ));
    }

    let output = git_output(&dir, &["switch", "--quiet", branch])
        .await
        .map_err(|error| {
            ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Không chạy được git: {error}"),
            )
        })?;
    if !output.status.success() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format_switch_error(&output.stderr),
        ));
    }

    Ok(git_branch_info_in_dir(&dir).await)
}

async fn fetch_branch_in_worktree(path: &str) -> ApiResult<GitBranchInfo> {
    let Some(dir) = valid_workdir(path) else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Thư mục không hợp lệ.",
        ));
    };
    if !is_inside_work_tree(&dir).await {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Thư mục không thuộc kho Git.",
        ));
    }

    let current = git_branch_info_in_dir(&dir).await;
    let Some(remote) = current.remote.as_deref() else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Nhánh hiện tại chưa liên kết với remote.",
        ));
    };
    if remote.is_empty() || remote.starts_with('-') {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Tên remote không hợp lệ.",
        ));
    }

    fetch_tracked_remote(&dir, remote, "Không kiểm tra được remote").await?;
    let info = git_branch_info_in_dir(&dir).await;
    trigger_ci_refresh(&dir, info.branch.as_deref(), info.remote.as_deref());
    Ok(info)
}

async fn fetch_tracked_remote(dir: &Path, remote: &str, prefix: &str) -> ApiResult<()> {
    let output = git_network_output(
        dir,
        &["fetch", "--quiet", "--no-tags", remote],
        FETCH_TIMEOUT,
    )
    .await
    .map_err(|error| {
        record_fetch_done(dir, false);
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            format_network_error(prefix, &error.to_string()),
        )
    })?;
    if !output.status.success() {
        record_fetch_done(dir, false);
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            format_pull_error(&output.stderr, prefix),
        ));
    }
    record_fetch_done(dir, true);
    Ok(())
}

async fn fetch_upstream_ref(dir: &Path, remote: &str, remote_ref: &str) -> ApiResult<()> {
    let output = git_network_output(
        dir,
        &["fetch", "--no-tags", remote, remote_ref],
        FETCH_TIMEOUT,
    )
    .await
    .map_err(|error| {
        record_fetch_done(dir, false);
        ApiError::new(
            StatusCode::BAD_GATEWAY,
            format_network_error("Không thể pull", &error.to_string()),
        )
    })?;
    if !output.status.success() {
        record_fetch_done(dir, false);
        let stderr = String::from_utf8_lossy(&output.stderr);
        let lower = stderr.to_ascii_lowercase();
        if lower.contains("couldn't find remote ref")
            || lower.contains("remote ref does not exist")
            || lower.contains("no such remote ref")
        {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                format!(
                    "Không thể pull và merge: nhánh remote «{remote_ref}» không còn tồn tại trên remote «{remote}». Hãy kiểm tra lại nhánh hoặc cấu hình upstream."
                ),
            ));
        }
        if lower.contains("[rejected]")
            || lower.contains("non-fast-forward")
            || lower.contains("fetch rejected")
            || lower.contains("updates were rejected")
        {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                format!(
                    "Không thể pull và merge: fetch ref «{remote_ref}» từ remote «{remote}» bị từ chối theo cấu hình remote.{remote}.fetch (không thể cập nhật fast-forward). Hãy kiểm tra lại nhánh remote hoặc cấu hình fetch."
                ),
            ));
        }
        return Err(ApiError::new(
            StatusCode::BAD_GATEWAY,
            format_pull_error(&output.stderr, "Không thể pull"),
        ));
    }
    record_fetch_done(dir, true);
    Ok(())
}

async fn pull_branch_in_worktree(path: &str) -> ApiResult<GitBranchInfo> {
    let Some(dir) = valid_workdir(path) else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Thư mục không hợp lệ.",
        ));
    };
    if !is_inside_work_tree(&dir).await {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Thư mục không thuộc kho Git.",
        ));
    }
    if merge_in_progress(&dir).await == Some(true) {
        return Err(merge_pending_error());
    }

    let current = git_branch_info_in_dir(&dir).await;
    if current.branch.is_none() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Không thể pull khi đang ở trạng thái HEAD tách nhánh.",
        ));
    }
    if current.upstream.is_none() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Nhánh hiện tại chưa liên kết với nhánh remote.",
        ));
    }

    let output = git_network_output(&dir, &["pull", "--ff-only", "--quiet"], PULL_TIMEOUT)
        .await
        .map_err(|error| {
            ApiError::new(
                StatusCode::BAD_GATEWAY,
                format_network_error("Không thể pull", &error.to_string()),
            )
        })?;
    if !output.status.success() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format_pull_error(&output.stderr, "Không thể pull"),
        ));
    }

    record_fetch_done(&dir, true);
    let info = git_branch_info_in_dir(&dir).await;
    trigger_ci_refresh(&dir, info.branch.as_deref(), info.remote.as_deref());
    Ok(info)
}

const MERGE_PENDING_HINT: &str = "Hãy xử lý xung đột (nếu có), chạy git add cho các tệp đã giải quyết rồi chạy git commit (hoặc git merge --continue) để hoàn tất merge, hoặc dùng git merge --abort để hủy merge.";

fn merge_pending_error() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        format!("Đang có một merge chưa hoàn tất. {MERGE_PENDING_HINT}"),
    )
}

fn merge_conflict_error() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        format!("Không thể merge tự động vì có xung đột. {MERGE_PENDING_HINT}"),
    )
}

async fn merge_in_progress(dir: &Path) -> Option<bool> {
    match git_output(dir, &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).await {
        Ok(output) if output.status.success() => Some(true),
        Ok(output) if output.status.code() == Some(1) => Some(false),
        _ => None,
    }
}

async fn continue_merge_in_worktree(path: &str) -> ApiResult<GitBranchInfo> {
    let Some(dir) = valid_workdir(path) else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Thư mục không hợp lệ.",
        ));
    };
    if !is_inside_work_tree(&dir).await {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Thư mục không thuộc kho Git.",
        ));
    }
    match merge_in_progress(&dir).await {
        Some(true) => {}
        Some(false) => {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "Repo này không có phiên merge đang chờ.",
            ));
        }
        None => {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "Không thể xác minh trạng thái merge. Hãy kiểm tra thủ công.",
            ));
        }
    }
    match worktree_status_summary(&dir).await {
        Some((_, false)) => {}
        Some((_, true)) => return Err(merge_pending_error()),
        None => {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "Không thể xác minh tình trạng xung đột. Hãy kiểm tra thủ công.",
            ));
        }
    }

    // Accept the existing merge message without opening an editor.
    let mut command = Command::new("git");
    command
        .args(["merge", "--continue"])
        .current_dir(&dir)
        .env("GIT_EDITOR", "true")
        .stdin(Stdio::null());
    configure_hidden(&mut command);
    let output = run_with_timeout(&mut command, PULL_TIMEOUT)
        .await
        .map_err(|error| {
            if error.kind() == std::io::ErrorKind::TimedOut {
                ApiError::new(
                    StatusCode::GATEWAY_TIMEOUT,
                    "Không thể tiếp tục merge: quá thời gian chờ Git.",
                )
            } else {
                ApiError::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Không chạy được git: {error}"),
                )
            }
        })?;
    if !output.status.success() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format_merge_error(&output.stderr),
        ));
    }
    Ok(git_branch_info_in_dir(&dir).await)
}

async fn merge_pull_branch_in_worktree(path: &str, merge_branch: &str) -> ApiResult<GitBranchInfo> {
    let Some(dir) = valid_workdir(path) else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Thư mục không hợp lệ.",
        ));
    };
    if !is_inside_work_tree(&dir).await {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Thư mục không thuộc kho Git.",
        ));
    }
    if merge_branch.is_empty() || merge_branch.starts_with('-') || merge_branch.contains('\0') {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Tên nhánh không hợp lệ.",
        ));
    }

    match merge_in_progress(&dir).await {
        Some(true) => return Err(merge_pending_error()),
        Some(false) => {}
        None => {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "Không thể merge vì không xác minh được trạng thái merge hiện tại. Hãy kiểm tra thủ công.",
            ));
        }
    }

    let current = git_branch_info_in_dir(&dir).await;
    if current.branch.is_none() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Không thể pull khi đang ở trạng thái HEAD tách nhánh.",
        ));
    }
    if current.branch.as_deref() != Some(merge_branch) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            format!("Nhánh đang checkout không khớp với nhánh «{merge_branch}» đã chọn để merge."),
        ));
    }
    let Some(expected_upstream) = current.upstream.clone() else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Nhánh hiện tại chưa liên kết với nhánh remote.",
        ));
    };
    let Some(remote) = current.remote.as_deref() else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Nhánh hiện tại chưa liên kết với remote.",
        ));
    };
    if remote.is_empty() || remote.starts_with('-') {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Tên remote không hợp lệ.",
        ));
    }
    let expected_remote = remote.to_owned();
    let Some(remote_ref) = upstream_remote_ref(&dir, merge_branch).await else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Không xác định được nhánh remote đang theo dõi từ cấu hình Git.",
        ));
    };
    let Some(tracking_ref) = upstream_tracking_ref(&dir).await else {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Không xác định được ref theo dõi của nhánh hiện tại.",
        ));
    };

    fetch_upstream_ref(&dir, remote, &remote_ref).await?;

    // Re-check branch, upstream and worktree cleanliness right before merging.
    match merge_in_progress(&dir).await {
        Some(true) => return Err(merge_pending_error()),
        Some(false) => {}
        None => {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "Không thể merge vì không xác minh được trạng thái merge hiện tại. Hãy kiểm tra thủ công.",
            ));
        }
    }
    let fresh = git_branch_info_in_dir(&dir).await;
    if fresh.branch.as_deref() != Some(merge_branch) {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format!("Nhánh đang checkout đã thay đổi trong lúc pull, không còn là «{merge_branch}»."),
        ));
    }
    if fresh.remote.as_deref() != Some(expected_remote.as_str()) {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "Remote của nhánh đã thay đổi trong lúc pull. Hãy thử lại.",
        ));
    }
    if fresh.upstream.as_deref() != Some(expected_upstream.as_str()) {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "Upstream của nhánh đã thay đổi trong lúc pull. Hãy thử lại.",
        ));
    }
    if upstream_remote_ref(&dir, merge_branch).await.as_deref() != Some(remote_ref.as_str()) {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "Nhánh remote đang theo dõi đã thay đổi trong lúc pull. Hãy thử lại.",
        ));
    }
    if upstream_tracking_ref(&dir).await.as_deref() != Some(tracking_ref.as_str()) {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            "Ref theo dõi của nhánh đã thay đổi trong lúc pull. Hãy thử lại.",
        ));
    }
    match dirty_entry_count(&dir).await {
        Some(0) => {}
        Some(_) => {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "Không thể merge vì có thay đổi chưa commit. Hãy commit hoặc stash trước.",
            ));
        }
        None => {
            return Err(ApiError::new(
                StatusCode::CONFLICT,
                "Không thể merge vì không xác minh được trạng thái worktree. Hãy kiểm tra thủ công.",
            ));
        }
    }

    let output = git_output(
        &dir,
        &[
            "merge",
            "--ff",
            "--no-squash",
            "--commit",
            "--no-edit",
            "--no-autostash",
            "--no-overwrite-ignore",
            "@{upstream}",
        ],
    )
    .await
    .map_err(|error| {
        if error.kind() == std::io::ErrorKind::TimedOut {
            ApiError::new(
                StatusCode::GATEWAY_TIMEOUT,
                "Không thể merge: quá thời gian chờ Git.",
            )
        } else {
            ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Không chạy được git: {error}"),
            )
        }
    })?;
    if !output.status.success() {
        if merge_in_progress(&dir).await == Some(true) {
            return Err(merge_conflict_error());
        }
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format_merge_error(&output.stderr),
        ));
    }

    let info = git_branch_info_in_dir(&dir).await;
    trigger_ci_refresh(&dir, info.branch.as_deref(), info.remote.as_deref());
    Ok(info)
}

fn format_merge_error(stderr: &[u8]) -> String {
    let raw = String::from_utf8_lossy(stderr);
    let lower = raw.to_ascii_lowercase();
    if lower.contains("conflict")
        || lower.contains("automatic merge failed")
        || lower.contains("fix conflicts")
    {
        return format!("Không thể merge tự động vì có xung đột. {MERGE_PENDING_HINT}");
    }
    if lower.contains("would be overwritten")
        || lower.contains("uncommitted changes")
        || lower.contains("local changes")
    {
        return "Không thể merge vì có thay đổi chưa commit sẽ bị ghi đè. Hãy commit hoặc stash trước.".to_owned();
    }
    if lower.contains("unrelated histories") {
        return "Không thể merge vì hai nhánh không có lịch sử chung.".to_owned();
    }
    if lower.contains("not something we can merge")
        || lower.contains("not a valid object name")
        || lower.contains("unknown revision")
    {
        return "Không thể merge vì không tìm thấy nhánh remote đang theo dõi. Hãy fetch lại rồi thử lại.".to_owned();
    }
    let detail = raw
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| {
            line.strip_prefix("error: ")
                .or_else(|| line.strip_prefix("fatal: "))
                .unwrap_or(line)
        });
    match detail {
        Some(line) if !line.is_empty() => format!("Không thể merge: {line}"),
        _ => "Không thể merge.".to_owned(),
    }
}

pub(super) fn format_network_error(prefix: &str, detail: &str) -> String {
    if detail.to_ascii_lowercase().contains("timed out") {
        return format!("{prefix}: quá thời gian chờ kết nối tới remote.");
    }
    format!("{prefix}: {detail}")
}

pub(super) fn format_pull_error(stderr: &[u8], prefix: &str) -> String {
    let raw = String::from_utf8_lossy(stderr);
    let lower = raw.to_ascii_lowercase();
    if lower.contains("couldn't find remote ref")
        || lower.contains("remote ref does not exist")
        || lower.contains("no such remote ref")
    {
        return format!("{prefix}: nhánh remote đang theo dõi không còn tồn tại trên remote. Hãy kiểm tra lại nhánh hoặc cấu hình upstream.");
    }
    if lower.contains("[rejected]")
        || lower.contains("non-fast-forward")
        || lower.contains("fetch rejected")
        || lower.contains("updates were rejected")
    {
        return format!("{prefix}: fetch bị từ chối vì không thể cập nhật fast-forward theo cấu hình remote. Hãy kiểm tra lại nhánh remote hoặc cấu hình fetch.");
    }
    if lower.contains("not possible to fast-forward") || lower.contains("diverging branches") {
        return "Không thể pull nhanh (--ff-only) vì nhánh cục bộ đã rẽ nhánh so với remote. Hãy merge hoặc rebase thủ công.".to_owned();
    }
    if lower.contains("would be overwritten")
        || lower.contains("uncommitted changes")
        || lower.contains("local changes")
    {
        return "Không thể pull vì có thay đổi chưa commit sẽ bị ghi đè. Hãy commit hoặc stash trước.".to_owned();
    }
    if lower.contains("authentication failed")
        || lower.contains("could not read username")
        || lower.contains("permission denied")
        || lower.contains("terminal prompts disabled")
    {
        return format!("{prefix}: không xác thực được với remote. Hãy kiểm tra thông tin đăng nhập Git.");
    }
    if lower.contains("could not resolve host")
        || lower.contains("unable to access")
        || lower.contains("failed to connect")
        || lower.contains("timed out")
    {
        return format!("{prefix}: không kết nối được tới remote. Hãy kiểm tra mạng và thử lại.");
    }
    let detail = raw
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| {
            line.strip_prefix("error: ")
                .or_else(|| line.strip_prefix("fatal: "))
                .unwrap_or(line)
        });
    match detail {
        Some(line) if !line.is_empty() => format!("{prefix}: {line}"),
        _ => format!("{prefix}."),
    }
}

fn format_switch_error(stderr: &[u8]) -> String {
    let raw = String::from_utf8_lossy(stderr);
    let lower = raw.to_ascii_lowercase();
    if lower.contains("would be overwritten") {
        return "Không thể đổi nhánh vì có thay đổi chưa commit sẽ bị ghi đè. Hãy commit hoặc stash trước.".to_owned();
    }
    if lower.contains("already used by worktree") || lower.contains("already checked out") {
        return "Nhánh này đang được mở ở một worktree khác.".to_owned();
    }
    let detail = raw
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| {
            line.strip_prefix("error: ")
                .or_else(|| line.strip_prefix("fatal: "))
                .unwrap_or(line)
        });
    match detail {
        Some(line) if !line.is_empty() => format!("Không thể đổi nhánh: {line}"),
        _ => "Không thể đổi nhánh.".to_owned(),
    }
}

pub(super) fn valid_workdir(path: &str) -> Option<PathBuf> {
    if path.is_empty() {
        return None;
    }
    let path = Path::new(path);
    if !path.is_absolute() {
        return None;
    }
    let canonical = path.canonicalize().ok()?;
    let canonical = crate::core::text::strip_verbatim(canonical);
    canonical.is_dir().then_some(canonical)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command;

    struct TempRoot(PathBuf);

    impl TempRoot {
        fn new() -> Self {
            let path = std::env::temp_dir()
                .join(format!("mutis-git-branch-{}", uuid::Uuid::new_v4()));
            fs::create_dir_all(&path).unwrap();
            Self(path)
        }
    }

    impl Drop for TempRoot {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn git(dir: &Path, args: &[&str]) -> String {
        let output = Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("git");
        assert!(
            output.status.success(),
            "git {:?} failed: {}",
            args,
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).trim().to_owned()
    }

    fn git_try(dir: &Path, args: &[&str]) -> std::process::Output {
        Command::new("git")
            .args(args)
            .current_dir(dir)
            .output()
            .expect("git")
    }

    fn init_repo(dir: &Path) {
        fs::create_dir_all(dir).unwrap();
        git(dir, &["init", "-q", "-b", "main"]);
    }

    fn commit_file(dir: &Path, file: &str, message: &str) {
        fs::write(dir.join(file), message).unwrap();
        git(dir, &["add", "--", file]);
        git(
            dir,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-q",
                "--no-verify",
                "-m",
                message,
            ],
        );
    }

    fn commit(dir: &Path, message: &str) {
        commit_file(dir, "file.txt", message);
    }

    struct RemoteFixture {
        bare: PathBuf,
        seed: PathBuf,
        local: PathBuf,
    }

    fn init_remote_fixture(root: &Path) -> RemoteFixture {
        let bare = root.join("origin.git");
        fs::create_dir_all(&bare).unwrap();
        git(&bare, &["init", "--bare", "-q", "-b", "main"]);

        let seed = root.join("seed");
        init_repo(&seed);
        commit(&seed, "initial");
        git(&seed, &["remote", "add", "origin", bare.to_str().unwrap()]);
        git(&seed, &["push", "-q", "-u", "origin", "main"]);

        let local = root.join("local");
        git(
            root,
            &["clone", "-q", bare.to_str().unwrap(), local.to_str().unwrap()],
        );
        git(&local, &["config", "user.name", "Test"]);
        git(&local, &["config", "user.email", "test@example.com"]);
        git(&local, &["config", "commit.gpgsign", "false"]);
        RemoteFixture { bare, seed, local }
    }

    #[tokio::test]
    async fn reports_branch_for_subfolder_and_linked_worktree() {
        let root = TempRoot::new();
        let main = root.0.join("main");
        init_repo(&main);
        commit(&main, "first");

        let sub = main.join("nested").join("deeper");
        fs::create_dir_all(&sub).unwrap();
        assert_eq!(
            git_branch_info(&sub.to_string_lossy()).await,
            GitBranchInfo {
                branch: Some("main".into()),
                branches: vec!["main".into()],
                ..GitBranchInfo::default()
            }
        );

        let linked = root.0.join("linked");
        git(
            &main,
            &[
                "worktree",
                "add",
                "-q",
                "-b",
                "feature",
                linked.to_str().unwrap(),
            ],
        );
        let linked_sub = linked.join("nested");
        fs::create_dir_all(&linked_sub).unwrap();
        assert_eq!(
            git_branch_info(&linked_sub.to_string_lossy()).await,
            GitBranchInfo {
                branch: Some("feature".into()),
                branches: vec!["feature".into(), "main".into()],
                ..GitBranchInfo::default()
            }
        );
        assert_eq!(
            git_branch_info(&main.to_string_lossy()).await,
            GitBranchInfo {
                branch: Some("main".into()),
                branches: vec!["main".into(), "feature".into()],
                ..GitBranchInfo::default()
            }
        );
    }

    #[tokio::test]
    async fn reports_branch_before_the_first_commit() {
        let root = TempRoot::new();
        let repo = root.0.join("unborn");
        init_repo(&repo);
        assert_eq!(
            git_branch_info(&repo.to_string_lossy()).await,
            GitBranchInfo {
                branch: Some("main".into()),
                branches: vec!["main".into()],
                ..GitBranchInfo::default()
            }
        );
    }

    #[tokio::test]
    async fn reports_short_commit_when_head_is_detached() {
        let root = TempRoot::new();
        let repo = root.0.join("detached");
        init_repo(&repo);
        commit(&repo, "first");
        git(&repo, &["checkout", "-q", "--detach", "HEAD"]);
        let expected = git(&repo, &["rev-parse", "--short", "HEAD"]);
        assert_eq!(
            git_branch_info(&repo.to_string_lossy()).await,
            GitBranchInfo {
                detached_head: Some(expected),
                branches: vec!["main".into()],
                ..GitBranchInfo::default()
            }
        );
    }

    #[tokio::test]
    async fn reports_branch_when_a_tag_shares_its_name() {
        let root = TempRoot::new();
        let repo = root.0.join("tagged");
        init_repo(&repo);
        commit(&repo, "first");
        git(&repo, &["checkout", "-q", "-b", "mutis-probe"]);
        // `symbolic-ref --short` answers `heads/mutis-probe` once the tag exists.
        git(&repo, &["tag", "mutis-probe"]);
        assert_eq!(
            git_branch_info(&repo.to_string_lossy()).await,
            GitBranchInfo {
                branch: Some("mutis-probe".into()),
                branches: vec!["mutis-probe".into(), "main".into()],
                ..GitBranchInfo::default()
            }
        );
    }

    #[tokio::test]
    async fn reports_nothing_when_head_points_outside_the_branches() {
        let root = TempRoot::new();
        let repo = root.0.join("odd");
        init_repo(&repo);
        commit(&repo, "first");
        git(&repo, &["tag", "mutis-probe"]);
        git(&repo, &["symbolic-ref", "HEAD", "refs/tags/mutis-probe"]);
        // A symbolic HEAD that is not a branch is neither a branch nor a detached commit.
        assert_eq!(
            git_branch_info(&repo.to_string_lossy()).await,
            GitBranchInfo::default()
        );
    }

    #[tokio::test]
    async fn reports_nothing_outside_a_worktree() {
        let root = TempRoot::new();
        let plain = root.0.join("plain");
        fs::create_dir_all(&plain).unwrap();
        assert_eq!(
            git_branch_info(&plain.to_string_lossy()).await,
            GitBranchInfo::default()
        );

        // A folder that contains a repository is not itself inside one.
        let nested_repo = plain.join("child");
        init_repo(&nested_repo);
        assert_eq!(
            git_branch_info(&plain.to_string_lossy()).await,
            GitBranchInfo::default()
        );

        assert_eq!(git_branch_info("").await, GitBranchInfo::default());
        assert_eq!(
            git_branch_info("relative/path").await,
            GitBranchInfo::default()
        );
        assert_eq!(
            git_branch_info(&root.0.join("missing").to_string_lossy()).await,
            GitBranchInfo::default()
        );
    }

    #[tokio::test]
    async fn handler_returns_branch_and_detached_head_fields() {
        let root = TempRoot::new();
        let repo = root.0.join("repo");
        init_repo(&repo);
        let query = axum::extract::Query(std::collections::HashMap::from([(
            "path".to_owned(),
            repo.to_string_lossy().into_owned(),
        )]));
        let expected_path = crate::core::text::strip_verbatim(repo.canonicalize().unwrap())
            .to_string_lossy()
            .into_owned();
        let Json(value) = super::git_branch(query).await.unwrap();
        assert_eq!(
            value,
            json!({
                "branch": "main",
                "detachedHead": null,
                "branches": ["main"],
                "remote": null,
                "upstream": null,
                "ahead": 0,
                "behind": 0,
                "dirtyCount": 0,
                "hasConflicts": false,
                "mergeState": "none",
                "lastFetchedAt": null,
                "fetching": false,
                "ci": null,
                "gitMissing": false,
                "repos": [{
                    "name": "repo",
                    "path": expected_path,
                    "branch": "main",
                    "detachedHead": null,
                    "branches": ["main"],
                    "remote": null,
                    "upstream": null,
                    "ahead": 0,
                    "behind": 0,
                    "dirtyCount": 0,
                    "hasConflicts": false,
                    "mergeState": "none",
                    "lastFetchedAt": null,
                    "fetching": false,
                    "ci": null,
                }],
            })
        );
    }

    #[tokio::test]
    async fn switches_between_local_branches_and_from_detached_head() {
        let root = TempRoot::new();
        let repo = root.0.join("switchable");
        init_repo(&repo);
        commit(&repo, "first");
        git(&repo, &["branch", "feature/ui"]);
        git(&repo, &["branch", "mutis-probe"]);
        git(&repo, &["tag", "mutis-probe"]);

        let switched = switch_branch_in_worktree(&repo.to_string_lossy(), "feature/ui")
            .await
            .unwrap();
        assert_eq!(switched.branch.as_deref(), Some("feature/ui"));
        assert_eq!(switched.detached_head, None);
        assert_eq!(switched.branches.first().map(String::as_str), Some("feature/ui"));

        // Switching to a branch that shares its name with a tag must still check out the branch.
        let tagged = switch_branch_in_worktree(&repo.to_string_lossy(), "mutis-probe")
            .await
            .unwrap();
        assert_eq!(tagged.branch.as_deref(), Some("mutis-probe"));
        assert_eq!(tagged.detached_head, None);

        // Switching from detached HEAD back to an existing local branch works.
        git(&repo, &["checkout", "-q", "--detach", "HEAD"]);
        let back = switch_branch_in_worktree(&repo.to_string_lossy(), "main")
            .await
            .unwrap();
        assert_eq!(back.branch.as_deref(), Some("main"));
        assert_eq!(back.detached_head, None);
    }

    #[tokio::test]
    async fn rejects_invalid_missing_and_conflicting_branch_switches() {
        let root = TempRoot::new();
        let repo = root.0.join("guarded");
        init_repo(&repo);
        commit(&repo, "first");
        git(&repo, &["checkout", "-q", "-b", "other"]);
        commit(&repo, "second");
        git(&repo, &["checkout", "-q", "main"]);

        let bad_flag = switch_branch_in_worktree(&repo.to_string_lossy(), "--force")
            .await
            .unwrap_err();
        assert_eq!(bad_flag.status, StatusCode::BAD_REQUEST);

        let missing = switch_branch_in_worktree(&repo.to_string_lossy(), "does-not-exist")
            .await
            .unwrap_err();
        assert_eq!(missing.status, StatusCode::NOT_FOUND);

        // Dirty file conflicting with `other` must fail with CONFLICT instead of overwriting changes.
        fs::write(repo.join("file.txt"), "dirty local edit").unwrap();
        let conflict = switch_branch_in_worktree(&repo.to_string_lossy(), "other")
            .await
            .unwrap_err();
        assert_eq!(conflict.status, StatusCode::CONFLICT);
        assert!(conflict.message.contains("thay đổi chưa commit"));
    }

    #[tokio::test]
    async fn fetches_tracks_ahead_behind_and_fast_forward_pulls() {
        let root = TempRoot::new();
        let bare = root.0.join("origin.git");
        fs::create_dir_all(&bare).unwrap();
        git(&bare, &["init", "--bare", "-q", "-b", "main"]);

        let seed = root.0.join("seed");
        init_repo(&seed);
        commit(&seed, "initial");
        git(&seed, &["remote", "add", "origin", bare.to_str().unwrap()]);
        git(&seed, &["push", "-q", "-u", "origin", "main"]);

        let local = root.0.join("local");
        git(
            &root.0,
            &["clone", "-q", bare.to_str().unwrap(), local.to_str().unwrap()],
        );

        // Push two commits from seed so local is 2 commits behind after fetch.
        commit(&seed, "remote-1");
        commit(&seed, "remote-2");
        git(&seed, &["push", "-q", "origin", "main"]);

        let fetched = fetch_branch_in_worktree(&local.to_string_lossy())
            .await
            .unwrap();
        assert_eq!(fetched.remote.as_deref(), Some("origin"));
        assert_eq!(fetched.upstream.as_deref(), Some("origin/main"));
        assert_eq!(fetched.ahead, 0);
        assert_eq!(fetched.behind, 2);
        assert!(fetched.last_fetched_at.is_some());

        // Safe fast-forward pull brings local up to date cleanly.
        let pulled = pull_branch_in_worktree(&local.to_string_lossy())
            .await
            .unwrap();
        assert_eq!(pulled.ahead, 0);
        assert_eq!(pulled.behind, 0);
        assert_eq!(fs::read_to_string(local.join("file.txt")).unwrap(), "remote-2");

        // Now diverge: 1 new commit on remote + 1 new local commit.
        commit(&seed, "remote-3");
        git(&seed, &["push", "-q", "origin", "main"]);
        commit(&local, "local-1");

        let diverged = fetch_branch_in_worktree(&local.to_string_lossy())
            .await
            .unwrap();
        assert_eq!(diverged.ahead, 1);
        assert_eq!(diverged.behind, 1);

        // `--ff-only` must refuse diverged branches instead of auto-merging.
        let err = pull_branch_in_worktree(&local.to_string_lossy())
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert!(err.message.contains("--ff-only"));
    }

    #[tokio::test]
    async fn discovers_multiple_repos_in_workspace_and_root_with_nested_repo() {
        let root = TempRoot::new();
        let workspace = root.0.join("workspace");
        let backend = workspace.join("backend");
        let frontend = workspace.join("frontend");
        init_repo(&backend);
        commit(&backend, "api");
        git(&backend, &["checkout", "-q", "-b", "dev"]);
        init_repo(&frontend);
        commit(&frontend, "web");

        let (top, repos, git_missing) = discover_repos_in_dir(&workspace, false).await;
        assert!(!git_missing);
        assert_eq!(top, GitBranchInfo::default());
        assert_eq!(repos.len(), 2);
        assert_eq!(repos[0].name, "backend");
        assert_eq!(repos[0].info.branch.as_deref(), Some("dev"));
        assert_eq!(repos[1].name, "frontend");
        assert_eq!(repos[1].info.branch.as_deref(), Some("main"));

        // A root repo that also contains a nested repo reports both, root first.
        let mono = root.0.join("mono");
        init_repo(&mono);
        commit(&mono, "root");
        let mobile = mono.join("mobile");
        init_repo(&mobile);
        commit(&mobile, "app");
        git(&mobile, &["checkout", "-q", "-b", "ios"]);

        let (mono_top, mono_repos, mono_missing) = discover_repos_in_dir(&mono, false).await;
        assert!(!mono_missing);
        assert_eq!(mono_top.branch.as_deref(), Some("main"));
        assert_eq!(mono_repos.len(), 2);
        assert_eq!(mono_repos[0].name, "mono");
        assert_eq!(mono_repos[0].info.branch.as_deref(), Some("main"));
        assert_eq!(mono_repos[1].name, "mobile");
        assert_eq!(mono_repos[1].info.branch.as_deref(), Some("ios"));
    }

    #[tokio::test]
    async fn reports_git_missing_only_when_git_binary_absent_and_git_marker_exists() {
        let root = TempRoot::new();
        let plain = root.0.join("plain");
        fs::create_dir_all(&plain).unwrap();

        assert_eq!(
            probe_work_tree_with(&plain, "mutis-nonexistent-git-binary-for-test").await,
            WorkTreeProbe::GitNotFound
        );

        // Plain folder without `.git`: stay silent even when Git is missing.
        let (_, repos, missing) =
            discover_repos_with_probe(&plain, false, WorkTreeProbe::GitNotFound).await;
        assert!(repos.is_empty());
        assert!(!missing);

        // Ignored nested dir like node_modules/.git does not trigger missing-Git notice.
        let ignored = plain.join("node_modules").join("pkg").join(".git");
        fs::create_dir_all(&ignored).unwrap();
        let (_, _, ignored_missing) =
            discover_repos_with_probe(&plain, false, WorkTreeProbe::GitNotFound).await;
        assert!(!ignored_missing);

        // Root repo with `.git` directory + nested subdirectory both trigger missing-Git notice.
        let repo = root.0.join("repo");
        let nested = repo.join("src").join("components");
        fs::create_dir_all(repo.join(".git")).unwrap();
        fs::create_dir_all(&nested).unwrap();
        let (_, _, repo_missing) =
            discover_repos_with_probe(&repo, false, WorkTreeProbe::GitNotFound).await;
        let (_, _, nested_missing) =
            discover_repos_with_probe(&nested, false, WorkTreeProbe::GitNotFound).await;
        assert!(repo_missing);
        assert!(nested_missing);

        // Linked worktree / submodule with `.git` file triggers missing-Git notice.
        let worktree = root.0.join("worktree");
        fs::create_dir_all(&worktree).unwrap();
        fs::write(worktree.join(".git"), "gitdir: ../repo/.git/worktrees/wt\n").unwrap();
        let (_, _, worktree_missing) =
            discover_repos_with_probe(&worktree, false, WorkTreeProbe::GitNotFound).await;
        assert!(worktree_missing);

        // Multi-repo workspace folder with direct child `.git` triggers missing-Git notice.
        let workspace = root.0.join("workspace");
        fs::create_dir_all(workspace.join("api").join(".git")).unwrap();
        let (_, _, workspace_missing) =
            discover_repos_with_probe(&workspace, false, WorkTreeProbe::GitNotFound).await;
        assert!(workspace_missing);

        let payload = branch_json_with_status(GitBranchInfo::default(), &[], true);
        assert_eq!(payload["gitMissing"], Value::Bool(true));
        assert_eq!(payload["branch"], Value::Null);
    }

    #[tokio::test]
    async fn merge_pull_merges_diverged_branch_and_keeps_remote_unchanged() {
        let root = TempRoot::new();
        let fixture = init_remote_fixture(&root.0);

        commit_file(&fixture.seed, "remote.txt", "remote-change");
        git(&fixture.seed, &["push", "-q", "origin", "main"]);
        commit_file(&fixture.local, "local.txt", "local-change");

        let diverged = fetch_branch_in_worktree(&fixture.local.to_string_lossy())
            .await
            .unwrap();
        assert_eq!(diverged.ahead, 1);
        assert_eq!(diverged.behind, 1);

        let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
        let remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);

        let merged = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
            .await
            .unwrap();
        assert_eq!(merged.branch.as_deref(), Some("main"));
        assert_eq!(merged.ahead, 2);
        assert_eq!(merged.behind, 0);
        assert!(merged.last_fetched_at.is_some());

        // Both original commits stay in history as the two parents of the merge commit.
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD^1"]), local_head);
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD^2"]), remote_head);
        let subjects = git(&fixture.local, &["log", "--format=%s"]);
        assert!(subjects.contains("local-change"));
        assert!(subjects.contains("remote-change"));
        assert_eq!(
            fs::read_to_string(fixture.local.join("local.txt")).unwrap(),
            "local-change"
        );
        assert_eq!(
            fs::read_to_string(fixture.local.join("remote.txt")).unwrap(),
            "remote-change"
        );

        // The remote stays at the old commit until the user pushes.
        assert_eq!(git(&fixture.bare, &["rev-parse", "refs/heads/main"]), remote_head);
    }

    #[tokio::test]
    async fn merge_pull_reports_conflict_and_keeps_merge_state() {
        let root = TempRoot::new();
        let fixture = init_remote_fixture(&root.0);

        commit_file(&fixture.seed, "file.txt", "remote-edit");
        git(&fixture.seed, &["push", "-q", "origin", "main"]);
        commit_file(&fixture.local, "file.txt", "local-edit");

        let diverged = fetch_branch_in_worktree(&fixture.local.to_string_lossy())
            .await
            .unwrap();
        assert_eq!(diverged.ahead, 1);
        assert_eq!(diverged.behind, 1);

        let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
        let remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);

        let err = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert!(err.message.contains("xung đột"));
        assert!(err.message.contains("git merge --abort"));

        // HEAD and remote are untouched; the merge stays pending for the user.
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);
        assert_eq!(git(&fixture.bare, &["rev-parse", "refs/heads/main"]), remote_head);
        assert_eq!(
            git(&fixture.local, &["rev-parse", "--verify", "MERGE_HEAD"]),
            remote_head
        );
        let status = git(&fixture.local, &["status", "--porcelain"]);
        assert!(status.contains("UU file.txt"), "status: {status}");

        // A second pull while the merge is pending explains how to finish or abort it.
        let pending = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
            .await
            .unwrap_err();
        assert_eq!(pending.status, StatusCode::CONFLICT);
        assert!(pending.message.contains("xung đột"));
        assert!(pending.message.contains("git merge --abort"));

        // The user can abort the pending merge and return to the original HEAD.
        git(&fixture.local, &["merge", "--abort"]);
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);
        assert_eq!(git(&fixture.local, &["status", "--porcelain"]), "");
    }

    #[tokio::test]
    async fn reports_has_conflicts_for_diverged_branch_until_merge_abort() {
        let root = TempRoot::new();
        let fixture = init_remote_fixture(&root.0);

        commit_file(&fixture.seed, "file.txt", "remote-edit");
        git(&fixture.seed, &["push", "-q", "origin", "main"]);
        commit_file(&fixture.local, "file.txt", "local-edit");

        // Diverged branches before merging: no conflict in the worktree yet.
        let before = fetch_branch_in_worktree(&fixture.local.to_string_lossy())
            .await
            .unwrap();
        assert_eq!(before.ahead, 1);
        assert_eq!(before.behind, 1);
        assert_eq!(before.dirty_count, 0);
        assert!(!before.has_conflicts);

        // The merge stops on a UU file; the same status run reports the conflict.
        let err = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        let status = git(&fixture.local, &["status", "--porcelain"]);
        assert!(status.contains("UU file.txt"), "status: {status}");

        let conflicted = git_branch_info(&fixture.local.to_string_lossy()).await;
        assert!(conflicted.has_conflicts);
        assert_eq!(conflicted.dirty_count, 1);

        // Root and per-repo responses both expose the flag.
        let (top, repos, _) = discover_repos_in_dir(&fixture.local, false).await;
        assert!(top.has_conflicts);
        assert_eq!(top.dirty_count, 1);
        assert_eq!(repos.len(), 1);
        assert!(repos[0].info.has_conflicts);
        let payload = branch_json(top, &repos);
        assert_eq!(payload["hasConflicts"], Value::Bool(true));
        assert_eq!(payload["dirtyCount"], json!(1));
        assert_eq!(payload["repos"][0]["hasConflicts"], Value::Bool(true));
        assert_eq!(payload["repos"][0]["dirtyCount"], json!(1));

        // Aborting the merge clears the conflict flag again.
        git(&fixture.local, &["merge", "--abort"]);
        let after = git_branch_info(&fixture.local.to_string_lossy()).await;
        assert!(!after.has_conflicts);
        assert_eq!(after.merge_state, GitMergeState::None);
        assert_eq!(after.dirty_count, 0);
    }

    #[tokio::test]
    async fn continues_only_a_resolved_merge_and_leaves_other_files_untouched() {
        let root = TempRoot::new();
        let fixture = init_remote_fixture(&root.0);
        let path = fixture.local.to_string_lossy().into_owned();
        let request = || Json(PathRequest { path: path.clone() });

        commit_file(&fixture.seed, "file.txt", "remote-edit");
        git(&fixture.seed, &["push", "-q", "origin", "main"]);
        commit_file(&fixture.local, "file.txt", "local-edit");
        let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
        let remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);
        merge_pull_branch_in_worktree(&path, "main")
            .await
            .unwrap_err();

        let blocked = git_branch_info(&path).await;
        assert!(blocked.has_conflicts);
        assert_eq!(blocked.merge_state, GitMergeState::Pending);
        let err = continue_git_merge(request()).await.unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);

        std::fs::write(fixture.local.join("file.txt"), "resolved\n").unwrap();
        git(&fixture.local, &["add", "--", "file.txt"]);
        std::fs::write(fixture.local.join("draft.txt"), "keep this untracked\n").unwrap();
        let (top, repos, _) = discover_repos_in_dir(&fixture.local, false).await;
        let ready = branch_json(top, &repos);
        assert_eq!(ready["hasConflicts"], json!(false));
        assert_eq!(ready["mergeState"], json!("ready"));
        assert_eq!(ready["repos"][0]["mergeState"], json!("ready"));

        let Json(completed) = continue_git_merge(request()).await.unwrap();
        assert_eq!(completed["mergeState"], json!("none"));
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD^1"]), local_head);
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD^2"]), remote_head);
        assert_eq!(git(&fixture.local, &["show", "HEAD:file.txt"]), "resolved");
        assert_eq!(git(&fixture.local, &["status", "--porcelain"]), "?? draft.txt");
        assert_eq!(git(&fixture.bare, &["rev-parse", "refs/heads/main"]), remote_head);
        assert_eq!(merge_in_progress(&fixture.local).await, Some(false));

        let merge_head = git(&fixture.local, &["rev-parse", "HEAD"]);
        let err = continue_git_merge(request()).await.unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), merge_head);
    }

    #[test]
    fn porcelain_summary_counts_entries_and_detects_conflicts() {
        assert_eq!(parse_porcelain_summary(b""), (0, false));

        // Rename/copy entries carry the original path in the next NUL field; it is not counted.
        assert_eq!(
            parse_porcelain_summary(b"R  new.txt\0old.txt\0 M dirty.txt\0"),
            (2, false)
        );

        // Conflict codes match classify_status in the Commit box.
        for code in ["UU", "AA", "DD", "AU", "UA", "DU", "UD"] {
            let raw = format!("{code} conflict.txt\0");
            assert_eq!(
                parse_porcelain_summary(raw.as_bytes()),
                (1, true),
                "code {code}"
            );
        }
        assert_eq!(parse_porcelain_summary(b"?? untracked.txt\0"), (1, false));
    }

    #[tokio::test]
    async fn merge_pull_rejects_mismatched_branch_and_dirty_worktree_before_merge() {
        let root = TempRoot::new();
        let fixture = init_remote_fixture(&root.0);

        commit_file(&fixture.seed, "remote.txt", "remote-change");
        git(&fixture.seed, &["push", "-q", "origin", "main"]);
        commit_file(&fixture.local, "local.txt", "local-change");

        let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
        let remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);

        // A branch name that is not the checked-out branch is rejected before any merge.
        let mismatch = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "other")
            .await
            .unwrap_err();
        assert_eq!(mismatch.status, StatusCode::BAD_REQUEST);
        assert!(mismatch.message.contains("không khớp"));
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);
        assert!(!git_try(
            &fixture.local,
            &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]
        )
        .status
        .success());

        // A dirty worktree is rejected before the merge runs.
        fs::write(fixture.local.join("local.txt"), "dirty local edit").unwrap();
        let dirty = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
            .await
            .unwrap_err();
        assert_eq!(dirty.status, StatusCode::CONFLICT);
        assert!(dirty.message.contains("thay đổi chưa commit"));
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);
        assert_eq!(git(&fixture.bare, &["rev-parse", "refs/heads/main"]), remote_head);
        assert!(!git_try(
            &fixture.local,
            &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]
        )
        .status
        .success());
        assert_eq!(
            fs::read_to_string(fixture.local.join("local.txt")).unwrap(),
            "dirty local edit"
        );

        // An untracked file also counts as an uncommitted change.
        git(&fixture.local, &["checkout", "--", "local.txt"]);
        fs::write(fixture.local.join("untracked.txt"), "untracked").unwrap();
        let untracked = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
            .await
            .unwrap_err();
        assert_eq!(untracked.status, StatusCode::CONFLICT);
        assert!(untracked.message.contains("thay đổi chưa commit"));
        fs::remove_file(fixture.local.join("untracked.txt")).unwrap();

        // A branch without an upstream is rejected.
        git(&fixture.local, &["checkout", "-q", "-b", "no-upstream"]);
        let no_upstream =
            merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "no-upstream")
                .await
                .unwrap_err();
        assert_eq!(no_upstream.status, StatusCode::BAD_REQUEST);
        assert!(no_upstream.message.contains("chưa liên kết"));
    }

    #[tokio::test]
    async fn pull_handler_keeps_legacy_path_only_request_and_accepts_merge_branch() {
        let root = TempRoot::new();
        let fixture = init_remote_fixture(&root.0);

        commit_file(&fixture.seed, "remote.txt", "remote-change");
        git(&fixture.seed, &["push", "-q", "origin", "main"]);

        // Legacy request with only `path` still fast-forwards.
        let legacy: PullGitBranchRequest =
            serde_json::from_value(json!({ "path": fixture.local.to_string_lossy() })).unwrap();
        assert!(legacy.merge_branch.is_none());
        let Json(value) = pull_git_branch(Json(legacy)).await.unwrap();
        assert_eq!(value["behind"], 0);
        assert_eq!(value["ahead"], 0);
        assert_eq!(
            fs::read_to_string(fixture.local.join("remote.txt")).unwrap(),
            "remote-change"
        );

        // Diverge again: the legacy request still refuses, `mergeBranch` merges.
        commit_file(&fixture.seed, "remote-2.txt", "remote-change-2");
        git(&fixture.seed, &["push", "-q", "origin", "main"]);
        commit_file(&fixture.local, "local-2.txt", "local-change-2");

        let legacy_diverged: PullGitBranchRequest =
            serde_json::from_value(json!({ "path": fixture.local.to_string_lossy() })).unwrap();
        let err = pull_git_branch(Json(legacy_diverged)).await.unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert!(err.message.contains("--ff-only"));

        let merge_request: PullGitBranchRequest = serde_json::from_value(json!({
            "path": fixture.local.to_string_lossy(),
            "mergeBranch": "main",
        }))
        .unwrap();
        let Json(merged) = pull_git_branch(Json(merge_request)).await.unwrap();
        assert_eq!(merged["branch"], "main");
        assert_eq!(merged["behind"], 0);
        assert_eq!(merged["ahead"], 2);
    }

    #[tokio::test]
    async fn merge_pull_rejects_deleted_upstream_ref_without_touching_worktree() {
        let root = TempRoot::new();
        let fixture = init_remote_fixture(&root.0);

        commit_file(&fixture.seed, "remote.txt", "remote-change");
        git(&fixture.seed, &["push", "-q", "origin", "main"]);
        commit_file(&fixture.local, "local.txt", "local-change");

        let diverged = fetch_branch_in_worktree(&fixture.local.to_string_lossy())
            .await
            .unwrap();
        assert_eq!(diverged.ahead, 1);
        assert_eq!(diverged.behind, 1);

        // Keep the stale remote-tracking ref: prune is disabled and the upstream branch is deleted directly on the bare remote.
        git(&fixture.local, &["config", "fetch.prune", "false"]);
        git(&fixture.local, &["config", "remote.origin.prune", "false"]);
        let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
        let remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);
        assert_eq!(
            git(&fixture.local, &["rev-parse", "refs/remotes/origin/main"]),
            remote_head
        );
        git(&fixture.bare, &["update-ref", "-d", "refs/heads/main"]);
        assert!(!git_try(
            &fixture.bare,
            &["rev-parse", "--verify", "--quiet", "refs/heads/main"]
        )
        .status
        .success());
        assert_eq!(
            git(&fixture.local, &["rev-parse", "refs/remotes/origin/main"]),
            remote_head
        );

        let err = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert!(err.message.contains("không còn tồn tại"));
        assert!(err.message.contains("refs/heads/main"));
        assert!(err.message.contains("origin"));

        // The local HEAD, worktree and merge state stay untouched.
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);
        assert_eq!(git(&fixture.local, &["status", "--porcelain"]), "");
        assert_eq!(
            fs::read_to_string(fixture.local.join("local.txt")).unwrap(),
            "local-change"
        );
        assert!(!fixture.local.join("remote.txt").exists());
        assert!(!git_try(
            &fixture.local,
            &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]
        )
        .status
        .success());
        // The stale tracking ref is not advanced and the remote stays without the branch.
        assert_eq!(
            git(&fixture.local, &["rev-parse", "refs/remotes/origin/main"]),
            remote_head
        );
        assert!(!git_try(
            &fixture.bare,
            &["rev-parse", "--verify", "--quiet", "refs/heads/main"]
        )
        .status
        .success());
    }

    #[tokio::test]
    async fn merge_pull_merges_upstream_when_local_branch_name_differs_from_remote() {
        let root = TempRoot::new();
        let fixture = init_remote_fixture(&root.0);

        // Local branch name differs from the remote branch it tracks.
        git(&fixture.local, &["checkout", "-q", "-b", "local-feature"]);
        git(
            &fixture.local,
            &["branch", "--set-upstream-to=origin/main", "local-feature"],
        );
        assert_eq!(
            git(&fixture.local, &["config", "--get", "branch.local-feature.merge"]),
            "refs/heads/main"
        );

        commit_file(&fixture.seed, "remote.txt", "remote-change");
        git(&fixture.seed, &["push", "-q", "origin", "main"]);
        commit_file(&fixture.local, "local.txt", "local-change");

        let diverged = fetch_branch_in_worktree(&fixture.local.to_string_lossy())
            .await
            .unwrap();
        assert_eq!(diverged.branch.as_deref(), Some("local-feature"));
        assert_eq!(diverged.upstream.as_deref(), Some("origin/main"));
        assert_eq!(diverged.ahead, 1);
        assert_eq!(diverged.behind, 1);

        let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
        let remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);

        let merged = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "local-feature")
            .await
            .unwrap();
        assert_eq!(merged.branch.as_deref(), Some("local-feature"));
        assert_eq!(merged.upstream.as_deref(), Some("origin/main"));
        assert_eq!(merged.ahead, 2);
        assert_eq!(merged.behind, 0);

        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD^1"]), local_head);
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD^2"]), remote_head);
        assert_eq!(
            fs::read_to_string(fixture.local.join("local.txt")).unwrap(),
            "local-change"
        );
        assert_eq!(
            fs::read_to_string(fixture.local.join("remote.txt")).unwrap(),
            "remote-change"
        );
        assert_eq!(git(&fixture.bare, &["rev-parse", "refs/heads/main"]), remote_head);
    }

    #[tokio::test]
    async fn merge_pull_rejects_non_fast_forward_fetch_with_custom_refspec_mapping() {
        let root = TempRoot::new();
        let fixture = init_remote_fixture(&root.0);

        // Map origin/main to a local mirror ref and make the current branch track that mapping.
        git(
            &fixture.local,
            &["config", "remote.origin.fetch", "refs/heads/main:refs/heads/mirror"],
        );
        git(&fixture.local, &["fetch", "-q", "origin"]);
        assert_eq!(
            git(&fixture.local, &["rev-parse", "--symbolic-full-name", "@{u}"]),
            "refs/heads/mirror"
        );
        let mirror_head = git(&fixture.local, &["rev-parse", "refs/heads/mirror"]);

        // Local work stays on main; the remote main is rewritten to an unrelated history.
        commit_file(&fixture.local, "local.txt", "local-change");
        let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
        fs::write(fixture.seed.join("file.txt"), "rewritten-initial").unwrap();
        git(&fixture.seed, &["add", "--", "file.txt"]);
        git(
            &fixture.seed,
            &[
                "-c",
                "user.name=Test",
                "-c",
                "user.email=test@example.com",
                "-c",
                "commit.gpgsign=false",
                "commit",
                "-q",
                "--amend",
                "--no-edit",
            ],
        );
        git(&fixture.seed, &["push", "-q", "--force", "origin", "main"]);
        let rewritten_remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);
        assert_ne!(rewritten_remote_head, mirror_head);

        let err = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
            .await
            .unwrap_err();
        assert_eq!(err.status, StatusCode::CONFLICT);
        assert!(err.message.contains("bị từ chối"));
        assert!(err.message.contains("refs/heads/main"));
        assert!(err.message.contains("remote.origin.fetch"));

        // The mirror ref, HEAD and worktree stay untouched and no merge starts.
        assert_eq!(
            git(&fixture.local, &["rev-parse", "refs/heads/mirror"]),
            mirror_head
        );
        assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);
        assert_eq!(git(&fixture.local, &["status", "--porcelain"]), "");
        assert_eq!(
            fs::read_to_string(fixture.local.join("local.txt")).unwrap(),
            "local-change"
        );
        assert_eq!(
            fs::read_to_string(fixture.local.join("file.txt")).unwrap(),
            "initial"
        );
        assert!(!git_try(
            &fixture.local,
            &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]
        )
        .status
        .success());
    }
}

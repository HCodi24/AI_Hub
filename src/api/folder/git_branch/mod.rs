mod discovery;
mod errors;
mod merge;
mod network;
mod ops;
mod status;
#[cfg(test)]
mod tests;

use super::git_ci::GitCiStatus;
use crate::api::ApiResult;
use axum::Json;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

pub(super) use discovery::is_inside_work_tree;
pub(super) use errors::{format_network_error, format_pull_error};
pub(super) use network::{git_network_output, record_fetch_done};
pub(super) use status::{git_branch_info_in_dir, is_conflict_status};

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(self) enum GitMergeState {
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
    pub(self) merge_state: GitMergeState,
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
    let (info, repos, git_missing) = discovery::discover_repos_in_dir(&dir, true).await;
    Ok(Json(branch_json_with_status(info, &repos, git_missing)))
}

/// Switches the Git worktree containing `body.path` to an existing local branch `body.branch`.
pub(crate) async fn switch_git_branch(
    Json(body): Json<SwitchGitBranchRequest>,
) -> ApiResult<Json<Value>> {
    let info = ops::switch_branch_in_worktree(&body.path, &body.branch).await?;
    Ok(Json(branch_json(info, &[])))
}

/// Explicitly fetches the tracked remote of the current branch and returns fresh counts.
pub(crate) async fn fetch_git_branch(Json(body): Json<PathRequest>) -> ApiResult<Json<Value>> {
    let info = ops::fetch_branch_in_worktree(&body.path).await?;
    Ok(Json(branch_json(info, &[])))
}

/// Pulls incoming commits on the current branch using `--ff-only`, or merges the
/// tracked upstream into `mergeBranch` when the request names the checked-out branch.
pub(crate) async fn pull_git_branch(
    Json(body): Json<PullGitBranchRequest>,
) -> ApiResult<Json<Value>> {
    let info = match body.merge_branch.as_deref() {
        Some(branch) => merge::merge_pull_branch_in_worktree(&body.path, branch).await?,
        None => ops::pull_branch_in_worktree(&body.path).await?,
    };
    Ok(Json(branch_json(info, &[])))
}

pub(crate) async fn continue_git_merge(Json(body): Json<PathRequest>) -> ApiResult<Json<Value>> {
    let info = merge::continue_merge_in_worktree(&body.path).await?;
    Ok(Json(branch_json(info, &[])))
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

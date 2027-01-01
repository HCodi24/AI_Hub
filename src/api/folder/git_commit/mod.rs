mod diff;
mod history;
mod ops;
#[cfg(test)]
mod tests;

use super::git_branch::{
    branch_json, git_branch_info_in_dir, is_inside_work_tree, valid_workdir, PathRequest,
};
use super::git_ci::trigger_ci_refresh;
use crate::api::{ApiError, ApiResult};
use crate::core::process::git_output;
use axum::{http::StatusCode, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    path::{Component, Path, PathBuf},
};

pub(self) const MAX_STATUS_FILES: usize = 500;
const MAX_HISTORY_COMMITS: usize = 100;
const DEFAULT_HISTORY_COMMITS: usize = 50;
pub(self) const MAX_DIFF_BYTES: usize = 256 * 1024;

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct GitStatusFile {
    pub(self) path: String,
    pub(self) old_path: Option<String>,
    pub(self) status: &'static str,
    pub(self) staged: bool,
    pub(self) unstaged: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(self) struct GitCommitHistoryEntry {
    pub(self) hash: String,
    pub(self) short_hash: String,
    pub(self) author: String,
    pub(self) timestamp: i64,
    pub(self) subject: String,
    pub(self) body: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(self) struct GitCommitFileEntry {
    pub(self) path: String,
    pub(self) old_path: Option<String>,
    pub(self) status: &'static str,
}

#[derive(Deserialize)]
pub(crate) struct CommitGitRequest {
    path: String,
    message: String,
    files: Vec<String>,
    #[serde(default)]
    push: bool,
}

/// Lists uncommitted working-tree files and push readiness for the Git repo containing `path`.
pub(crate) async fn git_commit_status(
    axum::extract::Query(q): axum::extract::Query<HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let path = q.get("path").cloned().unwrap_or_default();
    let repo_root = resolve_repo_root(&path).await?;
    let (info, (files, truncated)) = tokio::join!(
        git_branch_info_in_dir(&repo_root),
        diff::list_status_files(&repo_root),
    );
    let push_remote = match (&info.branch, &info.remote) {
        (Some(_), Some(remote)) => Some(remote.clone()),
        (Some(_), None) => ops::default_push_remote(&repo_root).await,
        (None, _) => None,
    };
    let can_push = info.branch.is_some() && push_remote.is_some();
    Ok(Json(json!({
        "branch": info.branch,
        "detachedHead": info.detached_head,
        "remote": info.remote,
        "upstream": info.upstream,
        "ahead": info.ahead,
        "behind": info.behind,
        "canPush": can_push,
        "pushRemote": push_remote,
        "files": files,
        "truncated": truncated,
    })))
}

/// Returns the unified diff for one working-tree file, or for one file inside a historical commit.
pub(crate) async fn git_commit_diff(
    axum::extract::Query(q): axum::extract::Query<HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let path = q.get("path").cloned().unwrap_or_default();
    let file = q.get("file").cloned().unwrap_or_default();
    let commit = q
        .get("commit")
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    let old_file = q
        .get("oldFile")
        .map(|s| s.trim().to_owned())
        .filter(|s| !s.is_empty());
    let repo_root = resolve_repo_root(&path).await?;
    validate_rel_path(&file)?;
    if let Some(old) = old_file.as_deref() {
        validate_rel_path(old)?;
    }
    let (diff, binary, truncated) = match commit.as_deref() {
        Some(hash) => {
            validate_commit_hash(hash)?;
            history::commit_file_diff_in_repo(&repo_root, hash, &file, old_file.as_deref()).await?
        }
        None => diff::file_diff_in_repo(&repo_root, &file).await?,
    };
    Ok(Json(json!({
        "file": file,
        "diff": diff,
        "binary": binary,
        "truncated": truncated,
    })))
}

/// Lists recent commits on the current branch for the repo containing `path`.
pub(crate) async fn git_commit_history(
    axum::extract::Query(q): axum::extract::Query<HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let path = q.get("path").cloned().unwrap_or_default();
    let limit = q
        .get("limit")
        .and_then(|v| v.parse::<usize>().ok())
        .unwrap_or(DEFAULT_HISTORY_COMMITS)
        .clamp(1, MAX_HISTORY_COMMITS);
    let repo_root = resolve_repo_root(&path).await?;
    let commits = history::list_commit_history(&repo_root, limit).await?;
    Ok(Json(json!({ "commits": commits })))
}

/// Lists files changed by a specific historical commit in the repo containing `path`.
pub(crate) async fn git_commit_files(
    axum::extract::Query(q): axum::extract::Query<HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let path = q.get("path").cloned().unwrap_or_default();
    let hash = q
        .get("hash")
        .map(|s| s.trim().to_owned())
        .unwrap_or_default();
    let repo_root = resolve_repo_root(&path).await?;
    validate_commit_hash(&hash)?;
    let (files, truncated) = history::list_commit_files(&repo_root, &hash).await?;
    Ok(Json(json!({
        "hash": hash,
        "files": files,
        "truncated": truncated,
    })))
}

/// Commits only the selected files in the repo containing `body.path`, optionally pushing afterward.
pub(crate) async fn git_commit(Json(body): Json<CommitGitRequest>) -> ApiResult<Json<Value>> {
    let repo_root = resolve_repo_root(&body.path).await?;
    let message = body.message.trim();
    if message.is_empty() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Vui lòng nhập nội dung commit.",
        ));
    }
    if body.files.is_empty() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Vui lòng chọn ít nhất một tệp để commit.",
        ));
    }
    for file in &body.files {
        validate_rel_path(file)?;
    }

    let before_info = git_branch_info_in_dir(&repo_root).await;
    if body.push && before_info.branch.is_none() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Không thể push khi đang ở trạng thái HEAD tách nhánh.",
        ));
    }

    let pathspecs = ops::expand_rename_pathspecs(&repo_root, &body.files).await;
    ops::stage_and_commit(&repo_root, message, &pathspecs).await?;

    let commit_hash = git_output(&repo_root, &["rev-parse", "--short", "HEAD"])
        .await
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
        .filter(|hash| !hash.is_empty());

    let (pushed, push_error) = if body.push {
        match ops::push_in_repo(&repo_root).await {
            Ok(()) => (true, None),
            Err((_, msg)) => (false, Some(msg)),
        }
    } else {
        (false, None)
    };

    let info = git_branch_info_in_dir(&repo_root).await;
    if pushed {
        trigger_ci_refresh(&repo_root, info.branch.as_deref(), info.remote.as_deref());
    }
    Ok(Json(json!({
        "committed": true,
        "commitHash": commit_hash,
        "pushed": pushed,
        "pushError": push_error,
        "branchInfo": branch_json(info, &[]),
    })))
}

/// Pushes local commits on the current branch safely (no force push).
pub(crate) async fn push_git_branch(Json(body): Json<PathRequest>) -> ApiResult<Json<Value>> {
    let repo_root = resolve_repo_root(&body.path).await?;
    ops::push_in_repo(&repo_root)
        .await
        .map_err(|(status, msg)| ApiError::new(status, msg))?;
    let info = git_branch_info_in_dir(&repo_root).await;
    trigger_ci_refresh(&repo_root, info.branch.as_deref(), info.remote.as_deref());
    Ok(Json(branch_json(info, &[])))
}

async fn resolve_repo_root(path: &str) -> ApiResult<PathBuf> {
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
    let output = git_output(&dir, &["rev-parse", "--show-toplevel"])
        .await
        .map_err(|error| {
            ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Không chạy được git: {error}"),
            )
        })?;
    if !output.status.success() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Không xác định được thư mục gốc của kho Git.",
        ));
    }
    let raw = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    let canonical = Path::new(&raw)
        .canonicalize()
        .map(crate::core::text::strip_verbatim)
        .unwrap_or_else(|_| PathBuf::from(raw));
    Ok(canonical)
}

fn validate_rel_path(file: &str) -> ApiResult<()> {
    if file.is_empty() || file.contains('\0') {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Đường dẫn tệp không hợp lệ.",
        ));
    }
    let path = Path::new(file);
    if path.is_absolute() {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Đường dẫn tệp phải là đường dẫn tương đối trong kho Git.",
        ));
    }
    for component in path.components() {
        if matches!(
            component,
            Component::ParentDir | Component::RootDir | Component::Prefix(_)
        ) {
            return Err(ApiError::new(
                StatusCode::BAD_REQUEST,
                "Đường dẫn tệp không hợp lệ.",
            ));
        }
    }
    Ok(())
}

fn validate_commit_hash(hash: &str) -> ApiResult<()> {
    if hash.len() < 4 || hash.len() > 40 || !hash.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Mã commit không hợp lệ.",
        ));
    }
    Ok(())
}

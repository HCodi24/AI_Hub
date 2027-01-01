use super::super::git_ci::trigger_ci_refresh;
use super::discovery::is_inside_work_tree;
use super::errors::{format_merge_error, merge_conflict_error, merge_pending_error};
use super::network::PULL_TIMEOUT;
use super::ops::fetch_upstream_ref;
use super::status::{
    dirty_entry_count, git_branch_info_in_dir, upstream_remote_ref, upstream_tracking_ref,
    worktree_status_summary,
};
use super::{valid_workdir, GitBranchInfo};
use crate::api::{ApiError, ApiResult};
use crate::core::process::{configure_hidden, git_output, run_with_timeout};
use axum::http::StatusCode;
use std::path::Path;
use std::process::Stdio;
use tokio::process::Command;

pub(super) async fn merge_in_progress(dir: &Path) -> Option<bool> {
    match git_output(dir, &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).await {
        Ok(output) if output.status.success() => Some(true),
        Ok(output) if output.status.code() == Some(1) => Some(false),
        _ => None,
    }
}

pub(super) async fn continue_merge_in_worktree(path: &str) -> ApiResult<GitBranchInfo> {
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

pub(super) async fn merge_pull_branch_in_worktree(
    path: &str,
    merge_branch: &str,
) -> ApiResult<GitBranchInfo> {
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

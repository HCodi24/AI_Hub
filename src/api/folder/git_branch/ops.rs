use super::super::git_ci::trigger_ci_refresh;
use super::discovery::is_inside_work_tree;
use super::errors::{
    format_network_error, format_pull_error, format_switch_error, merge_pending_error,
};
use super::merge::merge_in_progress;
use super::network::{git_network_output, record_fetch_done, FETCH_TIMEOUT, PULL_TIMEOUT};
use super::status::{git_branch_info_in_dir, list_local_branches};
use super::{valid_workdir, GitBranchInfo};
use crate::api::{ApiError, ApiResult};
use crate::core::process::git_output;
use axum::http::StatusCode;
use std::path::Path;

pub(super) async fn switch_branch_in_worktree(path: &str, branch: &str) -> ApiResult<GitBranchInfo> {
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

pub(super) async fn fetch_branch_in_worktree(path: &str) -> ApiResult<GitBranchInfo> {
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

pub(super) async fn fetch_upstream_ref(dir: &Path, remote: &str, remote_ref: &str) -> ApiResult<()> {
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

pub(super) async fn pull_branch_in_worktree(path: &str) -> ApiResult<GitBranchInfo> {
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

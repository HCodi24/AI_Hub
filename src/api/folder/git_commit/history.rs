use super::diff::{has_head, truncate_utf8};
use super::{GitCommitFileEntry, GitCommitHistoryEntry, MAX_DIFF_BYTES, MAX_STATUS_FILES};
use crate::api::{ApiError, ApiResult};
use crate::core::process::git_output;
use axum::http::StatusCode;
use std::path::Path;

pub(super) async fn list_commit_history(
    repo_root: &Path,
    limit: usize,
) -> ApiResult<Vec<GitCommitHistoryEntry>> {
    if !has_head(repo_root).await {
        return Ok(Vec::new());
    }
    let limit_arg = limit.to_string();
    let output = git_output(
        repo_root,
        &[
            "log",
            "-n",
            &limit_arg,
            "--format=%H%x1f%h%x1f%an%x1f%at%x1f%s%x1f%b%x1e",
        ],
    )
    .await
    .map_err(|error| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Không đọc được lịch sử commit: {error}"),
        )
    })?;
    if !output.status.success() {
        return Ok(Vec::new());
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    let mut commits = Vec::new();
    for record in raw.split('\x1e') {
        let trimmed = record.trim_start_matches(['\r', '\n']);
        if trimmed.is_empty() {
            continue;
        }
        let mut fields = trimmed.splitn(6, '\x1f');
        let Some(hash) = fields.next().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let Some(short_hash) = fields.next().map(str::trim).filter(|s| !s.is_empty()) else {
            continue;
        };
        let author = fields.next().unwrap_or_default().trim().to_owned();
        let timestamp = fields
            .next()
            .and_then(|s| s.trim().parse::<i64>().ok())
            .unwrap_or(0);
        let subject = fields.next().unwrap_or_default().trim().to_owned();
        let body = fields.next().unwrap_or_default().trim().to_owned();
        commits.push(GitCommitHistoryEntry {
            hash: hash.to_owned(),
            short_hash: short_hash.to_owned(),
            author,
            timestamp,
            subject,
            body,
        });
    }
    Ok(commits)
}

pub(super) async fn list_commit_files(
    repo_root: &Path,
    hash: &str,
) -> ApiResult<(Vec<GitCommitFileEntry>, bool)> {
    let output = git_output(
        repo_root,
        &[
            "diff-tree",
            "--no-commit-id",
            "--name-status",
            "-r",
            "-M",
            "-m",
            "--first-parent",
            "--root",
            "-z",
            hash,
        ],
    )
    .await
    .map_err(|error| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Không đọc được danh sách tệp của commit: {error}"),
        )
    })?;
    if !output.status.success() {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "Không tìm thấy commit này trong kho Git.",
        ));
    }
    Ok(parse_name_status_z(&output.stdout))
}

fn parse_name_status_z(stdout: &[u8]) -> (Vec<GitCommitFileEntry>, bool) {
    let mut files = Vec::new();
    let mut truncated = false;
    let mut parts = stdout.split(|b| *b == 0);

    while let Some(code_raw) = parts.next() {
        if code_raw.is_empty() {
            continue;
        }
        let code = String::from_utf8_lossy(code_raw);
        let first = code.chars().next().unwrap_or('M');
        let (path, old_path, status) = if matches!(first, 'R' | 'C') {
            let Some(old_raw) = parts.next() else {
                break;
            };
            let Some(new_raw) = parts.next() else {
                break;
            };
            let old = String::from_utf8_lossy(old_raw).into_owned();
            let new = String::from_utf8_lossy(new_raw).into_owned();
            (new, (!old.is_empty()).then_some(old), "renamed")
        } else {
            let Some(path_raw) = parts.next() else {
                break;
            };
            let status = match first {
                'A' => "added",
                'D' => "deleted",
                _ => "modified",
            };
            (String::from_utf8_lossy(path_raw).into_owned(), None, status)
        };
        if path.is_empty() {
            continue;
        }
        if files.len() >= MAX_STATUS_FILES {
            truncated = true;
            break;
        }
        files.push(GitCommitFileEntry {
            path,
            old_path,
            status,
        });
    }
    (files, truncated)
}

pub(super) async fn commit_file_diff_in_repo(
    repo_root: &Path,
    hash: &str,
    file: &str,
    old_file: Option<&str>,
) -> ApiResult<(String, bool, bool)> {
    let mut args = vec![
        "show",
        "--no-color",
        "--no-ext-diff",
        "--format=",
        "-M",
        "-m",
        "--first-parent",
        hash,
        "--",
    ];
    if let Some(old) = old_file {
        if old != file {
            args.push(old);
        }
    }
    args.push(file);

    let output = git_output(repo_root, &args).await.map_err(|error| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Không đọc được diff của commit: {error}"),
        )
    })?;
    if !output.status.success() {
        return Err(ApiError::new(
            StatusCode::NOT_FOUND,
            "Không đọc được diff của tệp trong commit này.",
        ));
    }
    let raw = String::from_utf8_lossy(&output.stdout);
    let binary = raw
        .lines()
        .any(|line| line.starts_with("Binary files ") || line == "GIT binary patch");
    if binary {
        return Ok((String::new(), true, false));
    }
    let (diff, truncated) = truncate_utf8(&raw, MAX_DIFF_BYTES);
    Ok((diff, false, truncated))
}

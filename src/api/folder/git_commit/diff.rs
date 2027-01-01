use super::super::git_branch::is_conflict_status;
use super::{GitStatusFile, MAX_DIFF_BYTES, MAX_STATUS_FILES};
use crate::api::{ApiError, ApiResult};
use crate::core::process::git_output;
use axum::http::StatusCode;
use std::path::Path;

pub(super) async fn list_status_files(repo_root: &Path) -> (Vec<GitStatusFile>, bool) {
    let Ok(output) = git_output(repo_root, &["status", "--porcelain=v1", "-z", "-uall"]).await
    else {
        return (Vec::new(), false);
    };
    if !output.status.success() {
        return (Vec::new(), false);
    }
    parse_porcelain_z(&output.stdout)
}

fn parse_porcelain_z(stdout: &[u8]) -> (Vec<GitStatusFile>, bool) {
    let mut files = Vec::new();
    let mut truncated = false;
    let mut parts = stdout.split(|b| *b == 0);

    while let Some(entry) = parts.next() {
        if entry.len() < 4 || entry[2] != b' ' {
            continue;
        }
        let x = entry[0] as char;
        let y = entry[1] as char;
        let path = String::from_utf8_lossy(&entry[3..]).into_owned();
        let is_rename_or_copy = matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C');
        let old_path = if is_rename_or_copy {
            parts
                .next()
                .map(|raw| String::from_utf8_lossy(raw).into_owned())
                .filter(|value| !value.is_empty())
        } else {
            None
        };
        if path.is_empty() {
            continue;
        }
        if files.len() >= MAX_STATUS_FILES {
            truncated = true;
            break;
        }
        let status = classify_status(x, y);
        let staged = x != ' ' && x != '?';
        let unstaged = y != ' ' && y != '?';
        files.push(GitStatusFile {
            path,
            old_path,
            status,
            staged,
            unstaged,
        });
    }

    (files, truncated)
}

fn classify_status(x: char, y: char) -> &'static str {
    if x == '?' && y == '?' {
        return "untracked";
    }
    if is_conflict_status(x, y) {
        return "conflict";
    }
    if x == 'R' || y == 'R' || x == 'C' || y == 'C' {
        return "renamed";
    }
    if x == 'A' {
        return "added";
    }
    if x == 'D' || y == 'D' {
        return "deleted";
    }
    "modified"
}

pub(super) async fn has_head(repo_root: &Path) -> bool {
    git_output(repo_root, &["rev-parse", "--verify", "--quiet", "HEAD"])
        .await
        .is_ok_and(|output| output.status.success())
}

pub(super) async fn file_diff_in_repo(
    repo_root: &Path,
    file: &str,
) -> ApiResult<(String, bool, bool)> {
    let is_untracked = git_output(
        repo_root,
        &["ls-files", "--others", "--exclude-standard", "--", file],
    )
    .await
    .is_ok_and(|output| output.status.success() && !output.stdout.is_empty());

    if is_untracked {
        return build_untracked_diff(repo_root, file);
    }

    let output = if has_head(repo_root).await {
        git_output(
            repo_root,
            &["diff", "--no-color", "--no-ext-diff", "HEAD", "--", file],
        )
        .await
    } else {
        let cached = git_output(
            repo_root,
            &["diff", "--no-color", "--no-ext-diff", "--cached", "--", file],
        )
        .await;
        match cached {
            Ok(out) if out.status.success() && !out.stdout.is_empty() => Ok(out),
            _ => {
                git_output(
                    repo_root,
                    &["diff", "--no-color", "--no-ext-diff", "--", file],
                )
                .await
            }
        }
    }
    .map_err(|error| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Không đọc được diff: {error}"),
        )
    })?;

    if !output.status.success() {
        return Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Không đọc được diff của tệp.",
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

fn build_untracked_diff(repo_root: &Path, file: &str) -> ApiResult<(String, bool, bool)> {
    let full = repo_root.join(file);
    let bytes = std::fs::read(&full).map_err(|error| {
        ApiError::new(
            StatusCode::NOT_FOUND,
            format!("Không đọc được tệp mới: {error}"),
        )
    })?;
    let sample_len = bytes.len().min(8192);
    if bytes[..sample_len].contains(&0) {
        return Ok((String::new(), true, false));
    }
    let truncated = bytes.len() > MAX_DIFF_BYTES;
    let slice = if truncated {
        &bytes[..MAX_DIFF_BYTES]
    } else {
        &bytes[..]
    };
    let text = String::from_utf8_lossy(slice);
    let lines: Vec<&str> = text.lines().collect();
    let count = lines.len();
    let mut out = format!(
        "diff --git a/{file} b/{file}\nnew file mode 100644\n--- /dev/null\n+++ b/{file}\n"
    );
    if count > 0 {
        out.push_str(&format!("@@ -0,0 +1,{count} @@\n"));
        for line in lines {
            out.push('+');
            out.push_str(line);
            out.push('\n');
        }
    }
    Ok((out, false, truncated))
}

pub(super) fn truncate_utf8(text: &str, limit: usize) -> (String, bool) {
    if text.len() <= limit {
        return (text.to_owned(), false);
    }
    let mut end = limit;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    (text[..end].to_owned(), true)
}

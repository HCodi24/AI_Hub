use super::super::git_branch::{
    format_network_error, format_pull_error, git_branch_info_in_dir, git_network_output,
    record_fetch_done,
};
use super::diff::{has_head, list_status_files};
use crate::api::{ApiError, ApiResult};
use crate::core::process::{configure_hidden, git_output, run_with_timeout};
use axum::http::StatusCode;
use std::{
    collections::{HashMap, HashSet},
    path::Path,
    process::{Output, Stdio},
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command};

const COMMIT_TIMEOUT: Duration = Duration::from_secs(30);
const PUSH_TIMEOUT: Duration = Duration::from_secs(30);

pub(super) async fn expand_rename_pathspecs(repo_root: &Path, selected: &[String]) -> Vec<String> {
    let (status_files, _) = list_status_files(repo_root).await;
    let rename_map: HashMap<String, String> = status_files
        .into_iter()
        .filter_map(|entry| entry.old_path.map(|old| (entry.path, old)))
        .collect();

    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for path in selected {
        if seen.insert(path.clone()) {
            out.push(path.clone());
        }
        if let Some(old) = rename_map.get(path) {
            if seen.insert(old.clone()) {
                out.push(old.clone());
            }
        }
    }
    out
}

async fn git_run_with_stdin(
    repo: &Path,
    args: &[&str],
    input: Option<&[u8]>,
    limit: Duration,
) -> std::io::Result<Output> {
    let mut command = Command::new("git");
    command
        .args(args)
        .current_dir(repo)
        .stdin(if input.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("SSH_ASKPASS_REQUIRE", "never");
    configure_hidden(&mut command);

    if let Some(bytes) = input {
        command.kill_on_drop(true);
        let mut child = command.spawn()?;
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(bytes).await;
            let _ = stdin.shutdown().await;
        }
        match tokio::time::timeout(limit, child.wait_with_output()).await {
            Ok(result) => result,
            Err(_) => Err(std::io::Error::new(
                std::io::ErrorKind::TimedOut,
                "timed out",
            )),
        }
    } else {
        run_with_timeout(&mut command, limit).await
    }
}

pub(super) async fn stage_and_commit(
    repo_root: &Path,
    message: &str,
    pathspecs: &[String],
) -> ApiResult<()> {
    let mut add_args: Vec<&str> = Vec::with_capacity(pathspecs.len() + 3);
    add_args.push("add");
    add_args.push("-A");
    add_args.push("--");
    for path in pathspecs {
        add_args.push(path.as_str());
    }
    let add_out = git_run_with_stdin(repo_root, &add_args, None, COMMIT_TIMEOUT)
        .await
        .map_err(|error| {
            ApiError::new(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Không thể stage tệp: {error}"),
            )
        })?;
    if !add_out.status.success() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format_commit_error(&add_out.stderr, &add_out.stdout),
        ));
    }

    let mut commit_args: Vec<&str> = Vec::with_capacity(pathspecs.len() + 6);
    commit_args.push("commit");
    if has_head(repo_root).await {
        commit_args.push("--only");
    }
    commit_args.push("--quiet");
    commit_args.push("-F");
    commit_args.push("-");
    commit_args.push("--");
    for path in pathspecs {
        commit_args.push(path.as_str());
    }

    let commit_out =
        git_run_with_stdin(repo_root, &commit_args, Some(message.as_bytes()), COMMIT_TIMEOUT)
            .await
            .map_err(|error| {
                ApiError::new(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Không thể tạo commit: {error}"),
                )
            })?;
    if !commit_out.status.success() {
        return Err(ApiError::new(
            StatusCode::CONFLICT,
            format_commit_error(&commit_out.stderr, &commit_out.stdout),
        ));
    }
    Ok(())
}

pub(super) async fn default_push_remote(repo_root: &Path) -> Option<String> {
    let output = git_output(repo_root, &["remote"]).await.ok()?;
    if !output.status.success() {
        return None;
    }
    let remotes: Vec<String> = String::from_utf8_lossy(&output.stdout)
        .lines()
        .map(str::trim)
        .filter(|line| !line.is_empty() && !line.starts_with('-'))
        .map(str::to_owned)
        .collect();
    if remotes.iter().any(|name| name == "origin") {
        Some("origin".to_owned())
    } else if remotes.len() == 1 {
        remotes.into_iter().next()
    } else {
        None
    }
}

pub(super) async fn push_in_repo(repo_root: &Path) -> Result<(), (StatusCode, String)> {
    let info = git_branch_info_in_dir(repo_root).await;
    let Some(branch) = info.branch.as_deref() else {
        return Err((
            StatusCode::BAD_REQUEST,
            "Không thể push khi đang ở trạng thái HEAD tách nhánh.".to_owned(),
        ));
    };

    let output = if info.upstream.is_some() {
        git_network_output(repo_root, &["push", "--quiet"], PUSH_TIMEOUT).await
    } else {
        let Some(remote) = default_push_remote(repo_root).await else {
            return Err((
                StatusCode::BAD_REQUEST,
                "Kho Git chưa cấu hình remote để push.".to_owned(),
            ));
        };
        git_network_output(
            repo_root,
            &["push", "--quiet", "--set-upstream", &remote, branch],
            PUSH_TIMEOUT,
        )
        .await
    }
    .map_err(|error| {
        (
            StatusCode::BAD_GATEWAY,
            format_network_error("Không thể push", &error.to_string()),
        )
    })?;

    if !output.status.success() {
        return Err((StatusCode::CONFLICT, format_push_error(&output.stderr)));
    }
    record_fetch_done(repo_root, true);
    Ok(())
}

fn format_commit_error(stderr: &[u8], stdout: &[u8]) -> String {
    let raw = if !stderr.is_empty() {
        String::from_utf8_lossy(stderr).into_owned()
    } else {
        String::from_utf8_lossy(stdout).into_owned()
    };
    let lower = raw.to_ascii_lowercase();
    if lower.contains("author identity unknown")
        || lower.contains("please tell me who you are")
        || lower.contains("unable to auto-detect email")
    {
        return "Chưa cấu hình user.name hoặc user.email trong Git. Hãy thiết lập rồi thử lại."
            .to_owned();
    }
    if lower.contains("nothing to commit") || lower.contains("no changes added to commit") {
        return "Không có thay đổi nào để commit trong các tệp đã chọn.".to_owned();
    }
    if lower.contains("unmerged") || lower.contains("unresolved conflict") {
        return "Không thể commit vì vẫn còn xung đột (conflict) chưa xử lý.".to_owned();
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
        Some(line) if !line.is_empty() => format!("Không thể commit: {line}"),
        _ => "Không thể tạo commit.".to_owned(),
    }
}

fn format_push_error(stderr: &[u8]) -> String {
    let raw = String::from_utf8_lossy(stderr);
    let lower = raw.to_ascii_lowercase();
    if lower.contains("non-fast-forward")
        || lower.contains("fetch first")
        || lower.contains("[rejected]")
    {
        return "Remote đang có commit mới hơn. Hãy Pull trước rồi Push lại.".to_owned();
    }
    format_pull_error(stderr, "Không thể push")
}

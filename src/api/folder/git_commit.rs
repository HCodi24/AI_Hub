use super::git_branch::{
    branch_json, format_network_error, format_pull_error, git_branch_info_in_dir,
    git_network_output, is_inside_work_tree, record_fetch_done, valid_workdir, PathRequest,
};
use super::git_ci::trigger_ci_refresh;
use crate::api::{ApiError, ApiResult};
use crate::core::process::{configure_hidden, git_output, run_with_timeout};
use axum::{http::StatusCode, Json};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, HashSet},
    path::{Component, Path, PathBuf},
    process::{Output, Stdio},
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command};

const MAX_STATUS_FILES: usize = 500;
const MAX_HISTORY_COMMITS: usize = 100;
const DEFAULT_HISTORY_COMMITS: usize = 50;
const MAX_DIFF_BYTES: usize = 256 * 1024;
const COMMIT_TIMEOUT: Duration = Duration::from_secs(30);
const PUSH_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(super) struct GitStatusFile {
    path: String,
    old_path: Option<String>,
    status: &'static str,
    staged: bool,
    unstaged: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct GitCommitHistoryEntry {
    hash: String,
    short_hash: String,
    author: String,
    timestamp: i64,
    subject: String,
    body: String,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct GitCommitFileEntry {
    path: String,
    old_path: Option<String>,
    status: &'static str,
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
        list_status_files(&repo_root),
    );
    let push_remote = match (&info.branch, &info.remote) {
        (Some(_), Some(remote)) => Some(remote.clone()),
        (Some(_), None) => default_push_remote(&repo_root).await,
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
    let commit = q.get("commit").map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let old_file = q.get("oldFile").map(|s| s.trim().to_owned()).filter(|s| !s.is_empty());
    let repo_root = resolve_repo_root(&path).await?;
    validate_rel_path(&file)?;
    if let Some(old) = old_file.as_deref() {
        validate_rel_path(old)?;
    }
    let (diff, binary, truncated) = match commit.as_deref() {
        Some(hash) => {
            validate_commit_hash(hash)?;
            commit_file_diff_in_repo(&repo_root, hash, &file, old_file.as_deref()).await?
        }
        None => file_diff_in_repo(&repo_root, &file).await?,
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
    let commits = list_commit_history(&repo_root, limit).await?;
    Ok(Json(json!({ "commits": commits })))
}

/// Lists files changed by a specific historical commit in the repo containing `path`.
pub(crate) async fn git_commit_files(
    axum::extract::Query(q): axum::extract::Query<HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let path = q.get("path").cloned().unwrap_or_default();
    let hash = q.get("hash").map(|s| s.trim().to_owned()).unwrap_or_default();
    let repo_root = resolve_repo_root(&path).await?;
    validate_commit_hash(&hash)?;
    let (files, truncated) = list_commit_files(&repo_root, &hash).await?;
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

    let pathspecs = expand_rename_pathspecs(&repo_root, &body.files).await;
    stage_and_commit(&repo_root, message, &pathspecs).await?;

    let commit_hash = git_output(&repo_root, &["rev-parse", "--short", "HEAD"])
        .await
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
        .filter(|hash| !hash.is_empty());

    let (pushed, push_error) = if body.push {
        match push_in_repo(&repo_root).await {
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
    push_in_repo(&repo_root)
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

async fn list_commit_history(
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

async fn list_commit_files(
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

async fn commit_file_diff_in_repo(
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

async fn list_status_files(repo_root: &Path) -> (Vec<GitStatusFile>, bool) {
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
    if x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D') {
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

async fn has_head(repo_root: &Path) -> bool {
    git_output(repo_root, &["rev-parse", "--verify", "--quiet", "HEAD"])
        .await
        .is_ok_and(|output| output.status.success())
}

async fn file_diff_in_repo(repo_root: &Path, file: &str) -> ApiResult<(String, bool, bool)> {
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

fn truncate_utf8(text: &str, limit: usize) -> (String, bool) {
    if text.len() <= limit {
        return (text.to_owned(), false);
    }
    let mut end = limit;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    (text[..end].to_owned(), true)
}

async fn expand_rename_pathspecs(repo_root: &Path, selected: &[String]) -> Vec<String> {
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

async fn stage_and_commit(repo_root: &Path, message: &str, pathspecs: &[String]) -> ApiResult<()> {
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

async fn default_push_remote(repo_root: &Path) -> Option<String> {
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

async fn push_in_repo(repo_root: &Path) -> Result<(), (StatusCode, String)> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use std::process::Command as StdCommand;

    struct TempRoot(PathBuf);

    impl TempRoot {
        fn new() -> Self {
            let path = std::env::temp_dir()
                .join(format!("mutis-git-commit-{}", uuid::Uuid::new_v4()));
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
        let output = StdCommand::new("git")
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

    fn init_repo(dir: &Path) {
        fs::create_dir_all(dir).unwrap();
        git(dir, &["init", "-b", "main"]);
        git(dir, &["config", "user.email", "test@example.com"]);
        git(dir, &["config", "user.name", "Test"]);
    }

    #[tokio::test]
    async fn status_and_diff_report_modified_and_untracked_files() {
        let root = TempRoot::new();
        let repo = root.0.join("repo");
        init_repo(&repo);
        fs::write(repo.join("tracked.txt"), "line1\n").unwrap();
        git(&repo, &["add", "tracked.txt"]);
        git(&repo, &["commit", "-m", "init"]);

        fs::write(repo.join("tracked.txt"), "line1\nline2\n").unwrap();
        fs::write(repo.join("new.txt"), "hello\nworld\n").unwrap();
        fs::write(repo.join("bin.dat"), [0u8, 1, 2, 3]).unwrap();

        let (files, truncated) = list_status_files(&repo).await;
        assert!(!truncated);
        assert_eq!(files.len(), 3);
        assert!(files.iter().any(|f| f.path == "tracked.txt" && f.status == "modified"));
        assert!(files.iter().any(|f| f.path == "new.txt" && f.status == "untracked"));

        let (tracked_diff, binary, _) = file_diff_in_repo(&repo, "tracked.txt").await.unwrap();
        assert!(!binary);
        assert!(tracked_diff.contains("+line2"));

        let (untracked_diff, binary, _) = file_diff_in_repo(&repo, "new.txt").await.unwrap();
        assert!(!binary);
        assert!(untracked_diff.contains("+++ b/new.txt"));
        assert!(untracked_diff.contains("+hello"));

        let (_, is_binary, _) = file_diff_in_repo(&repo, "bin.dat").await.unwrap();
        assert!(is_binary);
    }

    #[tokio::test]
    async fn selective_commit_only_commits_checked_files_and_preserves_others() {
        let root = TempRoot::new();
        let repo = root.0.join("repo");
        init_repo(&repo);
        fs::write(repo.join("a.txt"), "a0\n").unwrap();
        fs::write(repo.join("b.txt"), "b0\n").unwrap();
        fs::write(repo.join("c.txt"), "c0\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-m", "init"]);

        // Modify a, b, c; pre-stage c; create untracked d; commit only a + d.
        fs::write(repo.join("a.txt"), "a1\n").unwrap();
        fs::write(repo.join("b.txt"), "b1\n").unwrap();
        fs::write(repo.join("c.txt"), "c1\n").unwrap();
        git(&repo, &["add", "c.txt"]);
        fs::write(repo.join("d.txt"), "d1\n").unwrap();

        let pathspecs = expand_rename_pathspecs(&repo, &["a.txt".to_owned(), "d.txt".to_owned()]).await;
        stage_and_commit(&repo, "Commit tiếng Việt\n\nChi tiết", &pathspecs)
            .await
            .unwrap();

        let committed = git(&repo, &["show", "--name-only", "--format=%s", "HEAD"]);
        assert!(committed.contains("Commit tiếng Việt"));
        assert!(committed.contains("a.txt"));
        assert!(committed.contains("d.txt"));
        assert!(!committed.contains("b.txt"));
        assert!(!committed.contains("c.txt"));

        // b.txt stays unstaged modified, c.txt stays staged!
        let (remaining, _) = list_status_files(&repo).await;
        assert_eq!(remaining.len(), 2);
        assert!(remaining.iter().any(|f| f.path == "b.txt" && !f.staged && f.unstaged));
        assert!(remaining.iter().any(|f| f.path == "c.txt" && f.staged));
    }

    #[tokio::test]
    async fn commit_works_on_unborn_repo_before_first_commit() {
        let root = TempRoot::new();
        let repo = root.0.join("unborn");
        init_repo(&repo);
        fs::write(repo.join("first.txt"), "hello\n").unwrap();
        fs::write(repo.join("skip.txt"), "later\n").unwrap();

        stage_and_commit(&repo, "Initial commit", &["first.txt".to_owned()])
            .await
            .unwrap();

        let committed = git(&repo, &["show", "--name-only", "--format=%s", "HEAD"]);
        assert!(committed.contains("Initial commit"));
        assert!(committed.contains("first.txt"));
        assert!(!committed.contains("skip.txt"));
    }

    #[tokio::test]
    async fn commit_and_push_updates_bare_remote_and_sets_upstream() {
        let root = TempRoot::new();
        let remote = root.0.join("remote.git");
        fs::create_dir_all(&remote).unwrap();
        git(&remote, &["init", "--bare"]);

        let repo = root.0.join("local");
        init_repo(&repo);
        git(&repo, &["remote", "add", "origin", remote.to_str().unwrap()]);
        fs::write(repo.join("README.md"), "v1\n").unwrap();

        let Json(resp) = git_commit(Json(CommitGitRequest {
            path: repo.to_string_lossy().into_owned(),
            message: "Add README".to_owned(),
            files: vec!["README.md".to_owned()],
            push: true,
        }))
        .await
        .unwrap();

        assert_eq!(resp["committed"], json!(true));
        assert_eq!(resp["pushed"], json!(true));
        assert_eq!(resp["pushError"], json!(null));
        assert_eq!(resp["branchInfo"]["ahead"], json!(0));
        assert_eq!(resp["branchInfo"]["dirtyCount"], json!(0));
        assert_eq!(resp["branchInfo"]["upstream"], json!("origin/main"));

        // Verify remote actually received the commit.
        let remote_log = git(&remote, &["log", "--format=%s", "refs/heads/main"]);
        assert_eq!(remote_log, "Add README");
    }

    #[tokio::test]
    async fn push_rejects_non_fast_forward_without_force() {
        let root = TempRoot::new();
        let remote = root.0.join("remote.git");
        fs::create_dir_all(&remote).unwrap();
        git(&remote, &["init", "--bare", "-b", "main"]);

        let repo1 = root.0.join("repo1");
        init_repo(&repo1);
        git(&repo1, &["remote", "add", "origin", remote.to_str().unwrap()]);
        fs::write(repo1.join("f.txt"), "base\n").unwrap();
        git(&repo1, &["add", "."]);
        git(&repo1, &["commit", "-m", "base"]);
        git(&repo1, &["push", "-u", "origin", "main"]);

        // Clone repo2 and push a newer commit onto main.
        let repo2 = root.0.join("repo2");
        git(&root.0, &["clone", "-b", "main", remote.to_str().unwrap(), repo2.to_str().unwrap()]);
        git(&repo2, &["config", "user.email", "test@example.com"]);
        git(&repo2, &["config", "user.name", "Test"]);
        fs::write(repo2.join("f.txt"), "remote-change\n").unwrap();
        git(&repo2, &["add", "."]);
        git(&repo2, &["commit", "-m", "remote commit"]);
        git(&repo2, &["push", "origin", "main"]);

        // Local commit in repo1, then Commit & Push: commit succeeds, push fails clearly.
        fs::write(repo1.join("local.txt"), "local\n").unwrap();
        let Json(resp) = git_commit(Json(CommitGitRequest {
            path: repo1.to_string_lossy().into_owned(),
            message: "local commit".to_owned(),
            files: vec!["local.txt".to_owned()],
            push: true,
        }))
        .await
        .unwrap();

        assert_eq!(resp["committed"], json!(true));
        assert_eq!(resp["pushed"], json!(false));
        let err = resp["pushError"].as_str().unwrap_or("");
        assert!(err.contains("Pull"), "unexpected pushError: {err}");
    }

    #[tokio::test]
    async fn history_and_commit_files_handle_unborn_root_and_rename() {
        let root = TempRoot::new();
        let repo = root.0.join("hist");
        init_repo(&repo);

        // Unborn repo returns empty history without error.
        let empty = list_commit_history(&repo, 20).await.unwrap();
        assert!(empty.is_empty());

        fs::write(repo.join("alpha.txt"), "one\ntwo\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-m", "First commit\n\nDetailed body"]);
        let first_hash = git(&repo, &["rev-parse", "HEAD"]);

        git(&repo, &["mv", "alpha.txt", "beta.txt"]);
        fs::write(repo.join("beta.txt"), "one\ntwo\nthree\n").unwrap();
        git(&repo, &["add", "."]);
        git(&repo, &["commit", "-m", "Rename and update"]);
        let second_hash = git(&repo, &["rev-parse", "HEAD"]);

        let commits = list_commit_history(&repo, 20).await.unwrap();
        assert_eq!(commits.len(), 2);
        assert_eq!(commits[0].hash, second_hash);
        assert_eq!(commits[0].subject, "Rename and update");
        assert_eq!(commits[1].hash, first_hash);
        assert_eq!(commits[1].subject, "First commit");
        assert_eq!(commits[1].body, "Detailed body");

        let (root_files, _) = list_commit_files(&repo, &first_hash).await.unwrap();
        assert_eq!(root_files.len(), 1);
        assert_eq!(root_files[0].path, "alpha.txt");
        assert_eq!(root_files[0].status, "added");

        let (rename_files, _) = list_commit_files(&repo, &second_hash).await.unwrap();
        assert_eq!(rename_files.len(), 1);
        assert_eq!(rename_files[0].path, "beta.txt");
        assert_eq!(rename_files[0].old_path.as_deref(), Some("alpha.txt"));
        assert_eq!(rename_files[0].status, "renamed");

        let (diff, binary, _) = commit_file_diff_in_repo(
            &repo,
            &second_hash,
            "beta.txt",
            Some("alpha.txt"),
        )
        .await
        .unwrap();
        assert!(!binary);
        assert!(diff.contains("+three"), "unexpected commit diff: {diff}");
    }
}

//! Renders a UI screen without the project's own dev server: the AI writes a small entry (a component plus sample
//! data), esbuild bundles it with the project's sources, and the result is served as a static page for the preview panel.
use super::{verify::folder::project_folder, ApiError, ApiResult};
use crate::app::AppState;
use axum::{
    extract::{Path as UrlPath, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    path::{Path, PathBuf},
    process::Stdio,
    time::{Duration, Instant, SystemTime},
};
use tokio::{process::Command, sync::Mutex};

mod author;
mod listener;
pub(crate) use author::author;

const BUILD_SCRIPT: &str = include_str!("build.js");
const AUTO_ENTRY_SCRIPT: &str = include_str!("auto-entry.js");
const MAX_ENTRY_BYTES: usize = 200_000;
const BUILD_TIMEOUT: Duration = Duration::from_secs(60);
const INSTALL_TIMEOUT: Duration = Duration::from_secs(180);
const KEPT_BUILDS: usize = 20;
/// The only files a build produces; anything else is refused.
const SERVED: &[(&str, &str)] = &[
    ("index.html", "text/html; charset=utf-8"),
    ("entry.js", "text/javascript; charset=utf-8"),
    ("entry.css", "text/css; charset=utf-8"),
];

#[derive(Deserialize)]
pub(crate) struct BuildRequest {
    folder: String,
    entry: String,
    /// The project inside `folder`, for a chat opened on a parent such as a monorepo root.
    #[serde(default)]
    root: Option<String>,
}

fn failure(status: StatusCode, message: impl Into<String>) -> ApiError {
    ApiError::new(status, message)
}

const SKIPPED: &[&str] = &["node_modules", "target", "dist", "build", "out"];

fn is_project(dir: &Path) -> bool {
    dir.join("package.json").is_file() && dir.join("node_modules").is_dir()
}

/// Installed Node projects in `folder` or up to two levels below it; a project's own subfolders are not searched.
fn find_projects(folder: &Path) -> Vec<PathBuf> {
    let mut found = Vec::new();
    let mut pending = vec![(folder.to_path_buf(), 0)];
    while let Some((dir, depth)) = pending.pop() {
        if is_project(&dir) {
            found.push(dir);
            continue;
        }
        let Ok(entries) = std::fs::read_dir(&dir) else { continue };
        if depth == 2 {
            continue;
        }
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if !name.starts_with('.') && !SKIPPED.contains(&name.as_ref()) && entry.path().is_dir() {
                pending.push((entry.path(), depth + 1));
            }
        }
    }
    found.sort();
    found
}

/// The installed Node project inside `folder` that contains `file`.
fn project_for_file(folder: &Path, file: &Path) -> Option<PathBuf> {
    file.ancestors().skip(1).find(|dir| dir.starts_with(folder) && is_project(dir)).map(Path::to_path_buf)
}

/// Relative project folder inside `folder` for `file`, or `None` when the project is `folder` itself.
pub(super) fn project_rel_for_file(folder: &Path, file: &Path) -> Option<String> {
    let project = project_for_file(folder, file)?;
    let rel = project.strip_prefix(folder).ok()?;
    let text = rel.to_string_lossy().replace('\\', "/");
    (!text.is_empty()).then_some(text)
}

fn resolve_build_root(chat_folder: &Path, root: Option<&str>, source: &Source<'_>) -> ApiResult<PathBuf> {
    if root.map(str::trim).is_some_and(|r| !r.is_empty()) {
        return project_root(chat_folder, root);
    }
    if let Source::File(file) = source {
        if let Some(project) = project_for_file(chat_folder, file) {
            return Ok(project);
        }
    }
    project_root(chat_folder, None)
}

/// The folder whose tsconfig and node_modules the bundle uses: the named `root`, else the only project found.
fn project_root(folder: &Path, root: Option<&str>) -> ApiResult<PathBuf> {
    if let Some(root) = root.map(str::trim).filter(|root| !root.is_empty()) {
        let path = project_folder(&folder.join(root).to_string_lossy())?;
        if !path.starts_with(folder) {
            return Err(failure(StatusCode::BAD_REQUEST, "Thư mục dự án phải nằm trong thư mục chat"));
        }
        return Ok(path);
    }
    let mut found = find_projects(folder);
    match found.len() {
        0 => Ok(folder.to_path_buf()),
        1 => Ok(found.remove(0)),
        _ => {
            let names: Vec<String> = found.iter().map(|path| path.strip_prefix(folder).unwrap_or(path).to_string_lossy().replace('\\', "/")).collect();
            Err(failure(StatusCode::BAD_REQUEST, format!("Thư mục chat có nhiều dự án ({}). Ghi tên thư mục dự án sau ```mutis-preview.", names.join(", "))))
        }
    }
}

fn npm() -> Command {
    let mut command = Command::new(if cfg!(windows) { "npm.cmd" } else { "npm" });
    crate::core::process::configure_hidden(&mut command);
    command
}

fn strip_ansi(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\x1b' && chars.peek() == Some(&'[') {
            chars.next();
            for next in chars.by_ref() {
                if ('@'..='~').contains(&next) {
                    break;
                }
            }
            continue;
        }
        out.push(ch);
    }
    out
}

/// The last part of a tool's output: build errors put the useful lines at the end.
fn tail(bytes: &[u8]) -> String {
    let text = strip_ansi(&String::from_utf8_lossy(bytes));
    let text = text.trim();
    let start = text.char_indices().rev().nth(2000).map_or(0, |(index, _)| index);
    text[start..].to_owned()
}

/// Installs esbuild into the app's own data folder once; the project is never touched.
async fn ensure_runtime(runtime: &Path) -> ApiResult<()> {
    static INSTALL: Mutex<()> = Mutex::const_new(());
    let _guard = INSTALL.lock().await;
    let internal = |message: String| failure(StatusCode::INTERNAL_SERVER_ERROR, message);
    tokio::fs::create_dir_all(runtime).await.map_err(|error| internal(format!("Không tạo được thư mục xem giao diện: {error}")))?;
    tokio::fs::write(runtime.join("build.js"), BUILD_SCRIPT).await.map_err(|error| internal(format!("Không ghi được bộ đóng gói: {error}")))?;
    tokio::fs::write(runtime.join("auto-entry.js"), AUTO_ENTRY_SCRIPT).await.map_err(|error| internal(format!("Không ghi được bộ đóng gói: {error}")))?;
    if runtime.join("node_modules").join("esbuild").is_dir() {
        return Ok(());
    }
    tokio::fs::write(runtime.join("package.json"), r#"{"private":true}"#).await.map_err(|error| internal(format!("Không ghi được package.json: {error}")))?;
    let mut command = npm();
    command.args(["install", "esbuild", "--no-audit", "--no-fund", "--silent"]).current_dir(runtime).stdin(Stdio::null());
    let output = crate::core::process::run_with_timeout(&mut command, INSTALL_TIMEOUT)
        .await
        .map_err(|error| internal(format!("Không cài được esbuild (cần Node và mạng lần đầu): {error}")))?;
    if !output.status.success() {
        return Err(internal(format!("Cài esbuild thất bại: {}", tail(&output.stderr))));
    }
    Ok(())
}

/// Removes all but the newest builds so the folder cannot grow without bound.
fn prune(builds: &Path) {
    let Ok(entries) = std::fs::read_dir(builds) else { return };
    let mut dirs: Vec<(SystemTime, PathBuf)> = entries
        .flatten()
        .filter_map(|entry| Some((entry.metadata().ok()?.modified().ok()?, entry.path())))
        .collect();
    dirs.sort_by(|a, b| b.0.cmp(&a.0));
    for (_, path) in dirs.into_iter().skip(KEPT_BUILDS) {
        let _ = std::fs::remove_dir_all(path);
    }
}

pub(crate) async fn build(State(state): State<AppState>, Json(request): Json<BuildRequest>) -> ApiResult<Json<Value>> {
    run_build(&state, &request.folder, request.root.as_deref(), Source::Entry(&request.entry)).await
}

#[derive(Deserialize)]
pub(crate) struct SaveRequest {
    folder: String,
    file: String,
    entry: String,
    #[serde(default)]
    root: Option<String>,
}

#[derive(Deserialize)]
pub(crate) struct FileRequest {
    folder: String,
    file: String,
}

/// The entry the AI wrote for one source file, kept so the next "view" of that file needs no AI turn.
#[derive(Serialize, Deserialize)]
struct Saved {
    entry: String,
    root: Option<String>,
}

fn fnv1a(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |hash, byte| (hash ^ u64::from(byte)).wrapping_mul(0x0100_0000_01b3))
}

/// A source file the app may read: it must really be inside the chat folder. The path can come from the previewed
/// page itself, so anything else is refused.
fn source_file(folder: &Path, file: &str) -> ApiResult<PathBuf> {
    let path = folder
        .join(file.trim())
        .canonicalize()
        .map(crate::core::text::strip_verbatim)
        .map_err(|_| failure(StatusCode::NOT_FOUND, "Không tìm thấy file nguồn"))?;
    if !path.starts_with(folder) {
        return Err(failure(StatusCode::FORBIDDEN, "File nằm ngoài thư mục chat"));
    }
    if !path.is_file() {
        return Err(failure(StatusCode::NOT_FOUND, "Không tìm thấy file nguồn"));
    }
    Ok(path)
}

/// The AI may write `preview-for` relative to the chat folder or to the project in `root`; the file viewer asks with
/// the full path, so an entry is saved under that one.
fn full_path(folder: &Path, root: Option<&str>, file: &str) -> String {
    let file = file.trim();
    let file = file.strip_prefix("./").unwrap_or(file);
    if file.is_empty() || Path::new(file).is_absolute() {
        return file.to_owned();
    }
    let in_folder = folder.join(file);
    let in_root = root.map(|root| folder.join(root.trim()).join(file)).filter(|path| !in_folder.is_file() && path.is_file());
    in_root.unwrap_or(in_folder).to_string_lossy().into_owned()
}

/// Windows paths differ in case and slashes between the file viewer and the AI, so the key ignores both.
fn saved_path(state: &AppState, folder: &Path, file: &str) -> ApiResult<PathBuf> {
    let file = file.trim();
    if file.is_empty() || file.len() > 1000 {
        return Err(failure(StatusCode::BAD_REQUEST, "Đường dẫn file không hợp lệ"));
    }
    let key = format!("{}\n{}", folder.to_string_lossy(), full_path(folder, None, file)).replace('\\', "/").to_lowercase();
    Ok(crate::core::paths::data_dir(&state.config_path)
        .map_err(|error| failure(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .join("component-preview/entries")
        .join(format!("{:016x}.json", fnv1a(&key))))
}

pub(crate) async fn save_entry(State(state): State<AppState>, Json(request): Json<SaveRequest>) -> ApiResult<Json<Value>> {
    let folder = project_folder(&request.folder)?;
    if request.entry.trim().is_empty() || request.entry.len() > MAX_ENTRY_BYTES {
        return Err(failure(StatusCode::BAD_REQUEST, "Nội dung entry rỗng hoặc quá lớn"));
    }
    let path = saved_path(&state, &folder, &full_path(&folder, request.root.as_deref(), &request.file))?;
    let body = serde_json::to_vec(&Saved { entry: request.entry, root: request.root })
        .map_err(|error| failure(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    let internal = |error: std::io::Error| failure(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    tokio::fs::create_dir_all(path.parent().unwrap_or(&path)).await.map_err(internal)?;
    crate::core::fs::write_atomic(&path, &body, false).map_err(|error| failure(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    Ok(Json(json!({ "saved": true })))
}

pub(crate) async fn get_entry(State(state): State<AppState>, Json(request): Json<FileRequest>) -> ApiResult<Json<Value>> {
    let folder = project_folder(&request.folder)?;
    let path = saved_path(&state, &folder, &request.file)?;
    let saved: Option<Saved> = tokio::fs::read(&path).await.ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
    Ok(Json(match saved {
        Some(saved) => json!({ "exists": true, "entry": saved.entry, "root": saved.root }),
        None => json!({ "exists": false, "entry": null, "root": null }),
    }))
}

pub(crate) async fn delete_entry(State(state): State<AppState>, Json(request): Json<FileRequest>) -> ApiResult<Json<Value>> {
    let folder = project_folder(&request.folder)?;
    let path = saved_path(&state, &folder, &request.file)?;
    let deleted = match tokio::fs::remove_file(&path).await {
        Ok(()) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => return Err(failure(StatusCode::INTERNAL_SERVER_ERROR, error.to_string())),
    };
    Ok(Json(json!({ "deleted": deleted })))
}

pub(crate) async fn build_saved(State(state): State<AppState>, Json(request): Json<FileRequest>) -> ApiResult<Json<Value>> {
    let folder = project_folder(&request.folder)?;
    let path = saved_path(&state, &folder, &request.file)?;
    let saved: Option<Saved> = tokio::fs::read(&path).await.ok().and_then(|bytes| serde_json::from_slice(&bytes).ok());
    if let Some(saved) = &saved {
        let inferred_root = saved
            .root
            .clone()
            .or_else(|| source_file(&folder, &request.file).ok().and_then(|file| project_rel_for_file(&folder, &file)));
        return run_build(&state, &request.folder, inferred_root.as_deref(), Source::Entry(&saved.entry)).await;
    }
    // No entry from the AI yet: the app renders the file's component by itself, with empty props.
    let file = source_file(&folder, &request.file)?;
    run_build(&state, &request.folder, None, Source::File(&file)).await
}

/// What the bundle starts from: an entry written by the AI, or a source file the app renders by itself.
enum Source<'a> {
    Entry(&'a str),
    File(&'a Path),
}

async fn run_build(state: &AppState, folder: &str, root: Option<&str>, source: Source<'_>) -> ApiResult<Json<Value>> {
    let chat_folder = project_folder(folder)?;
    let folder = resolve_build_root(&chat_folder, root, &source)?;
    if let Source::Entry(entry) = source {
        if entry.trim().is_empty() || entry.len() > MAX_ENTRY_BYTES {
            return Err(failure(StatusCode::BAD_REQUEST, "Nội dung entry rỗng hoặc quá lớn"));
        }
    }
    let root = crate::core::paths::data_dir(&state.config_path)
        .map_err(|error| failure(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .join("component-preview");
    let runtime = root.join("runtime");
    ensure_runtime(&runtime).await?;

    let id = uuid::Uuid::new_v4();
    let builds = root.join("builds");
    let out = builds.join(id.to_string());
    let internal = |error: std::io::Error| failure(StatusCode::INTERNAL_SERVER_ERROR, error.to_string());
    tokio::fs::create_dir_all(&out).await.map_err(internal)?;
    if let Source::Entry(entry) = source {
        tokio::fs::write(out.join("entry.tsx"), entry).await.map_err(internal)?;
    }

    let started = Instant::now();
    let mut command = Command::new("node");
    command.arg(runtime.join("build.js")).arg(&folder).arg(&out).stdin(Stdio::null());
    if let Source::File(file) = source {
        command.arg("--file").arg(file);
    }
    crate::core::process::configure_hidden(&mut command);
    let output = crate::core::process::run_with_timeout(&mut command, BUILD_TIMEOUT)
        .await
        .map_err(|error| failure(StatusCode::INTERNAL_SERVER_ERROR, format!("Không chạy được Node: {error}")))?;
    if !output.status.success() {
        let _ = tokio::fs::remove_dir_all(&out).await;
        return Err(failure(StatusCode::UNPROCESSABLE_ENTITY, format!("Đóng gói giao diện thất bại:\n{}", tail(&output.stderr))));
    }
    let builds_dir = builds.clone();
    let _ = tokio::task::spawn_blocking(move || prune(&builds_dir)).await;
    let port = listener::port(builds).await?;
    Ok(Json(json!({
        "id": id,
        "url": format!("http://127.0.0.1:{port}/{id}/index.html"),
        "ms": started.elapsed().as_millis() as u64,
    })))
}

async fn serve(State(builds): State<PathBuf>, UrlPath((id, file)): UrlPath<(String, String)>) -> ApiResult<Response> {
    let missing = || failure(StatusCode::NOT_FOUND, "Không tìm thấy trang xem trước");
    let id = uuid::Uuid::parse_str(&id).map_err(|_| missing())?;
    let (name, mime) = SERVED.iter().find(|(name, _)| *name == file).ok_or_else(missing)?;
    let path = builds.join(id.to_string()).join(name);
    let bytes = tokio::fs::read(path).await.map_err(|_| missing())?;
    Ok((
        [
            (header::CONTENT_TYPE, *mime),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            // The page runs AI-written code: opened directly it is sandboxed; through the preview proxy its own port isolates it.
            (header::CONTENT_SECURITY_POLICY, "sandbox allow-scripts allow-forms allow-popups"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        bytes,
    )
        .into_response())
}

#[cfg(test)]
mod tests;

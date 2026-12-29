//! Opens the SolidCraft window with its control port, so a chat's AI draws where the user is watching.
mod apps;
mod mates;
pub(crate) mod drawing;
pub(crate) mod step_export;
pub(crate) mod build_plan;
pub(crate) mod project_build;
pub(crate) mod dimensions;
pub(crate) mod mscad;
pub(crate) mod session;
pub(crate) mod native_step;
pub(crate) async fn solve_sketch(
    axum::Json(input): axum::Json<mutis_cad::solver::Input>,
) -> Result<axum::Json<mutis_cad::solver::Solution>, StatusCode> {
    static SLOTS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);
    let permit = SLOTS.try_acquire().map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        input.solve().map(axum::Json).ok_or(StatusCode::UNPROCESSABLE_ENTITY)
    }).await.map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}
mod selection;
mod tile;

pub(crate) use apps::list_apps;
pub(crate) use selection::selection;

use crate::{
    api::{ApiError, ApiResult},
    app::AppState,
};
use axum::{extract::State, http::StatusCode, Json};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

pub(crate) async fn open_solidcraft(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    // Read before anything else opens: this is the window the button was clicked in.
    let chat = tile::front_window();
    if crate::config::solidcraft_window_open() {
        std::thread::spawn(move || tile::beside(chat, running_pid));
        return Ok(Json(json!({ "already_open": true })));
    }
    let command = state.config.read().await.mcp_servers.iter()
        .find(|server| server.enabled && server.name == "solidcraft")
        .map(|server| std::path::PathBuf::from(&server.command));
    let app = command.map(|cli| cli.with_file_name(format!("solidcraft{}", std::env::consts::EXE_SUFFIX)))
        .filter(|app| app.is_file())
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "Máy chưa cài SolidCraft, hoặc chưa bật trong Cài đặt → Ứng dụng kết nối"))?;
    launch(&app, &["--control", &crate::config::SOLIDCRAFT_PORT.to_string()])
        .map_err(|error| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, format!("Không mở được SolidCraft: {error}")))?;
    std::thread::spawn(move || {
        // The pid file of an earlier window is stale until the new one owns the port.
        tile::beside(chat, || crate::config::solidcraft_window_open().then(running_pid).flatten())
    });
    Ok(Json(json!({ "already_open": false })))
}

pub(crate) async fn open_soma(State(state): State<AppState>) -> ApiResult<Json<Value>> {
    let command = state.config.read().await.mcp_servers.iter()
        .find(|server| server.enabled && server.name == "soma")
        .map(|server| PathBuf::from(&server.command));
    let app = command.as_deref().and_then(soma_app_path)
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "Máy chưa cài SOMA, hoặc chưa bật trong Cài đặt → Ứng dụng kết nối"))?;
    launch(&app, &[]).map_err(|error| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, format!("Không mở được SOMA: {error}")))?;
    Ok(Json(json!({ "opened": true })))
}

/// Locates `SOMA.exe` above the configured MCP command (typically `<SOMA>/resources/python/python.exe`).
fn soma_app_path(command: &Path) -> Option<PathBuf> {
    let exe = format!("SOMA{}", std::env::consts::EXE_SUFFIX);
    command.ancestors().skip(1).take(4).map(|dir| dir.join(&exe)).find(|path| path.is_file())
}

/// The app draws its own maximize button, so Windows shows no Snap Layouts over it: the UI asks for them on hover.
pub(crate) async fn show_snap_layouts() -> StatusCode {
    std::thread::spawn(tile::show_layouts);
    StatusCode::NO_CONTENT
}

/// Starts the window outside this server's process tree: quitting the desktop app kills that tree (`taskkill /T`),
/// which would take unsaved drawings with it. `cmd` exits at once, so the chain back to the server is broken.
fn launch(app: &Path, args: &[&str]) -> std::io::Result<()> {
    let mut command = if cfg!(windows) { Command::new("cmd") } else { Command::new(app) };
    if cfg!(windows) {
        command.args(["/c", "start", ""]).arg(app);
    }
    #[cfg(windows)]
    std::os::windows::process::CommandExt::creation_flags(&mut command, 0x0800_0000); // CREATE_NO_WINDOW
    command.args(args)
        .stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).spawn()?;
    Ok(())
}

/// The file reads like `12888 control`.
fn pid_in(text: &str) -> Option<u32> {
    text.split_whitespace().next()?.parse().ok()
}

/// SolidCraft writes the pid of the window that owns a control port beside its token.
fn running_pid() -> Option<u32> {
    let file = dirs::data_local_dir()?.join("SolidCraft").join("control").join(format!("{}.pid", crate::config::SOLIDCRAFT_PORT));
    pid_in(&std::fs::read_to_string(file).ok()?)
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_pid_is_the_first_word_of_the_pid_file() {
        assert_eq!(super::pid_in("12888 control\n"), Some(12888));
        assert_eq!(super::pid_in(""), None);
    }

    #[test]
    fn finds_soma_app_above_embedded_python() {
        let root = std::env::temp_dir().join(format!("mutis-soma-{}", std::process::id()));
        let python_dir = root.join("SOMA").join("resources").join("python");
        std::fs::create_dir_all(&python_dir).unwrap();
        let python = python_dir.join("python.exe");
        let app = root.join("SOMA").join(format!("SOMA{}", std::env::consts::EXE_SUFFIX));
        std::fs::write(&python, b"").unwrap();
        assert!(super::soma_app_path(&python).is_none());
        std::fs::write(&app, b"").unwrap();
        assert_eq!(super::soma_app_path(&python), Some(app));
        std::fs::remove_dir_all(root).unwrap();
    }
}

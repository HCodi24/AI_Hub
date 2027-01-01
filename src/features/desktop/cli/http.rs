use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Map, Value};

use super::{error_envelope, CliCommand};
use crate::features::desktop::DesktopError;

const DEFAULT_BASE_URL: &str = "http://127.0.0.1:7878";
const ENDPOINT_FILE_NAME: &str = "desktop-endpoint.txt";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);

/// Best-effort write of `desktop-endpoint.txt` into the app config directory at server startup.
pub(crate) fn write_endpoint_file(config_path: &Path, actual_port: u16) {
    if let Ok(dir) = crate::core::paths::config_dir(config_path) {
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(
            dir.join(ENDPOINT_FILE_NAME),
            format!("http://127.0.0.1:{actual_port}"),
        );
    }
}

fn endpoint_file_path() -> Option<PathBuf> {
    let config_path = crate::core::config::config_file_path().ok()?;
    let dir = crate::core::paths::config_dir(&config_path).ok()?;
    Some(dir.join(ENDPOINT_FILE_NAME))
}

pub(in crate::features::desktop) fn resolve_base_url() -> String {
    let env_url = std::env::var("AI_HUB_URL").ok();
    let env_port = std::env::var("AI_HUB_PORT").ok();
    let has_env_override = env_url
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
        || env_port
            .as_deref()
            .map(str::trim)
            .and_then(|s| s.parse::<u16>().ok())
            .is_some_and(|p| p > 0);
    let file_contents = if has_env_override {
        None
    } else {
        endpoint_file_path().and_then(|path| std::fs::read_to_string(path).ok())
    };
    resolve_base_url_from(
        env_url.as_deref(),
        env_port.as_deref(),
        file_contents.as_deref(),
    )
}

pub(super) fn resolve_base_url_from(
    env_url: Option<&str>,
    env_port: Option<&str>,
    endpoint_file_contents: Option<&str>,
) -> String {
    if let Some(url) = env_url.map(str::trim).filter(|s| !s.is_empty()) {
        return url.trim_end_matches('/').to_string();
    }
    if let Some(port_str) = env_port.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(port) = port_str.parse::<u16>() {
            if port > 0 {
                return format!("http://127.0.0.1:{port}");
            }
        }
    }
    if let Some(file_url) = endpoint_file_contents
        .and_then(|s| s.lines().next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return file_url.trim_end_matches('/').to_string();
    }
    DEFAULT_BASE_URL.to_string()
}

pub(super) fn command_request(cmd: &CliCommand) -> (&'static str, &'static str, Option<Value>) {
    match cmd {
        CliCommand::Status => ("GET", "/api/desktop/status", None),
        CliCommand::Windows => ("GET", "/api/desktop/windows", None),
        CliCommand::Open { app } => ("POST", "/api/desktop/open", Some(json!({ "app": app }))),
        CliCommand::Preview { app, seconds } => {
            ("POST", "/api/desktop/preview", Some(json!({ "app": app, "seconds": seconds })))
        }
        CliCommand::PreviewScreen { seconds } => {
            ("POST", "/api/desktop/preview", Some(json!({ "seconds": seconds })))
        }
        CliCommand::Snapshot {
            app,
            window,
            interactive,
            find,
            role,
            wait,
            max_elements,
        } => {
            let mut body = Map::new();
            if let Some(app) = app {
                body.insert("app".into(), Value::String(app.clone()));
            }
            if let Some(window) = window {
                body.insert("window".into(), Value::String(window.clone()));
            }
            body.insert("interactive".into(), Value::Bool(*interactive));
            if let Some(max) = max_elements {
                body.insert("max_elements".into(), json!(max));
            }
            if let Some(find) = find {
                body.insert("find".into(), Value::String(find.clone()));
            }
            if let Some(role) = role {
                body.insert("role".into(), Value::String(role.clone()));
            }
            if let Some(wait) = wait {
                body.insert("wait".into(), json!(wait));
            }
            ("POST", "/api/desktop/snapshot", Some(Value::Object(body)))
        }
        CliCommand::ClickRef {
            snapshot,
            ref_id,
            button,
            double,
        } => {
            let mut body = Map::new();
            body.insert("snapshot".into(), Value::String(snapshot.clone()));
            body.insert("ref".into(), Value::String(ref_id.clone()));
            if let Some(btn) = button {
                body.insert("button".into(), Value::String(btn.clone()));
            }
            if *double {
                body.insert("double".into(), Value::Bool(true));
            }
            ("POST", "/api/desktop/click", Some(Value::Object(body)))
        }
        CliCommand::ClickFind { locate, button, double } => {
            let mut body = Map::new();
            locate.insert_into(&mut body);
            if let Some(btn) = button {
                body.insert("button".into(), Value::String(btn.clone()));
            }
            if *double {
                body.insert("double".into(), Value::Bool(true));
            }
            ("POST", "/api/desktop/click", Some(Value::Object(body)))
        }
        CliCommand::ClickPoint {
            x,
            y,
            button,
            double,
        } => {
            let mut body = Map::new();
            body.insert("x".into(), json!(x));
            body.insert("y".into(), json!(y));
            if let Some(btn) = button {
                body.insert("button".into(), Value::String(btn.clone()));
            }
            if *double {
                body.insert("double".into(), Value::Bool(true));
            }
            ("POST", "/api/desktop/click", Some(Value::Object(body)))
        }
        CliCommand::Type {
            text,
            snapshot,
            ref_id,
            locate,
        } => {
            let mut body = Map::new();
            body.insert("text".into(), Value::String(text.clone()));
            if let (Some(snap), Some(rf)) = (snapshot, ref_id) {
                body.insert("snapshot".into(), Value::String(snap.clone()));
                body.insert("ref".into(), Value::String(rf.clone()));
            }
            if let Some(locate) = locate {
                locate.insert_into(&mut body);
            }
            ("POST", "/api/desktop/type", Some(Value::Object(body)))
        }
        CliCommand::Press {
            key,
            snapshot,
            ref_id,
        } => {
            let mut body = Map::new();
            body.insert("key".into(), Value::String(key.clone()));
            if let (Some(snap), Some(rf)) = (snapshot, ref_id) {
                body.insert("snapshot".into(), Value::String(snap.clone()));
                body.insert("ref".into(), Value::String(rf.clone()));
            }
            ("POST", "/api/desktop/press", Some(Value::Object(body)))
        }
        CliCommand::Scroll {
            dx,
            dy,
            snapshot,
            ref_id,
            locate,
        } => {
            let mut body = Map::new();
            if let Some(locate) = locate {
                locate.insert_into(&mut body);
            }
            if let Some(dx) = dx {
                body.insert("dx".into(), json!(dx));
            }
            if let Some(dy) = dy {
                body.insert("dy".into(), json!(dy));
            }
            if let (Some(snap), Some(rf)) = (snapshot, ref_id) {
                body.insert("snapshot".into(), Value::String(snap.clone()));
                body.insert("ref".into(), Value::String(rf.clone()));
            }
            ("POST", "/api/desktop/scroll", Some(Value::Object(body)))
        }
        CliCommand::Stop => ("POST", "/api/desktop/stop", Some(json!({}))),
        CliCommand::Help => ("GET", "/api/desktop/status", None),
    }
}

pub(in crate::features::desktop) fn execute_http(base_url: &str, cmd: &CliCommand) -> (Value, i32) {
    let rt = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(err) => {
            return (
                error_envelope(DesktopError::Internal(format!(
                    "Không thể khởi tạo runtime mạng: {err}"
                ))),
                1,
            );
        }
    };

    rt.block_on(async move {
        let client = match reqwest::Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .no_proxy()
            .build()
        {
            Ok(client) => client,
            Err(err) => {
                return (
                    error_envelope(DesktopError::Internal(format!(
                        "Không thể khởi tạo HTTP client: {err}"
                    ))),
                    1,
                );
            }
        };

        let (method, path, body) = command_request(cmd);
        let url = format!("{base_url}{path}");
        let req = match method {
            "GET" => client.get(&url).header("x-ai-hub-cli", "1"),
            _ => {
                let builder = client.post(&url).header("x-ai-hub-cli", "1");
                if let Some(payload) = body {
                    builder.json(&payload)
                } else {
                    builder
                }
            }
        };

        let resp = match req.send().await {
            Ok(resp) => resp,
            Err(err) => {
                let message = if err.is_connect() {
                    format!(
                        "Không thể kết nối tới ứng dụng AI Hub tại {base_url} (ứng dụng AI Hub chưa chạy)."
                    )
                } else if err.is_timeout() {
                    format!("Hết thời gian chờ phản hồi từ ứng dụng AI Hub tại {base_url}.")
                } else {
                    format!("Lỗi kết nối tới ứng dụng AI Hub tại {base_url}: {err}")
                };
                return (error_envelope(DesktopError::Internal(message)), 1);
            }
        };

        let status = resp.status();
        let text = match resp.text().await {
            Ok(text) => text,
            Err(err) => {
                return (
                    error_envelope(DesktopError::Internal(format!(
                        "Không đọc được phản hồi từ ứng dụng AI Hub: {err}"
                    ))),
                    1,
                );
            }
        };

        match serde_json::from_str::<Value>(&text) {
            Ok(val) if val.get("ok").and_then(Value::as_bool).is_some() => {
                let ok = val.get("ok").and_then(Value::as_bool).unwrap_or(false);
                (val, if ok { 0 } else { 1 })
            }
            _ => (
                error_envelope(DesktopError::Internal(format!(
                    "Ứng dụng AI Hub trả về phản hồi không hợp lệ (HTTP {}): {}",
                    status.as_u16(),
                    text.trim()
                ))),
                1,
            ),
        }
    })
}

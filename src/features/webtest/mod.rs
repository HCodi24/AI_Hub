//! `/web-test`: one hidden browser per chat that Playwright MCP drives over CDP; the chat watches it through screenshots,
//! so the test never touches the user's mouse, keyboard or screen.

use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

use crate::config::McpServerConfig;

/// MCP server name: its tools reach the AI as `mcp__playwright__*`.
pub const SERVER: &str = "playwright";
/// Pinned: a new release must not change the tools under a running test.
const PLAYWRIGHT_MCP: &str = "@playwright/mcp@0.0.85";
const STARTUP: Duration = Duration::from_secs(15);
/// The tools of the pinned Playwright MCP version, for Antigravity's per-tool allow-rules.
const TOOLS: &[&str] = &[
    "browser_close", "browser_resize", "browser_console_messages", "browser_handle_dialog", "browser_emulate_media",
    "browser_evaluate", "browser_file_upload", "browser_drop", "browser_find", "browser_fill_form", "browser_press_key",
    "browser_type", "browser_navigate", "browser_navigate_back", "browser_network_requests", "browser_network_request",
    "browser_run_code_unsafe", "browser_take_screenshot", "browser_snapshot", "browser_click", "browser_drag",
    "browser_hover", "browser_select_option", "browser_tabs", "browser_wait_for",
];

/// Antigravity allow-rules for every Playwright tool, as `mcp(playwright/<tool>)`.
pub(crate) fn antigravity_rules() -> Vec<String> {
    TOOLS.iter().map(|tool| format!("mcp({SERVER}/{tool})")).collect()
}

struct Browser {
    child: Child,
    port: u16,
}

fn browsers() -> &'static Mutex<HashMap<String, Browser>> {
    static BROWSERS: OnceLock<Mutex<HashMap<String, Browser>>> = OnceLock::new();
    BROWSERS.get_or_init(Default::default)
}

/// Chat ids become folder names: keep only safe characters.
fn key(chat: &str) -> Option<String> {
    let key: String = chat.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-').take(64).collect();
    (!key.is_empty()).then_some(key)
}

/// Chrome first: a fresh Edge profile signs itself into the Windows user's Microsoft account and opens a sync page.
fn browser_path() -> Option<PathBuf> {
    let roots = ["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"].map(std::env::var_os);
    let names = ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"];
    names.iter().flat_map(|name| roots.iter().flatten().map(move |root| PathBuf::from(root).join(name))).find(|path| path.is_file())
}

/// The CDP port of this chat's hidden browser, starting it when it is not running.
pub async fn ensure(chat: &str) -> Result<u16, String> {
    let key = key(chat).ok_or("Thiếu mã chat cho trình duyệt test.")?;
    let mut browsers = browsers().lock().await;
    if let Some(browser) = browsers.get_mut(&key) {
        if matches!(browser.child.try_wait(), Ok(None)) {
            return Ok(browser.port);
        }
    }
    let exe = browser_path().ok_or("Không tìm thấy Edge hoặc Chrome để chạy trình duyệt test.")?;
    let profile = std::env::temp_dir().join("ai-hub-webtest").join(&key);
    let port_file = profile.join("DevToolsActivePort");
    // A fresh profile every start: no account, cookie or saved password carries over between runs.
    let _ = std::fs::remove_dir_all(&profile);
    let mut command = Command::new(exe);
    command
        .args(["--headless=new", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-sync", "--disable-features=msImplicitSignin,msEdgeSyncConsent", "--window-size=1366,900"])
        .arg(format!("--user-data-dir={}", profile.display()))
        .arg("about:blank")
        .kill_on_drop(true);
    crate::core::process::configure_hidden(&mut command);
    let child = command.spawn().map_err(|error| format!("Không mở được trình duyệt test: {error}"))?;
    crate::core::process::tie_to_app(&child);
    // The browser writes its chosen port on the first line once DevTools listens.
    let deadline = tokio::time::Instant::now() + STARTUP;
    let port = loop {
        let port = std::fs::read_to_string(&port_file).ok().and_then(|text| text.lines().next()?.trim().parse::<u16>().ok());
        if let Some(port) = port {
            break port;
        }
        if tokio::time::Instant::now() >= deadline {
            return Err("Trình duyệt test không mở cổng DevTools kịp.".into());
        }
        tokio::time::sleep(Duration::from_millis(100)).await;
    };
    browsers.insert(key, Browser { child, port });
    Ok(port)
}

/// Playwright MCP attached to an already running browser, so the app can watch the same pages.
pub fn server(port: u16) -> McpServerConfig {
    let mut args: Vec<String> = Vec::new();
    // npx is a .cmd script on Windows: a CLI cannot spawn it directly.
    let command = if cfg!(windows) {
        args.extend(["/c".into(), "npx".into()]);
        "cmd"
    } else {
        "npx"
    };
    args.extend(["-y".into(), PLAYWRIGHT_MCP.into(), "--cdp-endpoint".into(), format!("http://127.0.0.1:{port}")]);
    McpServerConfig { name: SERVER.into(), command: command.into(), args, env: Default::default(), enabled: true }
}

/// A tab the test opened, not a browser page of its own (sync dialog, new-tab page, DevTools).
fn is_test_page(target: &Value) -> bool {
    let url = target["url"].as_str().unwrap_or("");
    target["type"] == "page" && !["edge://", "chrome://", "devtools://", "chrome-extension://"].iter().any(|scheme| url.starts_with(scheme))
}

/// The address and a JPEG (base64) of the page the test is on, or None when this chat has no running browser.
/// shortcut: one CDP connection per frame and the first page tab only; switch to Page.startScreencast if 5 fps is too slow.
pub async fn frame(chat: &str) -> Result<Option<(String, String)>, String> {
    let Some(key) = key(chat) else { return Ok(None) };
    let port = {
        let mut browsers = browsers().lock().await;
        match browsers.get_mut(&key) {
            Some(browser) => match browser.child.try_wait() {
                Ok(None) => browser.port,
                _ => return Ok(None),
            },
            None => return Ok(None),
        }
    };
    let error = |error: &dyn std::fmt::Display| format!("Không chụp được trình duyệt test: {error}");
    let targets: Vec<Value> = reqwest::get(format!("http://127.0.0.1:{port}/json/list"))
        .await
        .map_err(|e| error(&e))?
        .json()
        .await
        .map_err(|e| error(&e))?;
    let Some(target) = targets.iter().find(|target| is_test_page(target)) else { return Ok(None) };
    let Some(socket_url) = target["webSocketDebuggerUrl"].as_str() else { return Ok(None) };
    let (mut socket, _) = tokio_tungstenite::connect_async(socket_url).await.map_err(|e| error(&e))?;
    let request = json!({"id": 1, "method": "Page.captureScreenshot", "params": {"format": "jpeg", "quality": 60}});
    socket.send(request.to_string().into()).await.map_err(|e| error(&e))?;
    let reply = tokio::time::timeout(Duration::from_secs(5), async {
        while let Some(message) = socket.next().await {
            let Ok(text) = message.map_err(|e| error(&e))?.into_text() else { continue };
            let value: Value = serde_json::from_str(&text).unwrap_or_default();
            if value["id"] == 1 {
                return Ok(value);
            }
        }
        Err(error(&"kết nối đóng"))
    })
    .await
    .map_err(|_| error(&"quá thời gian"))??;
    let _ = socket.close(None).await;
    let page = target["url"].as_str().unwrap_or_default().to_owned();
    Ok(reply["result"]["data"].as_str().map(|image| (page, image.to_owned())))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn chat_ids_become_safe_folder_names() {
        assert_eq!(key("e2332bd8-a27f").as_deref(), Some("e2332bd8-a27f"));
        assert_eq!(key("../..\\x").as_deref(), Some("x"));
        assert_eq!(key("../"), None);
    }

    #[test]
    fn the_frame_skips_the_browser_s_own_pages() {
        let page = |url: &str| json!({"type": "page", "url": url});
        assert!(!is_test_page(&page("edge://sync-confirmation-dialog/")));
        assert!(!is_test_page(&json!({"type": "service_worker", "url": "https://a"})));
        assert!(is_test_page(&page("http://localhost:3000/")) && is_test_page(&page("about:blank")));
    }

    #[test]
    fn playwright_attaches_to_the_app_browser() {
        let server = server(9333);
        assert_eq!(server.name, "playwright");
        assert!(server.args.ends_with(&["--cdp-endpoint".into(), "http://127.0.0.1:9333".into()]));
        assert!(server.args.contains(&PLAYWRIGHT_MCP.to_owned()));
        assert!(antigravity_rules().contains(&"mcp(playwright/browser_snapshot)".to_owned()));
    }
}

#[cfg(test)]
mod live {
    /// Opens a real hidden Edge and grabs a frame: `cargo test webtest -- --ignored`.
    #[tokio::test]
    #[ignore]
    async fn a_hidden_browser_starts_and_gives_a_frame() {
        let port = super::ensure("live-check").await.unwrap();
        assert_eq!(super::ensure("live-check").await.unwrap(), port, "a running browser is reused");
        let (page, image) = super::frame("live-check").await.unwrap().expect("a page frame");
        assert_eq!(page, "about:blank");
        assert!(image.starts_with("/9j/"), "a JPEG");
    }
}

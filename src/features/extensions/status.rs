use super::{catalog::CATALOG, docsift, version};
use crate::providers::cli_support;
use serde::Serialize;
use std::{ffi::OsString, path::PathBuf, process::Stdio, time::Duration};
use tokio::time::timeout;

#[derive(Serialize)]
pub struct Card {
    pub id: &'static str,
    pub name: &'static str,
    pub description: &'static str,
    pub homepage: &'static str,
    pub installed: bool,
    pub version: Option<String>,
    /// Newer version available for upgrade when strictly greater than `version`.
    pub update_version: Option<String>,
    pub codex: bool,
    pub claude: bool,
    pub folder_indexed: Option<bool>,
    /// Switch of a server the app passes to chats itself; `None` = the card has no switch.
    pub enabled: Option<bool>,
    pub actions: Vec<ActionView>,
}

#[derive(Serialize)]
pub struct ActionView {
    pub id: &'static str,
    pub label: &'static str,
    pub command: String,
    pub modifies: &'static str,
}

pub async fn status(folder: Option<&str>) -> Vec<Card> {
    let mut cards = Vec::with_capacity(CATALOG.len());
    for definition in CATALOG {
        let version =
            if let Some(path) = cli_support::resolve_executable(definition.executable, None) {
                run_version(&path, definition.version_args).await
            } else {
                None
            };
        let home = dirs::home_dir().unwrap_or_default();
        let is_codegraph = definition.id == "codegraph";
        // For an engine card `enabled` says whether it is running right now.
        let engine = if definition.id == "docker" {
            match cli_support::resolve_executable(definition.executable, None) {
                Some(path) => Some(engine_running(&path).await),
                None => None,
            }
        } else {
            None
        };
        let codex = is_codegraph && std::fs::read_to_string(home.join(".codex/config.toml"))
            .map(|contents| contents.contains("[mcp_servers.codegraph"))
            .unwrap_or(false);
        let claude = is_codegraph && std::fs::read_to_string(home.join(".claude.json"))
            .map(|contents| {
                contents.contains("\"mcpServers\"") && contents.contains("\"codegraph\"")
            })
            .unwrap_or(false);

        let update_version = match (definition.npm_package, version.as_deref()) {
            (Some(package), Some(installed_version)) => {
                let latest = version::latest_npm_version(package).await;
                version::update_version_for(installed_version, latest.as_deref())
            }
            _ => None,
        };

        cards.push(Card {
            id: definition.id,
            name: definition.name,
            description: definition.description,
            homepage: definition.homepage,
            installed: version.is_some(),
            version,
            update_version,
            codex,
            claude,
            folder_indexed: folder.filter(|_| is_codegraph).map(|folder| {
                PathBuf::from(folder)
                    .join(".codegraph/codegraph.db")
                    .is_file()
            }),
            enabled: engine,
            actions: definition
                .actions
                .iter()
                .map(|action| ActionView {
                    id: action.id,
                    label: action.label,
                    command: format!("{} {}", action.command, action.args.join(" ")),
                    modifies: action.modifies,
                })
                .collect(),
        });
    }
    cards
}

fn resolve_docsift_exe(server: Option<&crate::config::McpServerConfig>) -> Option<PathBuf> {
    let server = server?;
    let direct = PathBuf::from(&server.command);
    if direct.is_file() {
        return Some(direct);
    }
    cli_support::resolve_executable(&server.command, None)
}

pub(super) fn docsift_card_from_parts(
    server: Option<&crate::config::McpServerConfig>,
    installed: bool,
    installed_version: Option<String>,
    update_version: Option<String>,
) -> Card {
    let enabled = installed && server.is_some_and(|server| server.enabled);
    Card {
        id: "docsift",
        name: "docsift",
        description: "Giúp AI đọc tài liệu PDF, Word (.docx), Excel (.xlsx) và PowerPoint (.pptx) mà tốn ít token: xem mục lục, đọc đúng trang, xem đúng vùng ảnh.",
        homepage: docsift::HOMEPAGE,
        installed,
        version: installed_version,
        update_version,
        // The app hands the server to every Codex and Claude chat while it is on.
        codex: enabled,
        claude: enabled,
        folder_indexed: None,
        enabled: server.filter(|_| installed).map(|server| server.enabled),
        actions: vec![
            ActionView {
                id: "install",
                label: "Cài đặt",
                command: format!("Tải docsift từ GitHub Releases ({})", docsift::REPO),
                modifies: "%APPDATA%\\ai-hub\\tools\\docsift\\",
            },
            ActionView {
                id: "upgrade",
                label: "Nâng cấp",
                command: format!("Tải bản mới docsift từ GitHub Releases ({})", docsift::REPO),
                modifies: "%APPDATA%\\ai-hub\\tools\\docsift\\",
            },
        ],
    }
}

/// docsift ships under `tools/docsift/` with the desktop app (enabled by default, optional to toggle)
/// and can also be checked/updated independently from GitHub Releases into AppData.
pub async fn docsift_card(server: Option<&crate::config::McpServerConfig>) -> Card {
    let exe = resolve_docsift_exe(server);
    let installed = exe.is_some();
    let installed_version = match exe.as_deref() {
        Some(path) => docsift::probe_version(path).await,
        None => None,
    };
    let update_version = match installed_version.as_deref() {
        Some(current) => {
            let latest = docsift::latest_release(false).await;
            version::update_version_for(current, latest.as_ref().map(|rel| rel.version.as_str()))
        }
        None => None,
    };
    docsift_card_from_parts(server, installed, installed_version, update_version)
}

/// Whether a container engine (Docker Desktop, Kiri...) answers the `docker` command right now.
pub async fn engine_ready() -> bool {
    match cli_support::resolve_executable("docker", None) {
        Some(path) => engine_running(&path).await,
        None => false,
    }
}

/// The engine answers `docker info` only while it runs; a stopped one fails fast, a stuck one is cut at 8 s.
async fn engine_running(path: &std::path::Path) -> bool {
    let arguments = [OsString::from("info"), "--format".into(), "{{.ServerVersion}}".into()];
    let mut command = cli_support::command_for(path, &arguments);
    command.stdout(Stdio::null()).stderr(Stdio::null()).kill_on_drop(true);
    matches!(timeout(Duration::from_secs(8), command.status()).await, Ok(Ok(status)) if status.success())
}

async fn run_version(path: &std::path::Path, args: &[&str]) -> Option<String> {
    let arguments = args.iter().map(OsString::from).collect::<Vec<_>>();
    let mut command = cli_support::command_for(path, &arguments);
    command
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    let output = timeout(Duration::from_secs(10), command.output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let version = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (!version.is_empty()).then_some(version)
}

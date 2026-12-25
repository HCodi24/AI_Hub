//! The apps Settings can connect, and the MCP entry each one gets on this machine.
use crate::{app::AppState, config::McpServerConfig};
use axum::{extract::State, Json};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

/// Each app with the entry that connecting it would use, or `null` when it is not installed here.
pub(crate) async fn list_apps(State(state): State<AppState>) -> Json<Value> {
    let local = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_default();
    let programs = std::env::var_os("ProgramFiles").map(PathBuf::from).unwrap_or_default();
    let shared = PathBuf::from(std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into()) + "\\CAD");
    let soma = soma(&local);
    let solidcraft = solidcraft(&programs, &shared);
    if solidcraft.is_some() {
        // SolidCraft only reads and writes inside folders that exist.
        let _ = std::fs::create_dir_all(&shared);
    }
    let configured = state.config.read().await.mcp_servers.clone();
    Json(json!([
        { "name": "soma", "server": usable(&configured, "soma", soma) },
        { "name": "solidcraft", "server": usable(&configured, "solidcraft", solidcraft) },
    ]))
}

/// The user's own entry while its program is still there, else the one found on this machine.
fn usable(configured: &[McpServerConfig], name: &str, found: Option<McpServerConfig>) -> Option<McpServerConfig> {
    configured.iter()
        // A bare command name is looked up on PATH when it runs, so only a full path can be seen to be gone.
        .find(|server| server.name == name && (!Path::new(&server.command).is_absolute() || Path::new(&server.command).is_file()))
        .cloned().or(found)
}

fn entry(name: &str, command: PathBuf, args: Vec<String>) -> Option<McpServerConfig> {
    command.is_file().then(|| McpServerConfig {
        name: name.into(), command: command.to_string_lossy().into_owned(), args, enabled: true, ..Default::default()
    })
}

fn soma(local: &Path) -> Option<McpServerConfig> {
    let python = local.join("Programs").join("SOMA").join("resources").join("python").join("python.exe");
    entry("soma", python, ["-B", "-m", "soma", "mcp"].map(String::from).to_vec())
}

fn solidcraft(programs: &Path, shared: &Path) -> Option<McpServerConfig> {
    let cli = programs.join("SolidCraft").join("solidcraft-cli.exe");
    entry("solidcraft", cli, vec!["mcp".into(), "--allow-path".into(), shared.to_string_lossy().into_owned()])
}

#[cfg(test)]
mod tests {
    #[test]
    fn offers_an_entry_only_for_an_installed_app() {
        let root = std::env::temp_dir().join(format!("mutis-apps-{}", std::process::id()));
        assert!(super::solidcraft(&root, &root).is_none());
        std::fs::create_dir_all(root.join("SolidCraft")).unwrap();
        std::fs::write(root.join("SolidCraft").join("solidcraft-cli.exe"), b"").unwrap();
        let server = super::solidcraft(&root, &root).unwrap();
        assert_eq!(server.args[..2], ["mcp", "--allow-path"]);
        assert!(crate::config::validate_mcp_servers(&[server]).is_ok());
        // A configured program that was uninstalled counts as missing.
        let gone = crate::config::McpServerConfig { name: "solidcraft".into(), command: root.join("gone.exe").to_string_lossy().into_owned(), ..Default::default() };
        assert!(super::usable(std::slice::from_ref(&gone), "solidcraft", None).is_none());
        std::fs::remove_dir_all(root).unwrap();
    }
}

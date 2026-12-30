//! MCP servers managed by MutiS. API agents and the isolated Codex adapter use
//! these entries; Claude retains its own MCP configuration.
use anyhow::{bail, ensure, Result};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct McpServerConfig {
    /// `[a-z0-9_-]{1,32}`: becomes part of the tool names the model sees.
    pub name: String,
    /// Executable (`codegraph`, a full path, ...). Started directly, never through a shell line.
    pub command: String,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub env: BTreeMap<String, String>,
    #[serde(default = "enabled")]
    pub enabled: bool,
}

fn enabled() -> bool {
    true
}

pub const MAX_MCP_SERVERS: usize = 20;

/// The document reader every role gets: it only reads, so it is safe for a checker or a read-only source.
pub const DOCS_SERVER: &str = "docsift";
pub const SPACE_SERVER: &str = "spacesift";
pub const SPACE_TOOLS: [&str; 4] = ["analyze_image", "inspect_region", "compare_regions", "reconstruct_views"];

/// Opt-in local Rust checkout. Never replace a saved command or a disabled entry.
pub(crate) fn register_spacesift(servers: &mut Vec<McpServerConfig>, root: &std::path::Path) {
    if !root.is_absolute() || servers.len() >= MAX_MCP_SERVERS
        || servers.iter().any(|s| s.name == SPACE_SERVER)
    {
        return;
    }
    let binary = root.join("target/release").join(format!("spacesift{}", std::env::consts::EXE_SUFFIX));
    if binary.is_file() {
        servers.push(McpServerConfig {
            name: SPACE_SERVER.into(),
            command: binary.to_string_lossy().into_owned(),
            args: vec!["serve".into(), "--model".into(), root.join("models/model.onnx").to_string_lossy().into_owned()],
            enabled: true,
            ..Default::default()
        });
    }
}

/// The CAD servers and the tools that run without asking. Enabling a server in the app is the user's consent.
/// SOMA's `install_packages` is left out: it downloads Python packages.
pub const CAD_TOOLS: [(&str, &[&str]); 2] = [
    ("soma", &["status", "new_model", "open_model", "build", "render", "screenshot", "show", "save", "soma"]),
    ("solidcraft", &["find_commands", "call_command", "batch", "run_script", "inspect_design", "measure", "body_topology", "screenshot", "conjure_mode", "pending", "skill_reference"]),
];

pub fn is_cad_server(name: &str) -> bool {
    CAD_TOOLS.iter().any(|(server, _)| *server == name)
}

/// Whether `mcp__<server>__<tool>` is one of [`CAD_TOOLS`].
pub fn is_cad_function(function: &str) -> bool {
    function.strip_prefix("mcp__").and_then(|rest| rest.split_once("__"))
        .is_some_and(|(server, tool)| CAD_TOOLS.iter().any(|(name, tools)| *name == server && tools.contains(&tool)))
}

/// The control port the app's "Open SolidCraft" button starts the window on.
pub const SOLIDCRAFT_PORT: u16 = 27878;

pub fn solidcraft_window_open() -> bool {
    let address = std::net::SocketAddr::from(([127, 0, 0, 1], SOLIDCRAFT_PORT));
    std::net::TcpStream::connect_timeout(&address, std::time::Duration::from_millis(200)).is_ok()
}

/// With that window open, this run's solidcraft server draws into it instead of a headless session.
pub fn connect_solidcraft(servers: &mut [McpServerConfig], window_open: bool) {
    if let Some(server) = servers.iter_mut().find(|server| server.name == "solidcraft") {
        if window_open && !server.args.iter().any(|arg| arg == "--connect" || arg == "--headless") {
            server.args.extend(["--connect".into(), format!("127.0.0.1:{SOLIDCRAFT_PORT}")]);
        }
    }
}

/// The enabled document reader, kept inside the project folder unless the user set other roots.
pub fn docs_server(servers: &[McpServerConfig], folder: &str) -> Option<McpServerConfig> {
    let mut server = servers.iter().find(|server| server.enabled && server.name == DOCS_SERVER)?.clone();
    if !folder.is_empty() {
        server.env.entry("DOCSIFT_ROOTS".into()).or_insert_with(|| folder.to_owned());
    }
    Some(server)
}

/// Extend only this invocation's docsift roots with the validated chat attachment directory.
pub(crate) fn add_docs_root(server: &mut McpServerConfig, directory: &std::path::Path) -> Result<()> {
    let roots = server.env.entry("DOCSIFT_ROOTS".into()).or_default();
    let mut paths: Vec<_> = std::env::split_paths(roots.as_str())
        .filter(|path| !path.as_os_str().is_empty())
        .collect();
    if !paths.iter().any(|path| path == directory) {
        paths.push(directory.to_owned());
    }
    *roots = std::env::join_paths(paths)?.into_string()
        .map_err(|_| anyhow::anyhow!("Đường dẫn docsift không hợp lệ"))?;
    Ok(())
}

/// Checks a whole list the user submitted.
pub fn validate_mcp_servers(servers: &[McpServerConfig]) -> Result<()> {
    ensure!(servers.len() <= MAX_MCP_SERVERS, "Tối đa {MAX_MCP_SERVERS} MCP server");
    let mut seen = HashSet::new();
    for server in servers {
        let valid_name = (1..=32).contains(&server.name.len())
            && server.name.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-' || b == b'_');
        if !valid_name {
            bail!("Tên MCP chỉ gồm a-z, 0-9, - và _ (tối đa 32 ký tự): {}", server.name);
        }
        ensure!(seen.insert(server.name.as_str()), "Tên MCP bị trùng: {}", server.name);
        if server.name == SPACE_SERVER {
            ensure!(!server.args.iter().any(|arg| arg == "--image" || arg == "--review"), "Ảnh SpaceSift do MutiS cấp theo từng lượt");
        }
        ensure!(!server.command.trim().is_empty(), "MCP {} chưa có lệnh chạy", server.name);
        ensure!(server.args.len() <= 50 && server.env.len() <= 50, "MCP {} có quá nhiều tham số", server.name);
    }
    Ok(())
}

#[cfg(test)]
mod tests;

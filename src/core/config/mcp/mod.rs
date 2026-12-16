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
        ensure!(!server.command.trim().is_empty(), "MCP {} chưa có lệnh chạy", server.name);
        ensure!(server.args.len() <= 50 && server.env.len() <= 50, "MCP {} có quá nhiều tham số", server.name);
    }
    Ok(())
}

#[cfg(test)]
mod tests;

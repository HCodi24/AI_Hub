use crate::config::McpServerConfig;

/// Working rule for chats with CAD servers attached; `None` without one.
pub fn rule(servers: &[McpServerConfig]) -> Option<String> {
    let has = |name: &str| servers.iter().any(|server| server.name == name);
    let (soma, solidcraft) = (has("soma"), has("solidcraft"));
    if !soma && !solidcraft {
        return None;
    }
    let mut rule = String::from("CAD tools are attached. For a CAD request: first write down the dimensions the result must have, build, then measure them with the tools and report each one; never call it done on a picture alone.");
    if solidcraft {
        rule += " Before using solidcraft read its `skill_reference` (\"solidcraft-modeling\").";
    }
    if soma && solidcraft {
        rule += " Build in soma, export STEP (`soma export --assembly --format step`), then open that file in solidcraft and measure it again. Hand edits made in solidcraft do not flow back to soma: never overwrite a file the user may have edited, export under a new name.";
        let shared = servers.iter().find(|server| server.name == "solidcraft")
            .and_then(|server| server.args.iter().skip_while(|arg| *arg != "--allow-path").nth(1));
        if let Some(folder) = shared {
            rule += &format!(" Put the STEP files in {folder} (pass `--out`).");
        }
    }
    Some(rule)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_the_shared_folder_only_when_both_are_attached() {
        let server = |name: &str, args: &[&str]| McpServerConfig { name: name.into(), args: args.iter().map(|a| a.to_string()).collect(), ..Default::default() };
        assert!(rule(&[server("codegraph", &[])]).is_none());
        let both = [server("soma", &[]), server("solidcraft", &["mcp", "--allow-path", "C:\\CAD"])];
        assert!(rule(&both).unwrap().contains("C:\\CAD"));
        assert!(!rule(&both[1..]).unwrap().contains("C:\\CAD"));
    }
}

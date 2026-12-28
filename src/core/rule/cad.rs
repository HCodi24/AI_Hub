use crate::config::McpServerConfig;

/// An installed CAD app is not a request to use it. Ignore names in project data.
pub fn select_servers(servers: &mut Vec<McpServerConfig>, text: &str) {
    let internal = text.trim_start().starts_with(crate::features::addons::cad::PREFIX)
        || text.trim_start().starts_with("Chỉ đề xuất lệnh MutiS CAD.");
    let requested = |name: &str| !internal && text.split(|c: char| !c.is_alphanumeric() && c != '_')
        .any(|word| word.eq_ignore_ascii_case(name));
    servers.retain(|server| match server.name.as_str() {
        "soma" | "solidcraft" => server.enabled && requested(&server.name),
        _ => true,
    });
}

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
    fn cad_servers_are_opt_in_even_for_unrecognized_drawings() {
        for (text, expected) in [
            ("vẽ cho tôi cái ly này", None),
            ("Propose MutiS CAD commands only. Ảnh từ SolidCraft", None),
            ("Vẽ ly bằng SolidCraft", Some("solidcraft")),
            ("Vẽ ly bằng Soma", Some("soma")),
            ("Selected by the user in the open SolidCraft window", Some("solidcraft")),
        ] {
            let mut servers = ["solidcraft","soma"].map(|name| McpServerConfig {
                name:name.into(),enabled:true,..Default::default()
            }).to_vec();
            select_servers(&mut servers,text);
            assert_eq!(servers.iter().map(|s|s.name.as_str()).collect::<Vec<_>>(),expected.into_iter().collect::<Vec<_>>());
        }
    }

    #[test]
    fn soma_requires_connection_and_explicit_request() {
        for (enabled, text, expected) in [
            (false, "Vẽ bằng Soma", false),
            (true, "Vẽ ghế", false),
            (true, "Vẽ bằng SOMA", true),
            (true, "Propose MutiS CAD commands only. Dự án Soma", false),
            (true, "somatic", false),
        ] {
            let mut servers = vec![McpServerConfig { name: "soma".into(), enabled, ..Default::default() }];
            select_servers(&mut servers, text);
            assert_eq!(!servers.is_empty(), expected);
        }
    }

    #[test]
    fn names_the_shared_folder_only_when_both_are_attached() {
        let server = |name: &str, args: &[&str]| McpServerConfig { name: name.into(), args: args.iter().map(|a| a.to_string()).collect(), ..Default::default() };
        assert!(rule(&[server("codegraph", &[])]).is_none());
        let both = [server("soma", &[]), server("solidcraft", &["mcp", "--allow-path", "C:\\CAD"])];
        assert!(rule(&both).unwrap().contains("C:\\CAD"));
        assert!(!rule(&both[1..]).unwrap().contains("C:\\CAD"));
    }
}

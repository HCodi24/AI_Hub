use crate::config::McpServerConfig;

fn internal(text: &str) -> bool {
    crate::features::addons::cad::internal(text.trim_start())
        || text.trim_start().starts_with("Chỉ đề xuất lệnh MutiS CAD.")
}

fn names(text: &str, name: &str) -> bool {
    text.split(|c: char| !c.is_alphanumeric() && c != '_').any(|word| word.eq_ignore_ascii_case(name))
}

/// The message whose tool choice this turn follows: follow-ups keep the tool the user last named.
/// `newest_first` are the user messages of the chat.
pub fn tool_choice<'a>(mut newest_first: impl Iterator<Item = &'a str>) -> &'a str {
    let chooses = |text: &str| ["soma", "solidcraft", "mscad"].iter().any(|name| names(text, name));
    let latest = newest_first.next().unwrap_or_default();
    if internal(latest) || chooses(latest) {
        return latest;
    }
    newest_first.find(|text| !internal(text) && chooses(text)).unwrap_or(latest)
}

/// Sent with every chat message so the AI, not a keyword list, recognizes a drawing request.
/// The web app acts on the `MUTIS_DRAW:` line. `external` are the CAD servers this turn's source can use.
pub fn draw_rule(external: &[McpServerConfig]) -> String {
    let tools: Vec<&str> = external.iter().filter(|server| server.enabled).filter_map(|server| match server.name.as_str() {
        "soma" => Some("SOMA"),
        "solidcraft" => Some("SolidCraft"),
        _ => None,
    }).collect();
    let choose = if tools.is_empty() {
        "Use the built-in MSCAD.".to_owned()
    } else {
        format!("Drawing tools: MSCAD (built in), {}. If the user has not named one, now or earlier in this chat, ask which with the question card, its options exactly the tool names and no tool name in the question text, then wait. For a tool other than MSCAD, use its tools.", tools.join(", "))
    };
    format!("Only when the user wants you to make a 3D model or CAD drawing of a physical object (not a picture, diagram, logo artwork or code, and not a question about CAD): {choose} For MSCAD write no geometry or files and run no tools: end your reply with the line `MUTIS_DRAW: <what to draw, with every known size and detail, in the user's language>` and the app then asks you for the geometry. Choose missing sizes yourself. Otherwise ignore this rule and never mention it.")
}

/// An installed CAD app is not a request to use it. Ignore names in project data.
pub fn select_servers(servers: &mut Vec<McpServerConfig>, text: &str) {
    let internal = internal(text);
    let requested = |name: &str| !internal && names(text, name);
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
    fn follow_ups_keep_the_named_tool_and_the_draw_rule_offers_only_enabled_ones() {
        let choice = |messages: &[&'static str]| tool_choice(messages.iter().copied());
        assert_eq!(choice(&["tăng thêm 5mm", "vẽ ghế bằng SOMA"]), "vẽ ghế bằng SOMA");
        assert_eq!(choice(&["vẽ bằng MSCAD", "vẽ ghế bằng SOMA"]), "vẽ bằng MSCAD");
        assert_eq!(choice(&["chào", "bạn khỏe không"]), "chào");
        let internal = "Propose MutiS CAD commands only. x";
        assert_eq!(choice(&[internal, "vẽ bằng SOMA"]), internal);

        let server = |enabled| McpServerConfig { name: "soma".into(), enabled, ..Default::default() };
        assert!(draw_rule(&[server(true)]).contains("MSCAD (built in), SOMA"));
        assert!(!draw_rule(&[server(false)]).contains("SOMA"));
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

use super::*;

fn server(name: &str, command: &str) -> McpServerConfig {
    McpServerConfig { name: name.into(), command: command.into(), enabled: true, ..Default::default() }
}

#[test]
fn accepts_a_normal_list_and_rejects_bad_names_duplicates_and_empty_commands() {
    assert!(validate_mcp_servers(&[server("codegraph", "codegraph"), server("my_tool-2", "x")]).is_ok());
    assert!(validate_mcp_servers(&[server("Bad Name", "x")]).is_err());
    assert!(validate_mcp_servers(&[server("a", "x"), server("a", "y")]).is_err());
    assert!(validate_mcp_servers(&[server("a", "  ")]).is_err());
}

#[test]
fn missing_enabled_defaults_to_on() {
    let parsed: McpServerConfig = serde_json::from_str(r#"{"name":"a","command":"b"}"#).unwrap();
    assert!(parsed.enabled);
}

#[test]
fn the_document_reader_is_picked_when_on_and_kept_in_the_project() {
    let mut servers = vec![McpServerConfig { name: "docsift".into(), command: "docsift".into(), args: vec![], env: Default::default(), enabled: true }];
    assert_eq!(docs_server(&servers, "C:/p").unwrap().env["DOCSIFT_ROOTS"], "C:/p");
    servers[0].env.insert("DOCSIFT_ROOTS".into(), "D:/docs".into());
    assert_eq!(docs_server(&servers, "C:/p").unwrap().env["DOCSIFT_ROOTS"], "D:/docs");
    servers[0].enabled = false;
    assert!(docs_server(&servers, "C:/p").is_none());
}
#[test]
fn docsift_attachment_root_preserves_configured_roots() {
    let project = std::path::PathBuf::from("project");
    let custom = std::path::PathBuf::from("configured docs");
    let chat = std::path::PathBuf::from("data").join("attachments").join("this chat");
    let mut server = McpServerConfig {
        name: DOCS_SERVER.into(), enabled: true, ..Default::default()
    };
    server.env.insert("DOCSIFT_ROOTS".into(), std::env::join_paths([&project, &custom]).unwrap().into_string().unwrap());
    add_docs_root(&mut server, &chat).unwrap();
    add_docs_root(&mut server, &chat).unwrap();
    assert_eq!(
        std::env::split_paths(&server.env["DOCSIFT_ROOTS"]).collect::<Vec<_>>(),
        vec![project, custom, chat],
    );
}

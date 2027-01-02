use super::*;

#[test]
fn status_roles_use_the_configured_muti_s_sources() {
    let mut config = crate::config::MutisConfig::default();
    config.lead.provider_id = "lead-source".into();
    config.worker.provider_id = "worker-source".into();
    config.checker.provider_id = "checker-source".into();

    for (id, role) in [
        ("lead-source", "lead"),
        ("worker-source", "worker"),
        ("checker-source", "checker"),
    ] {
        assert_eq!(stream::status_role(&config, id, true), Some(role));
        assert_eq!(stream::status_role(&config, id, false), None);
    }
    assert_eq!(stream::status_role(&config, "unknown", true), None);
    config.checker.provider_id = config.lead.provider_id.clone();
    assert_eq!(
        stream::status_role(&config, "lead-source", true),
        Some("lead")
    );
}

#[test]
fn saved_mutis_markers_round_trip() {
    for marker in ["high", "mutis"] {
        let saved = json!({
            "id": "chat",
            "title": "chat",
            "provider_id": "lead-source",
            "model": "model",
            "folder": "",
            "messages": [],
            "updated_at": 0,
            "mutis_level": marker
        });
        let record: crate::chat::ChatRecord = serde_json::from_value(saved).unwrap();
        assert_eq!(record.mutis_level.as_deref(), Some(marker));
        assert_eq!(serde_json::to_value(record).unwrap()["mutis_level"], json!(marker));
    }
}

#[test]
fn remembers_only_a_different_folder_for_non_plain_non_dev_chats() {
    assert!(should_remember_folder("old", "new", false, false));
    assert!(!should_remember_folder("same", "same", false, false));
    assert!(!should_remember_folder("old", "new", true, false));
    assert!(!should_remember_folder("old", "new", false, true));
}

#[tokio::test]
async fn pdf_chat_uses_mcp_with_only_its_own_attachment_root() {
    let chat_id = uuid::Uuid::new_v4().to_string();
    let file_id = uuid::Uuid::new_v4().to_string();
    let root = std::env::temp_dir().join(format!("mutis-pdf-chat-{chat_id}"));
    let attachments = root.join("attachments").join(&chat_id);
    std::fs::create_dir_all(&attachments).unwrap();
    std::fs::write(attachments.join(format!("{file_id}.pdf")), b"%PDF-1.7\n").unwrap();
    let mut config = crate::config::Config::seeded();
    config.providers = vec![crate::config::ProviderConfig {
        id: "key-source".into(), kind: "openai_compat".into(), ..Default::default()
    }];
    config.mcp_servers.clear();
    let state = AppState::new(config, root.join("config.json"), root.join("chats"), None, 0);
    let mut request = serde_json::from_value(json!({
        "chat_id": chat_id, "provider_id": "key-source", "model": "model", "folder": "",
        "messages": [{"role": "user", "content": "", "attachments": [
            {"id": file_id, "mime": "application/pdf", "name": "Báo cáo.pdf"}
        ]}]
    })).unwrap();
    let error = resolve_request(&state, &mut request).await.err().unwrap();
    assert_eq!(error.message, crate::api::attachments::DOCSIFT_DISABLED);
    state.config.write().await.mcp_servers.push(crate::config::McpServerConfig {
        name: crate::config::DOCS_SERVER.into(), enabled: true, ..Default::default()
    });

    let resolved = resolve_request(&state, &mut request).await.unwrap();
    assert_eq!(resolved.provider_config.kind, "mcp_agent");
    let roots: Vec<_> = std::env::split_paths(&resolved.mcp[0].env["DOCSIFT_ROOTS"]).collect();
    assert_eq!(roots, vec![std::path::PathBuf::from(&resolved.folder), attachments.join(format!("{file_id}.pdf"))]);
    assert!(state.config.read().await.mcp_servers[0].env.is_empty());
    save_and_register(
        &state, &request, resolved.existing, &resolved.provider_config, false,
        &resolved.folder, resolved.plain_chat, resolved.dev_chat, resolved.file_tools, resolved.effort,
    ).await.unwrap();
    let saved = state.chats.get(&chat_id).unwrap().unwrap();
    assert_eq!(saved.messages[0].attachments[0].name, "Báo cáo.pdf");
    assert!(saved.messages[0].content.is_empty());
    request.messages.push(serde_json::from_value(json!({"role": "user", "content": "Tóm tắt tiếp"})).unwrap());
    assert_eq!(resolve_request(&state, &mut request).await.unwrap().provider_config.kind, "mcp_agent");
    std::fs::remove_dir_all(root).unwrap();
}

#[tokio::test]
async fn docx_chat_uses_mcp_with_only_its_own_attachment_root() {
    let chat_id = uuid::Uuid::new_v4().to_string();
    let file_id = uuid::Uuid::new_v4().to_string();
    let root = std::env::temp_dir().join(format!("mutis-docx-chat-{chat_id}"));
    let attachments = root.join("attachments").join(&chat_id);
    std::fs::create_dir_all(&attachments).unwrap();
    std::fs::write(attachments.join(format!("{file_id}.docx")), b"PK\x03\x04\x14\x00\x00\x00").unwrap();
    let mut config = crate::config::Config::seeded();
    config.providers = vec![crate::config::ProviderConfig {
        id: "key-source".into(), kind: "openai_compat".into(), ..Default::default()
    }];
    config.mcp_servers.clear();
    let state = AppState::new(config, root.join("config.json"), root.join("chats"), None, 0);
    let mut request = serde_json::from_value(json!({
        "chat_id": chat_id, "provider_id": "key-source", "model": "model", "folder": "",
        "messages": [{"role": "user", "content": "", "attachments": [
            {"id": file_id, "mime": crate::chat::DOCX_MIME, "name": "Hợp đồng.docx"}
        ]}]
    })).unwrap();
    let error = resolve_request(&state, &mut request).await.err().unwrap();
    assert_eq!(error.message, crate::api::attachments::DOCSIFT_DISABLED);
    state.config.write().await.mcp_servers.push(crate::config::McpServerConfig {
        name: crate::config::DOCS_SERVER.into(), enabled: true, ..Default::default()
    });

    let resolved = resolve_request(&state, &mut request).await.unwrap();
    assert_eq!(resolved.provider_config.kind, "mcp_agent");
    let roots: Vec<_> = std::env::split_paths(&resolved.mcp[0].env["DOCSIFT_ROOTS"]).collect();
    assert_eq!(roots, vec![std::path::PathBuf::from(&resolved.folder), attachments.join(format!("{file_id}.docx"))]);
    std::fs::remove_dir_all(root).unwrap();
}


fn request(messages: serde_json::Value) -> ProviderRequest {
    ProviderRequest {
        provider: Default::default(),
        model: "m".into(),
        folder: "f".into(),
        permission: Default::default(),
        effort: Default::default(),
        messages: serde_json::from_value(messages).unwrap(),
        system_rules: Vec::new(),
        session_id: None,
        mutis: Default::default(),
        mcp: Vec::new(),
        write_scope: Vec::new(),
        checker_session_id: None,
    }
}

#[test]
fn deepseek_models_get_their_own_avatar_label() {
    let source = |id: &str, kind: &str| crate::config::ProviderConfig {
        id: id.into(),
        kind: kind.into(),
        ..Default::default()
    };
    assert_eq!(
        avatar_source(
            &source("openai", "openai_compat"),
            "deepseek-ai/deepseek-v4"
        ),
        "deepseek"
    );
    assert_eq!(
        avatar_source(&source("deploy-deepseek", "mcp_agent"), "x"),
        "deepseek"
    );
    assert_eq!(
        avatar_source(&source("openai", "openai_compat"), "gpt-5.1"),
        "openai_compat"
    );
    assert_eq!(
        avatar_source(&source("codex-cli", "codex_cli"), "gpt-6-luna"),
        "codex_cli"
    );
}

#[test]
fn plan_rule_goes_to_system_rules_of_sources_that_have_file_tools() {
    let messages = json!([{"role":"user","content":"a"}, {"role":"assistant","content":"b"}, {"role":"user","content":"giai đoạn 6"}]);
    let mut cli = request(messages.clone());
    cli.provider.kind = "codex_cli".into();
    add_plan_rule(&mut cli);
    assert_eq!(cli.messages[0].content, "a");
    assert_eq!(cli.messages[2].content, "giai đoạn 6");
    assert!(cli.system_rules.iter().any(|r| r.contains("plans/<topic-slug>.md")));
    let mut plain = request(messages);
    plain.provider.kind = "openai_compat".into();
    add_plan_rule(&mut plain);
    assert_eq!(plain.messages[2].content, "giai đoạn 6");
    assert!(plain.system_rules.is_empty());
}

#[tokio::test]
async fn rules_go_only_on_the_first_user_message() {
    let (events, mut log) = mpsc::channel(8);
    let mut first = request(json!([{"role":"user","content":"làm đi"}]));
    first.provider.kind = "codex_cli".into();
    add_first_request_rules(&mut first, &events).await;
    assert!(first.messages[0].content.contains(".codegraph"));
    let mut off = request(json!([{"role":"user","content":"làm đi"}]));
    off.provider.kind = "codex_cli".into();
    add_first_request_rules_if(&mut off, &events, true, true, true).await;
    assert!(off.messages[0].content.contains("AGENTS.md") && !first.messages[0].content.contains("AGENTS.md"));
    // Disabling CodeGraph omits .codegraph rules but keeps independent first-request rules and skip_guides.
    let mut no_cg = request(json!([{"role":"user","content":"làm đi"}]));
    no_cg.provider.kind = "codex_cli".into();
    add_first_request_rules_if(&mut no_cg, &events, true, false, true).await;
    assert!(!no_cg.messages[0].content.contains(".codegraph"));
    assert!(no_cg.messages[0].content.contains(crate::core::rule::test_before_done::RULE));
    assert!(no_cg.messages[0].content.contains(crate::core::rule::stay_in_folder::RULE));
    assert!(no_cg.messages[0].content.contains("AGENTS.md"));
    assert!(no_cg.messages[0].content.ends_with("làm đi"));
    // A folder that does not exist is skipped quietly: nothing is built and no failure is logged.
    assert!(log.try_recv().is_err());
    assert!(first.messages[0].content.ends_with("làm đi"));
    // The app states the index status itself, so the AI does not spend a command (and a model call) on it.
    assert!(first.messages[0]
        .content
        .contains("DOES NOT HAVE a .codegraph folder"));
    let mut later = request(json!([
        {"role":"user","content":"a"},{"role":"assistant","content":"b"},{"role":"user","content":"c"}
    ]));
    later.provider.kind = "codex_cli".into();
    add_first_request_rules(&mut later, &events).await;
    assert!(later
        .messages
        .iter()
        .all(|m| !m.content.contains(".codegraph")));
    // API sources cannot call the tool, so they get neither the rule nor a failure note.
    let mut api = request(json!([{"role":"user","content":"làm đi"}]));
    api.provider.kind = "openai_compat".into();
    add_first_request_rules(&mut api, &events).await;
    assert_eq!(api.messages[0].content, "làm đi");
}

#[test]
fn codegraph_tool_is_attached_once_to_indexed_cli_projects() {
    let dir = std::env::temp_dir().join(format!("mutis-cg-{}", std::process::id()));
    std::fs::create_dir_all(dir.join(".codegraph")).unwrap();
    std::fs::write(dir.join(".codegraph/codegraph.db"), b"x").unwrap();
    let mut codex = request(json!([{"role":"user","content":"a"}]));
    codex.folder = dir.to_string_lossy().into_owned();
    codex.provider.kind = "codex_cli".into();
    attach_codegraph(&mut codex);
    attach_codegraph(&mut codex);
    assert_eq!(codex.mcp.iter().filter(|s| s.name == "codegraph").count(), 1);
    let mut api = request(json!([{"role":"user","content":"a"}]));
    api.folder = codex.folder.clone();
    api.provider.kind = "anthropic".into();
    attach_codegraph(&mut api);
    assert!(api.mcp.is_empty());
    let mut bare = request(json!([{"role":"user","content":"a"}]));
    bare.provider.kind = "claude_cli".into();
    attach_codegraph(&mut bare);
    assert!(bare.mcp.is_empty(), "no index, no tool");
    let _ = std::fs::remove_dir_all(dir);
}

#[test]
fn desktop_tool_is_attached_once_to_cli_chats_that_request_it() {
    let mut codex = request(json!([
        {"role":"user","content":"/desktop-test thử Notepad"},
        {"role":"assistant","content":"reply"},
        {"role":"user","content":"tiếp tục"}
    ]));
    codex.provider.kind = "codex_cli".into();
    attach_desktop(&mut codex);
    attach_desktop(&mut codex);
    if cfg!(windows) {
        assert_eq!(codex.mcp.len(), 1);
        let server = &codex.mcp[0];
        assert_eq!(server.name, "desktop");
        assert_eq!(server.command, std::env::current_exe().unwrap().to_string_lossy());
        assert_eq!(server.args, ["desktop", "mcp"]);
        assert!(server.env.is_empty());
        assert!(server.enabled);
    } else {
        assert!(codex.mcp.is_empty());
    }

    let mut api = request(json!([{"role":"user","content":"/desktop-test"}]));
    api.provider.kind = "anthropic".into();
    attach_desktop(&mut api);
    assert!(api.mcp.is_empty());

    let mut plain = request(json!([{"role":"user","content":"thử Notepad"}]));
    plain.provider.kind = "codex_cli".into();
    attach_desktop(&mut plain);
    assert!(plain.mcp.is_empty());
    plain.messages[0].role = "assistant".into();
    plain.messages[0].content = "/desktop-test".into();
    attach_desktop(&mut plain);
    assert!(plain.mcp.is_empty());
}

#[test]
fn question_rules_go_to_system_rules_and_keep_user_messages_clean() {
    let mut turn = request(json!([
        {"role":"user","content":"first"},
        {"role":"assistant","content":"reply"},
        {"role":"user","content":"follow up"}
    ]));
    add_question_rules(&mut turn);
    assert_eq!(turn.messages[0].content, "first");
    assert_eq!(turn.messages[1].content, "reply");
    assert_eq!(turn.messages[2].content, "follow up");
    assert_eq!(turn.system_rules, vec![crate::core::rule::chat_questions::RULE]);
    assert_eq!(
        turn.joined_system_rules().as_deref(),
        Some(crate::core::rule::chat_questions::RULE)
    );
}

#[test]
fn the_task_list_rule_goes_to_system_rules() {
    let mut provider_request = request(json!([]));
    provider_request.messages = serde_json::from_value(json!([
        {"role": "user", "content": "first"}, {"role": "assistant", "content": "ok"}, {"role": "user", "content": "second"}
    ])).unwrap();
    super::rules::add_task_rule(&mut provider_request);
    assert_eq!(provider_request.messages[0].content, "first");
    assert_eq!(provider_request.messages[2].content, "second");
    assert!(provider_request.system_rules[0].starts_with("- For a request that takes three or more steps"));
}

#[test]
fn the_diagram_rule_goes_to_system_rules() {
    let mut turn = request(json!([{"role":"user","content":"first"},{"role":"user","content":"second"}]));
    super::rules::add_diagram_rule(&mut turn);
    assert_eq!(turn.messages[0].content, "first");
    assert_eq!(turn.messages[1].content, "second");
    assert_eq!(turn.system_rules, vec![crate::core::rule::diagrams::RULE]);
}

#[test]
fn draw_rule_checks_clean_user_content_even_after_other_system_rules() {
    let mut turn = request(json!([{"role":"user","content":"MutiS CAD conversation. Draw a box"}]));
    add_question_rules(&mut turn);
    super::rules::add_diagram_rule(&mut turn);
    super::rules::add_draw_rule(&mut turn, &[]);
    assert!(!turn.system_rules.iter().any(|r| r.contains("MUTIS_DRAW")));
}

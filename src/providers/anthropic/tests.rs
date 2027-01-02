use super::{anthropic_content, auth_headers};
use crate::chat::{ChatAttachment, ChatMessage};
use std::fs;
use uuid::Uuid;

#[test]
fn cad_images_keep_five_originals_in_order_and_render_last() {
    use crate::providers::{api_images_with_limit, latest_image_paths, openai_compat::openai_message};
    use serde_json::json;
    let root = std::env::temp_dir().join(Uuid::new_v4().to_string());
    fs::create_dir(&root).unwrap();
    let files: Vec<_> = (0..6).map(|i| {
        let path = root.join(format!("{i}.png"));
        fs::write(&path, [i as u8; 8]).unwrap();
        json!({"id":i.to_string(),"path":path,"mime":"image/png"})
    }).collect();
    let mut messages: Vec<ChatMessage> = serde_json::from_value(json!([
        {"role":"user","content":"rules\nMutiS CAD conversation. Review","attachments":files}
    ])).unwrap();
    assert!(!api_images_with_limit(&mut messages).unwrap());
    let msg = &messages[0];
    let api = openai_message(msg).unwrap();
    let claude = anthropic_content(msg).unwrap();
    let paths = latest_image_paths(&messages, &root).unwrap();
    assert_eq!(paths.len(), 6);
    for (i,path) in paths.iter().enumerate() {
        let bytes = [i as u8; 8];
        assert_eq!(fs::read(path).unwrap(),bytes);
        let encoded = crate::api::attachments::encode_base64(&bytes);
        assert_eq!(claude[i]["source"]["data"],encoded);
        assert_eq!(api["content"][i+1]["image_url"]["url"],format!("data:image/png;base64,{encoded}"));
    }
    fs::File::create(&paths[0]).unwrap().set_len(12*1024*1024).unwrap();
    assert!(api_images_with_limit(&mut messages).is_err());
    assert_eq!(messages[0].attachments.len(),6);
    fs::remove_dir_all(root).unwrap();
}
#[test]
fn anthropic_builder_places_image_before_text() {
    let path = std::env::temp_dir().join(format!("{}.png", Uuid::new_v4()));
    fs::write(&path, b"pixels").unwrap();
    let message = ChatMessage {
        debate_id: None,
        plan_id: None,
        role: "user".into(),
        content: "Look".into(),
        attachments: vec![ChatAttachment {
            id: "id".into(),
            mime: "image/png".into(),
            name: String::new(),
            path: path.to_string_lossy().into_owned(),
        }],
        reasoning: String::new(),
        logs: vec![],
        log_offsets: Vec::new(),
        diff: String::new(),
        files: Vec::new(),
        tasks: None,
        undo: None,
        checks: None,
        provider: String::new(),
        model: String::new(),
        error: None,
    };
    let blocks = anthropic_content(&message).unwrap();
    assert_eq!(blocks[0]["type"], "image");
    assert_eq!(blocks[0]["source"]["media_type"], "image/png");
    assert_eq!(blocks[1]["type"], "text");
    let _ = fs::remove_file(path);
}

#[test]
fn auth_headers_sets_key_and_version() {
    let headers = auth_headers("k");
    assert!(headers.contains(&("x-api-key".into(), "k".into())));
    assert!(headers.contains(&("anthropic-version".into(), "2023-06-01".into())));
}

#[test]
fn build_system_and_messages_routes_system_rules_and_keeps_agent_prompt() {
    use crate::providers::ProviderRequest;
    let source: Vec<ChatMessage> = serde_json::from_value(serde_json::json!([
        {"role": "system", "content": "existing system"},
        {"role": "user", "content": "xin chào"}
    ]))
    .unwrap();
    let request = ProviderRequest {
        provider: crate::config::ProviderConfig {
            kind: "anthropic".into(),
            agent_capable: true,
            ..Default::default()
        },
        model: "claude".into(),
        folder: String::new(),
        permission: crate::chat::Permission::Write,
        effort: Default::default(),
        messages: source.clone(),
        system_rules: vec!["rule 1".into(), "rule 2".into()],
        session_id: None,
        mutis: Default::default(),
        mcp: Vec::new(),
        write_scope: Vec::new(),
        checker_session_id: None,
    };
    let (system, messages) = super::build_system_and_messages(&request, &source, true).unwrap();
    assert_eq!(system.len(), 3);
    assert_eq!(system[0], "existing system");
    assert_eq!(system[1], super::AGENT_WRITE);
    assert_eq!(system[2], "rule 1\n\nrule 2");
    assert_eq!(messages.len(), 1);
    assert_eq!(messages[0]["role"], "user");
    assert_eq!(messages[0]["content"][0]["text"], "xin chào");
}

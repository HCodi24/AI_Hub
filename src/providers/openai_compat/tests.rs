use super::{images_rejected, openai_message};
use crate::chat::{ChatAttachment, ChatMessage};
use std::fs;
use uuid::Uuid;
#[test]
fn openai_builder_adds_data_image_after_text() {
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
    let value = openai_message(&message).unwrap();
    assert_eq!(value["content"][0]["type"], "text");
    assert_eq!(
        value["content"][1]["image_url"]["url"],
        "data:image/png;base64,cGl4ZWxz"
    );
    let _ = fs::remove_file(path);
}

#[test]
fn images_rejected_checks_attachments_and_keywords() {
    let plain = ChatMessage {
        debate_id: None,
        plan_id: None,
        role: "user".into(),
        content: "Hello".into(),
        attachments: vec![],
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
    assert!(!images_rejected(&[plain], "image"));

    let with_image = ChatMessage {
        debate_id: None,
        plan_id: None,
        role: "user".into(),
        content: "Look".into(),
        attachments: vec![ChatAttachment {
            id: "id".into(),
            mime: "image/png".into(),
            name: String::new(),
            path: "sample.png".into(),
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
    assert!(images_rejected(
        std::slice::from_ref(&with_image),
        "Vision not supported"
    ));
    assert!(!images_rejected(&[with_image], "rate limited"));
}

/// The API refuses the picture once; the question still gets its answer.
#[tokio::test]
async fn a_model_without_vision_answers_without_the_picture() {
    check_image_rejection(false).await;
}

#[tokio::test]
async fn cad_images_rejected_without_text_only_retry() {
    check_image_rejection(true).await;
}

async fn check_image_rejection(cad: bool) {
    use crate::providers::{Provider, ProviderRequest};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let picture = std::env::temp_dir().join(format!("mutis-blind-{}.png", uuid::Uuid::new_v4()));
    std::fs::write(&picture, b"PNG").unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    let (seen_tx, mut seen_rx) = tokio::sync::mpsc::unbounded_channel();
    let server = tokio::spawn(async move {
        let mut bodies = Vec::new();
        for (status, kind, body) in [
            ("400 Bad Request", "application/json", r#"{"error":{"message":"no image input"}}"#),
            ("200 OK", "text/event-stream", "data: {\"choices\":[{\"delta\":{\"content\":\"xong\"}}]}\n\ndata: [DONE]\n\n"),
        ] {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut chunk = [0; 4096];
            loop {
                let n = socket.read(&mut chunk).await.unwrap();
                request.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&request).into_owned();
                let Some((head, sent)) = text.split_once("\r\n\r\n") else { continue };
                let expected = head.to_ascii_lowercase().split("content-length: ").nth(1).and_then(|v| v.lines().next()?.parse::<usize>().ok()).unwrap_or(0);
                if sent.len() >= expected || n == 0 { break; }
            }
            bodies.push(String::from_utf8_lossy(&request).into_owned());
            seen_tx.send(bodies.last().unwrap().matches("data:image/png;base64,").count()).unwrap();
            let reply = format!("HTTP/1.1 {status}\r\nContent-Type: {kind}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}", body.len());
            socket.write_all(reply.as_bytes()).await.unwrap();
        }
        bodies
    });
    let mut request = ProviderRequest {
        provider: serde_json::from_value(serde_json::json!({"id":"t","name":"t","kind":"openai_compat","base_url":base,"api_key":"k"})).unwrap(),
        model: "m".into(),
        folder: String::new(),
        permission: crate::chat::Permission::Read,
        effort: Default::default(),
        messages: vec![serde_json::from_value(serde_json::json!({"role":"user","content":"trong anh co gi","attachments":[{"id":"a","mime":"image/png","path":picture}]})).unwrap()],
        system_rules: Vec::new(),
        session_id: None,
        mutis: Default::default(),
        mcp: Vec::new(),
        write_scope: Vec::new(),
        checker_session_id: None,
    };
    let (sender, mut receiver) = tokio::sync::mpsc::channel(64);
    if cad {
        let msg = &mut request.messages[0];
        msg.content = "MutiS CAD conversation. Draw from photos".into();
        let photo = msg.attachments[0].clone();
        for i in 1..5 {
            let mut next = photo.clone();
            next.id = i.to_string();
            msg.attachments.push(next);
        }
        assert!(super::OpenAiCompatibleProvider.run(request, sender, Default::default()).await.is_err());
        assert_eq!(seen_rx.try_recv().unwrap(), 5);
        assert!(seen_rx.try_recv().is_err());
        server.abort();
        std::fs::remove_file(picture).unwrap();
        return;
    }
    super::OpenAiCompatibleProvider.run(request, sender, Default::default()).await.expect("answered without the picture");
    let mut seen = String::new();
    while let Some(event) = receiver.recv().await {
        seen.push_str(event.data["text"].as_str().unwrap_or(""));
    }
    assert!(seen.contains("xong") && seen.contains("gửi lại không kèm ảnh"), "{seen}");
    let bodies = server.await.unwrap();
    assert!(bodies[0].contains("image_url") && !bodies[1].contains("data:image/png"));
    std::fs::remove_file(picture).unwrap();
}

#[test]
fn build_messages_puts_system_rules_in_system_role_and_keeps_user_clean() {
    let source: Vec<ChatMessage> = serde_json::from_value(serde_json::json!([
        {"role": "user", "content": "hello"}
    ]))
    .unwrap();
    let with_rules = super::build_messages(&source, Some("rule A\n\nrule B".into())).unwrap();
    assert_eq!(with_rules.len(), 2);
    assert_eq!(with_rules[0]["role"], "system");
    assert_eq!(with_rules[0]["content"], "rule A\n\nrule B");
    assert_eq!(with_rules[1]["role"], "user");
    assert_eq!(with_rules[1]["content"], "hello");

    let without_rules = super::build_messages(&source, None).unwrap();
    assert_eq!(without_rules.len(), 1);
    assert_eq!(without_rules[0]["role"], "user");
}

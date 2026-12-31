use super::*;
use crate::api::attachments::{encode_base64, upload};
use axum::{
    extract::{DefaultBodyLimit, State},
    routing::post,
    Json, Router,
};

#[test]
fn assembly_repair_keeps_originals_without_starting_a_photo_program() {
    let token = id();
    let mut req = request(&id(), vec![
        message(&["front", "side"]),
        json!({"role":"assistant","content":format!("CAD_{token}\n{{}}")}),
        message(&[]),
    ]);
    req.cad_turns.push(token);
    req.messages[2].content = format!(
        "Propose MutiS CAD commands only. No tools or file edits. Repair only the reported fit. Output CAD_{}\nRequest: Repair CAD step 1 (INVALID_FIT)", id()
    );
    prepare_cad_images(&mut req);
    let turn = &req.messages[2];
    assert_eq!(references(turn).iter().map(|f| f.id.as_str()).collect::<Vec<_>>(), ["front", "side"]);
    assert!(photo_turn(turn).is_none());
}

#[test]
fn spacesift_preference_and_tab_isolation() {
    let token = id();
    let mut history = vec![
        message(&["one", "two"]),
        json!({"role":"assistant","content":format!("CAD_{token}\n{{}}")}),
        message(&["foreign"]),
        json!({"role":"assistant","content":format!("CAD_{}\n{{}}",id())}),
    ];
    let mut review = message(&["render"]);
    review["content"] = json!(format!("MutiS CAD conversation.\nRequest: draw{REVIEW}"));
    history.push(review);
    let mut req = request(&id(), history);
    req.cad_turns.push(token);
    req.cad_mode = Some("off".into());
    prepare_cad_images(&mut req);
    let last = req.messages.last().unwrap();
    assert_eq!(
        last.attachments
            .iter()
            .map(|f| f.id.as_str())
            .collect::<Vec<_>>(),
        ["one", "two", "render"]
    );
    assert_eq!(req.cad_space, None);
    for (mode, text, expected) in [
        ("auto", "vẽ", Some("auto")),
        ("manual", "vẽ", None),
        ("manual", "dùng SpaceSift", Some("manual")),
        ("manual", "sử dụng SpaceSift", Some("manual")),
        ("off", "dùng SpaceSift", None),
        ("auto", "không dùng SpaceSift", None),
        ("auto", "không sử dụng SpaceSift", None),
        ("manual", "SpaceSift là gì", None),
    ] {
        let mut r = request(&id(), vec![message(&["a"])]);
        r.cad_mode = Some(mode.into());
        r.messages[0].content = format!("MutiS CAD conversation.\nRequest: {text}");
        prepare_cad_images(&mut r);
        assert_eq!(r.cad_space.as_deref(), expected);
    }
    let mut r = request(&id(), vec![message(&["old"]), message(&[]), message(&[])]);
    r.messages[2].content.push_str("\nDrawing brief: new");
    r.cad_mode = Some("auto".into());
    prepare_cad_images(&mut r);
    assert!(r.messages[2].attachments.is_empty() && r.cad_space.is_none());
}

#[tokio::test]
async fn spacesift_timeout_uses_originals() {
    let hints = bounded_hints(
        std::future::pending(),
        std::future::pending(),
        Duration::from_millis(5),
    )
    .await;
    assert!(hints.contains("Use the original images only"));
}

#[tokio::test]
async fn spacesift_upload_to_provider_preserves_originals() {
    let root = std::env::temp_dir().join(format!("qa-cad-{}", id()));
    fs::create_dir_all(&root).unwrap();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let (tx, mut rx) = tokio::sync::mpsc::channel(4);
    let mock = Router::new().route("/chat/completions",post(move |Json(body): Json<Value>| {
        let tx = tx.clone();
        async move {
            tx.send(body).await.unwrap();
            ([("content-type","text/event-stream")],"data: {\"choices\":[{\"delta\":{\"content\":\"probe-ok\"}}]}\n\ndata: [DONE]\n\n")
        }
    })).layer(DefaultBodyLimit::max(20*1024*1024));
    let mut broken = server();
    let bad = root.join("unstartable.exe");
    fs::write(&bad, b"invalid executable").unwrap();
    broken.command = bad.to_string_lossy().into_owned();
    let mut cfg = config("openai_compat", vec![broken]);
    cfg.providers[0].base_url = format!("http://{}", listener.local_addr().unwrap());
    cfg.providers[0].api_key = "local-test-only".into();
    let state = AppState::new(cfg, root.join("config.json"), root.join("chats"), None, 0);
    let service = tokio::spawn(async move { axum::serve(listener, mock).await.unwrap() });
    let mut cases = vec!["off", "broken", "review"];
    if std::env::var_os("MSCAD_QA_SPACESIFT").is_some() {
        cases.push("live");
    }
    for case in cases {
        if case == "live" {
            let mut cfg = state.config.write().await;
            cfg.mcp_servers.clear();
            crate::config::register_spacesift(
                &mut cfg.mcp_servers,
                &PathBuf::from(std::env::var_os("MSCAD_QA_SPACESIFT").unwrap()),
            );
            assert!(!cfg.mcp_servers.is_empty());
        }
        let chat = id();
        let mut photos = Vec::new();
        let mut expected = Vec::new();
        for i in 1..=5 {
            let bytes = match std::env::var_os("MSCAD_QA_IMAGES") {
                Some(dir) => fs::read(PathBuf::from(dir).join(format!("preview-{i}.png"))).unwrap(),
                None => [b"\x89PNG\r\n\x1a\n".as_slice(), &[i]].concat(),
            };
            let data = encode_base64(&bytes);
            let input = serde_json::from_value(json!({"chat_id":chat,"data":data})).unwrap();
            let uploaded = upload(State(state.clone()), Json(input)).await.unwrap().0;
            let meta = serde_json::to_value(uploaded).unwrap();
            assert_eq!(meta["bytes"], bytes.len());
            photos.push(json!({"id":meta["id"],"mime":meta["mime"],"path":"ignored"}));
            expected.push(format!("data:image/png;base64,{data}"));
        }
        let token = id();
        let mut req = request(
            &chat,
            vec![
                json!({"role":"user","content":"draw","attachments":photos}),
                json!({"role":"assistant","content":format!("CAD_{token}\n{{}}")}),
                json!({"role":"user","content":"MutiS CAD conversation.\nRequest: sửa theo ảnh"}),
            ],
        );
        req.cad_mode = Some(
            if matches!(case, "off" | "review") {
                "off"
            } else {
                "auto"
            }
            .into(),
        );
        req.cad_turns.push(token);
        let turn = id();
        req.messages[2].content.insert_str("MutiS CAD conversation.".len(), &format!(" Output CAD_{turn} on its own line."));
        if case == "review" {
            let shot = encode_base64(b"\x89PNG\r\n\x1a\nrender");
            let input = serde_json::from_value(json!({"chat_id":chat,"data":shot})).unwrap();
            let meta =
                serde_json::to_value(upload(State(state.clone()), Json(input)).await.unwrap().0)
                    .unwrap();
            req.messages[2].content.push_str(REVIEW);
            req.messages[2].attachments.push(
                serde_json::from_value(json!({"id":meta["id"],"mime":meta["mime"]})).unwrap(),
            );
            expected.push(format!("data:image/png;base64,{shot}"));
        }
        if case == "live" {
            let mut manual = request(&chat, vec![json!(req.messages[0])]);
            manual.messages[0].content = "MutiS CAD conversation.".into();
            let run = resolve_request(&state, &mut manual).await.unwrap();
            assert!(!run.mcp.is_empty(), "{}", run.space_prompt);
            let mut client = McpClient::start(&run.mcp[0], &run.folder).await.unwrap();
            let raw = client
                .call(
                    "analyze_image",
                    json!({"image_id":manual.messages[0].attachments[0].id}),
                )
                .await
                .unwrap();
            assert!(raw.contains("edges_2d"), "{}", raw);
        }
        let response = crate::api::chat::chat_handler(State(state.clone()), Json(req))
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        let count_file = root.join("cad-sessions").join(&chat).join(format!("{turn}.photos"));
        if case == "review" {
            assert!(!count_file.exists());
            assert_eq!(fs::read(count_file.with_extension("review")).unwrap(), [5]);
        } else {
            assert_eq!(fs::read(count_file).unwrap(), [5]);
        }
        let stream = axum::body::to_bytes(response.into_body(), 1024 * 1024)
            .await
            .unwrap();
        assert!(
            String::from_utf8_lossy(&stream).contains("probe-ok"),
            "{}",
            String::from_utf8_lossy(&stream)
        );
        let body = rx.try_recv().unwrap();
        let messages = body["messages"].as_array().unwrap();
        let blocks = messages.last().unwrap()["content"].as_array().unwrap();
        assert_eq!(blocks.len(), expected.len() + 1);
        let prompt = blocks[0]["text"].as_str().unwrap();
        assert!(prompt.contains("Original photos are primary"));
        assert_eq!(prompt.contains("Four views, Z up"), case == "review");
        assert!(prompt.contains("(5 attached)"));
        assert_eq!(prompt.contains("photoReview"), case == "review");
        assert_eq!(prompt.contains("construction.views"), case != "review");
        assert_eq!(prompt.contains("openTray"), case != "review");
        assert_eq!(prompt.contains("construction object"), case != "review");
        assert_eq!(prompt.contains("SpaceSift unavailable"), case == "broken");
        if case == "live" {
            assert!(prompt.contains("SpaceSift 2D hints"));
            assert!(prompt.matches("\"edges\":").count() >= 5);
        }
        for (block, url) in blocks[1..].iter().zip(expected) {
            assert_eq!(block["image_url"]["url"].as_str(), Some(url.as_str()));
        }
        assert!(messages[..messages.len() - 1]
            .iter()
            .all(|m| !m["content"].is_array()));
        let saved = state.chats.get(&chat).unwrap().unwrap();
        assert_eq!(
            saved.messages[2].attachments.len(),
            usize::from(case == "review")
        );
        eprintln!(
            "QA {case}: {} attachments identical, history checked",
            blocks.len() - 1
        );
    }
    service.abort();
    drop(state);
    fs::remove_dir_all(root).unwrap();
}

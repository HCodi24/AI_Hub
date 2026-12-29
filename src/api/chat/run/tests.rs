use super::*;
use axum::response::{IntoResponse, Sse};
use futures_util::StreamExt;
use tokio_stream::wrappers::ReceiverStream;

#[tokio::test]
async fn streamed_memory_reaches_only_the_memory_store() {
    let id = Uuid::new_v4().to_string();
    let root = std::env::temp_dir().join(format!("mutis-memory-stream-{id}"));
    std::fs::create_dir_all(&root).unwrap();
    let state = AppState::new(
        crate::config::Config::seeded(),
        root.join("config.json"),
        root.join("chats"),
        None,
        0,
    );
    let record = serde_json::from_value(json!({
        "id": id, "title": "test", "provider_id": "codex", "model": "test",
        "folder": root, "updated_at": 0, "messages": [
            {"role":"user","content":"Vẽ đèn"}, {"role":"assistant","content":""}
        ]
    }))
    .unwrap();
    let (tx, provider_receiver) = mpsc::channel(16);
    let (sse_sender, rx) = mpsc::channel(32);
    for text in ["X < me", "mory >không đóng"] {
        tx.send(ProviderEvent::text("delta", text)).await.unwrap();
    }
    tx.send(ProviderEvent {
        name: "turn",
        data: json!({"provider_kind":"codex_cli","model":"test"}),
    })
    .await
    .unwrap();
    let signal = "MUTIS_DRAW: Đèn USB 60 mm";
    for text in [
        signal,
        "\n< Me",
        "MoRy >",
        r#"{"title":"InternalTitle","status":"active","goal":"QA"}"#,
        "< / mem",
        "ory >",
    ] {
        tx.send(ProviderEvent::text("delta", text)).await.unwrap();
    }
    drop(tx);
    Run {
        job_guard: JobGuard::new(state.active_jobs.clone()),
        task_state: state.clone(),
        record,
        chat_id: id.clone(),
        request_id: Uuid::new_v4(),
        plan_id: None,
        task_id: None,
        task_kind: None,
        event_provider_id: "test".into(),
        event_logging_enabled: false,
        log_enabled: false,
        started: Instant::now(),
        task_cancel: CancellationToken::new(),
        sse_sender,
        provider_receiver,
        idle_timeout_minutes: 0,
        memory_config: MemoryConfig::default(),
        files_before: Snapshot::new(),
        tree_before: None,
    }
    .run()
    .await;
    let stream = ReceiverStream::new(rx).map(Ok::<_, std::convert::Infallible>);
    let response = Sse::new(stream).into_response();
    assert_eq!(response.status(), 200);
    let body = axum::body::to_bytes(response.into_body(), 65536)
        .await
        .unwrap();
    let wire = std::str::from_utf8(&body).unwrap();
    assert!(
        wire.contains(signal) && wire.contains("event: memory"),
        "{wire}"
    );
    assert!(
        !wire.contains("InternalTitle")
            && !wire.contains("không đóng")
            && !wire.contains("event: error"),
        "{wire}"
    );
    let saved = state.chats.get(&id).unwrap().unwrap();
    assert_eq!(saved.messages[1].content, "X ");
    assert_eq!(saved.messages[2].content, format!("{signal}\n"));
    let store = crate::features::memory::Store::open(
        &state.config_path,
        &saved.folder,
        &MemoryConfig::default(),
    )
    .unwrap();
    assert_eq!(store.overview().unwrap().sessions[0].title, "InternalTitle");
    std::fs::remove_dir_all(root).unwrap();
}

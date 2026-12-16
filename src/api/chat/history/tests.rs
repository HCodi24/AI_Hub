use super::*;
use crate::app::RunningChat;

fn state() -> (AppState, String) {
    let root = std::env::temp_dir().join(format!("mutis-compact-api-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let state = AppState::new(crate::config::Config::seeded(), root.join("config.json"), root.join("chats"), None, 0);
    let id = uuid::Uuid::new_v4().to_string();
    let record: ChatRecord = serde_json::from_value(serde_json::json!({
        "id": id, "title": "t", "provider_id": "codex-cli", "model": "m", "folder": root.to_string_lossy(), "messages": [], "updated_at": 1
    })).unwrap();
    state.chats.save(&record).unwrap();
    (state, id)
}

#[tokio::test]
async fn compact_refuses_bad_ids_unknown_chats_and_running_chats() {
    let (state, id) = state();
    let status = |result: ApiResult<Json<CompactResponse>>| result.err().map(|e| e.status);
    assert_eq!(status(compact_chat(State(state.clone()), Path("not-a-uuid".into())).await), Some(StatusCode::BAD_REQUEST));
    assert_eq!(status(compact_chat(State(state.clone()), Path(uuid::Uuid::new_v4().to_string())).await), Some(StatusCode::NOT_FOUND));
    state.running.lock().await.insert(id.clone(), RunningChat { request_id: uuid::Uuid::new_v4(), cancel: tokio_util::sync::CancellationToken::new() });
    assert_eq!(status(compact_chat(State(state), Path(id)).await), Some(StatusCode::CONFLICT));
}

#[tokio::test]
async fn a_chat_without_codex_threads_compacts_nothing() {
    let (state, id) = state();
    let Json(result) = compact_chat(State(state), Path(id)).await.ok().unwrap();
    assert_eq!((result.compacted, result.failed.len()), (0, 0));
}

#[tokio::test]
async fn deleting_a_chat_removes_its_attachments_and_keeps_other_chats() {
    let (state, id) = state();
    let other = uuid::Uuid::new_v4().to_string();
    let other_record: ChatRecord = serde_json::from_value(serde_json::json!({
        "id": other, "title": "t", "provider_id": "codex-cli", "model": "m", "folder": "", "messages": [], "updated_at": 1
    }))
    .unwrap();
    state.chats.save(&other_record).unwrap();
    let root = crate::core::paths::data_dir(&state.config_path).unwrap();
    let attachments = root.join("attachments");
    let mine = attachments.join(&id);
    let theirs = attachments.join(&other);
    std::fs::create_dir_all(&mine).unwrap();
    std::fs::write(mine.join("photo.png"), b"x").unwrap();
    std::fs::create_dir_all(&theirs).unwrap();
    std::fs::write(theirs.join("photo.png"), b"y").unwrap();
    let status = delete_chat(State(state.clone()), Path(id.clone()), axum::extract::Query(DeleteQuery { keep_data: None })).await.unwrap();
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(!mine.exists(), "the deleted chat's attachments are gone");
    assert!(theirs.exists(), "another chat's attachments are untouched");
    assert!(attachments.exists(), "the attachments root is never removed");
    assert!(state.chats.get(&id).unwrap().is_none());
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn deleting_a_chat_without_attachments_still_returns_no_content() {
    let (state, id) = state();
    let root = crate::core::paths::data_dir(&state.config_path).unwrap();
    let status = delete_chat(State(state.clone()), Path(id.clone()), axum::extract::Query(DeleteQuery { keep_data: None })).await.unwrap();
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(state.chats.get(&id).unwrap().is_none());
    assert!(!root.join("attachments").join(&id).exists());
    let _ = std::fs::remove_dir_all(root);
}

#[tokio::test]
async fn deleting_a_chat_with_keep_data_keeps_token_history_and_attachments() {
    let (state, id) = state();
    let root = crate::core::paths::data_dir(&state.config_path).unwrap();
    let chats = root.join("chats");
    let attachments = root.join("attachments").join(&id);
    std::fs::create_dir_all(&attachments).unwrap();
    std::fs::write(attachments.join("photo.png"), b"x").unwrap();
    let worker_session = chats.join("worker-sessions").join(&id);
    std::fs::create_dir_all(&worker_session).unwrap();
    std::fs::write(worker_session.join("worker.json"), b"[]").unwrap();
    let mut record = state.chats.get(&id).unwrap().unwrap();
    record.messages.push(serde_json::from_value(serde_json::json!({
        "role": "assistant", "content": "reply", "model": "m", "logs": ["Token: vào 10, ra 5"]
    })).unwrap());
    state.chats.save(&record).unwrap();
    state.chats.record_token_usage(&record).unwrap().unwrap();
    let history = chats.join("token-usage").join(format!("{id}.jsonl"));
    assert!(history.exists());
    let status = delete_chat(
        State(state.clone()),
        Path(id.clone()),
        axum::extract::Query(DeleteQuery { keep_data: Some(true) }),
    )
    .await
    .unwrap();
    assert_eq!(status, StatusCode::NO_CONTENT);
    assert!(!chats.join(format!("{id}.json")).exists(), "the chat file is deleted");
    assert!(!worker_session.exists(), "worker sessions are deleted with the chat");
    assert!(state.chats.get(&id).unwrap().is_none());
    assert!(history.exists(), "token history is kept");
    assert!(attachments.join("photo.png").exists(), "attachments are kept");
    let _ = std::fs::remove_dir_all(root);
}

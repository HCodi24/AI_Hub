use crate::{
    api::{ApiError, ApiResult},
    app::AppState,
    chat::{self, ChatRecord},
};
use axum::{
    extract::{Path, State},
    http::StatusCode,
    Json,
};
use serde::Serialize;

fn check_chat_id(chat_id: &str, message: &'static str) -> ApiResult<()> {
    if !chat::valid_id(chat_id) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, message));
    }
    Ok(())
}

#[derive(Serialize)]
pub(crate) struct StopResponse {
    stopped: bool,
}

pub(crate) async fn stop_chat(
    State(state): State<AppState>,
    Path(chat_id): Path<String>,
) -> ApiResult<Json<StopResponse>> {
    check_chat_id(&chat_id, "chat_id phải là UUID hợp lệ")?;
    let running = state.running.lock().await;
    let stopped = if let Some(request) = running.get(&chat_id) {
        request.cancel.cancel();
        true
    } else {
        false
    };
    Ok(Json(StopResponse { stopped }))
}

#[derive(Serialize)]
pub(crate) struct CompactResponse {
    compacted: usize,
    failed: Vec<String>,
}

/// The "Nén ngữ cảnh" button: compacts every CLI thread of the chat (lead, workers, tester) and the saved sessions of the API worker. Never while the chat is running.
pub(crate) async fn compact_chat(
    State(state): State<AppState>,
    Path(chat_id): Path<String>,
) -> ApiResult<Json<CompactResponse>> {
    check_chat_id(&chat_id, "chat_id không hợp lệ")?;
    if state.running.lock().await.contains_key(&chat_id) {
        return Err(ApiError::new(StatusCode::CONFLICT, "Chat đang chạy; đợi xong rồi nén ngữ cảnh"));
    }
    let record = state
        .chats
        .get(&chat_id)
        .map_err(|error| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Không tìm thấy chat"))?;
    let (providers, settings, antigravity) = {
        let config = state.config.read().await;
        (config.providers.clone(), config.codex.clone(), config.antigravity.clone())
    };
    let mut threads: Vec<&String> = record
        .session_id
        .iter()
        .chain(&record.checker_session_id)
        .chain(record.worker_sessions.values())
        .collect();
    threads.sort();
    threads.dedup();
    let (mut compacted, mut failed) = (0, Vec::new());
    for provider in providers.iter().filter(|p| p.kind == "codex_cli") {
        let prefix = crate::providers::codex::session_prefix(&settings, provider, &record.folder);
        let ids: Vec<&str> = threads.iter().filter_map(|id| id.strip_prefix(prefix.as_str())).collect();
        if ids.is_empty() {
            continue;
        }
        let Some(executable) =
            crate::providers::cli_support::resolve_executable("codex", Some(&provider.executable))
        else {
            failed.push("Chưa tìm thấy Codex CLI trên máy".to_owned());
            continue;
        };
        let home = crate::providers::codex::home(&state.config_path, provider)
            .map_err(|error| ApiError::new(StatusCode::BAD_GATEWAY, error.to_string()))?;
        for id in ids {
            match crate::providers::codex::compact::compact_saved(
                &executable,
                &home,
                std::path::Path::new(&record.folder),
                id,
            )
            .await
            {
                Ok(()) => compacted += 1,
                Err(error) => failed.push(error.to_string()),
            }
        }
    }
    // Claude sessions (the lead): the same button, Claude's own `/compact`.
    for provider in providers.iter().filter(|p| p.kind == "claude_cli") {
        let (Ok(settings), Ok(home)) = (
            crate::providers::claude::environment::settings(),
            crate::providers::claude::environment::home(&state.config_path, provider),
        ) else {
            continue;
        };
        let prefix = crate::providers::claude::environment::session_prefix(&settings, provider, &record.folder);
        for id in threads.iter().filter_map(|id| id.strip_prefix(prefix.as_str())) {
            match crate::providers::claude_cli::compact_session(
                provider,
                &home,
                &record.folder,
                id,
                "",
                &tokio_util::sync::CancellationToken::new(),
            )
            .await
            {
                Ok(()) => compacted += 1,
                Err(error) => failed.push(error.to_string()),
            }
        }
    }
    // Antigravity conversations: agy's own `/compact`.
    for provider in providers.iter().filter(|p| p.kind == "antigravity_cli") {
        let prefix = crate::providers::antigravity_cli::session_prefix(provider, &record.folder, &antigravity);
        let Ok(home) = crate::providers::antigravity_cli::clean_home(&provider.id) else { continue };
        for id in threads.iter().filter_map(|id| id.strip_prefix(prefix.as_str())) {
            match crate::providers::antigravity_cli::compact_session(
                provider,
                &home,
                &record.folder,
                id,
                &tokio_util::sync::CancellationToken::new(),
            )
            .await
            {
                Ok(()) => compacted += 1,
                Err(error) => failed.push(error.to_string()),
            }
        }
    }
    // The API worker (DeepSeek) keeps its own saved sessions, one per worker slot: summarise the older part of each.
    let (worker, mutis, budget) = {
        let config = state.config.read().await;
        (crate::config::resolve_provider_id(&providers, &config.mutis.worker.provider_id).cloned().zip(Some(config.mutis.worker.model.clone())), config.mutis.clone(), config.api_thread_token_budget)
    };
    if let (Some((provider, model)), Ok(root)) = (worker, crate::chat::config_chat_dir(&state.config_path)) {
        let model = if model.trim().is_empty() { provider.models.first().cloned().unwrap_or_default() } else { model };
        let base = format!("{}{}:{}:{}", crate::providers::worker_session::PREFIX, chat_id, provider.id, model);
        for slot in 0..crate::providers::delegate::WORKER_SLOTS {
            let key = crate::providers::delegate::slot_key(&base, slot);
            match crate::providers::deepseek_agent::compact::compact_saved(&root, &key, &provider, &model, &mutis, budget).await {
                Ok(Some(_)) => compacted += 1,
                Ok(None) => {}
                Err(error) => failed.push(format!("Không nén được phiên worker: {error}")),
            }
        }
    }
    Ok(Json(CompactResponse { compacted, failed }))
}

#[derive(serde::Deserialize)]
pub(crate) struct ChatSearch {
    #[serde(default)]
    q: String,
}

#[derive(serde::Deserialize)]
pub(crate) struct UndoRequest {
    index: usize,
    /// The `after` tree the user saw, so a chat changed in the meantime is not undone by position alone.
    after: String,
}

/// The "Hoàn tác" button of one reply. Never while the chat is running.
pub(crate) async fn undo_changes(
    State(state): State<AppState>,
    Path(chat_id): Path<String>,
    Json(input): Json<UndoRequest>,
) -> ApiResult<Json<crate::features::changes::undo::Restored>> {
    check_chat_id(&chat_id, "chat_id không hợp lệ")?;
    // Held until the record is saved, so no run of this chat starts in between.
    let running = state.running.lock().await;
    if running.contains_key(&chat_id) {
        return Err(ApiError::new(StatusCode::CONFLICT, "Chat đang chạy; đợi xong rồi hoàn tác"));
    }
    let unreadable = || ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Không thể đọc lịch sử chat");
    let mut record = state
        .chats
        .get(&chat_id)
        .map_err(|error| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Không tìm thấy chat"))?;
    let folder = std::path::PathBuf::from(&record.folder);
    let message = record
        .messages
        .get_mut(input.index)
        .filter(|message| message.undo.as_ref().is_some_and(|undo| undo.after == input.after))
        .ok_or_else(|| ApiError::new(StatusCode::CONFLICT, "Lượt này không còn hoàn tác được; hãy mở lại chat"))?;
    let undo = message.undo.take().ok_or_else(unreadable)?;
    let report = crate::features::changes::undo::restore(&state.config_path, &folder, &undo)
        .await
        .map_err(|error| ApiError::new(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
    state
        .chats
        .save(&record)
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Không thể lưu lịch sử chat"))?;
    drop(running);
    Ok(Json(report))
}

pub(crate) async fn list_chats(
    State(state): State<AppState>,
    axum::extract::Query(search): axum::extract::Query<ChatSearch>,
) -> ApiResult<Json<Vec<chat::ChatSummary>>> {
    state.chats.search(&search.q).map(Json).map_err(|_| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Không thể liệt kê lịch sử chat",
        )
    })
}

pub(crate) async fn get_chat(
    State(state): State<AppState>,
    Path(chat_id): Path<String>,
) -> ApiResult<Json<ChatRecord>> {
    check_chat_id(&chat_id, "chat_id không hợp lệ")?;
    state
        .chats
        .get(&chat_id)
        .map_err(|error| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?
        .map(Json)
        .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Không tìm thấy chat"))
}

/// Read-only: the recorded token snapshots of one chat (latest 500), never creates or repairs files.
pub(crate) async fn token_history(
    State(state): State<AppState>,
    Path(chat_id): Path<String>,
) -> ApiResult<Json<Vec<crate::features::token_usage::TokenSnapshot>>> {
    check_chat_id(&chat_id, "chat_id không hợp lệ")?;
    state.chats.token_history(&chat_id).map(Json).map_err(|_| {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Không thể đọc lịch sử token của chat",
        )
    })
}

#[derive(serde::Deserialize)]
pub(crate) struct DeleteQuery {
    /// `true` keeps the chat's token history and attachments; the chat file and worker sessions are always removed.
    #[serde(default)]
    keep_data: Option<bool>,
}

pub(crate) async fn delete_chat(
    State(state): State<AppState>,
    Path(chat_id): Path<String>,
    axum::extract::Query(query): axum::extract::Query<DeleteQuery>,
) -> ApiResult<StatusCode> {
    check_chat_id(&chat_id, "chat_id không hợp lệ")?;
    let keep_data = query.keep_data.unwrap_or(false);
    {
        let running = state.running.lock().await;
        if let Some(request) = running.get(&chat_id) {
            request.cancel.cancel();
        }
    }
    // Both removals are attempted so a failure in one never leaves the other behind.
    let attachments = if keep_data {
        Ok(())
    } else {
        crate::api::attachments::remove_chat_attachments(&state, &chat_id).await
    };
    // Ignore whether the chat existed: deletion is idempotent.
    let chat = state
        .chats
        .delete(&chat_id, !keep_data)
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Không thể xoá chat"));
    attachments?;
    chat?;
    Ok(StatusCode::NO_CONTENT)
}

#[derive(serde::Deserialize)]
pub(crate) struct Approval {
    allow: bool,
}

/// The user's answer to a `permission_request` of a running chat.
pub(crate) async fn answer_approval(Path(id): Path<String>, Json(body): Json<Approval>) -> ApiResult<StatusCode> {
    if crate::providers::approvals::answer(&id, body.allow) {
        Ok(StatusCode::NO_CONTENT)
    } else {
        Err(ApiError::new(StatusCode::NOT_FOUND, "Không có yêu cầu nào đang chờ (đã trả lời hoặc hết hạn)"))
    }
}

#[cfg(test)]
mod tests;

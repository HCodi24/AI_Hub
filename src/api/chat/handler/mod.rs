mod delegate;
mod record;
mod resolve;
mod rules;
mod spacesift;
mod stream;

use self::delegate::{build_provider, select_delegate};
#[cfg(test)]
use self::record::avatar_source;
use self::record::save_and_register;
#[cfg(test)]
use self::resolve::should_remember_folder;
use self::resolve::{resolve_request, Resolved};
use self::rules::apply_rules;
#[cfg(test)]
use self::rules::{
    add_first_request_rules, add_first_request_rules_if, add_plan_rule, add_question_rules,
    attach_codegraph, attach_desktop,
};
use self::stream::start;
use super::skills;
use crate::{
    api::ApiResult,
    app::AppState,
    chat::ChatRequest,
    providers::{ProviderEvent, ProviderRequest},
};
use axum::{extract::State, response::Response, Json};
#[cfg(test)]
use serde_json::json;
use tokio::sync::mpsc;

pub(crate) async fn chat_handler(
    State(state): State<AppState>,
    Json(mut request): Json<ChatRequest>,
) -> ApiResult<Response> {
    let submitted = request.messages.last().map_or(0, |m| m.attachments.len());
    let Resolved {
        mutis_level,
        existing,
        dev_chat,
        folder,
        plain_chat,
        effort,
        provider_config,
        file_tools,
        agent,
        mcp,
        space_prompt,
    } = resolve_request(&state, &mut request).await?;
    let dev_preamble = dev_chat.then(|| crate::api::dev::dev_chat_preamble(&folder));
    let latest = &request
        .messages
        .last()
        .expect("validated user message")
        .content;
    // Older dev chats stored the preamble in the first user message.
    let user_content = dev_preamble
        .as_deref()
        .and_then(|preamble| latest.strip_prefix(preamble)?.strip_prefix("\n\n"))
        .unwrap_or(latest);
    let cad_turn = crate::features::addons::cad::internal(latest);
    let expanded_message =
        skills::expand_message(&state, user_content, &provider_config.kind, &request.model).await?;

    let mutis_config = state.config.read().await.mutis.clone();
    let (delegate_worker, delegate_checker, checker_note) = select_delegate(
        &state,
        mutis_level.is_some(),
        request.plan_id.is_some(),
        plain_chat,
        &mutis_config,
    )
    .await;
    // Codex compacts a thread past the budget by itself (providers/codex/compact.rs). Only a thread at twice the budget, where
    // compacting did not help, starts afresh; the main one is rebuilt from the recent conversation.
    let mut existing = existing;
    let token_budget = state.config.read().await.thread_token_budget.saturating_mul(2);
    let rotated = existing
        .as_mut()
        .map(|r| r.rotate_big_threads(token_budget))
        .unwrap_or_default();
    let provider = build_provider(
        &state,
        &provider_config.kind,
        &request.chat_id,
        &folder,
        existing.as_ref(),
        delegate_worker.as_ref(),
        &delegate_checker,
        &checker_note,
    )
    .await?;
    // A review may contain five originals plus one render. Only the submitted
    // files belong in history, which has a five-file limit per turn.
    let latest_message = request.messages.last_mut().expect("validated user message");
    let restored = latest_message.attachments.len().saturating_sub(submitted);
    let references: Vec<_> = latest_message.attachments.drain(..restored).collect();
    let (record, cancel, request_id) = save_and_register(
        &state,
        &request,
        existing,
        &provider_config,
        mutis_level.is_some(),
        &folder,
        plain_chat,
        dev_chat,
        file_tools,
        effort,
    )
    .await?;
    let (sse_sender, sse_receiver) = mpsc::channel::<axum::response::sse::Event>(32);
    let (provider_sender, provider_receiver) = mpsc::channel::<ProviderEvent>(32);
    let provider_cancel = cancel.clone();
    let mut memory_config = state.config.read().await.memory.clone();
    // Plan task workers neither read nor write the memory: the planner already got it, the main chat AI writes it.
    if request.plan_id.is_some() || plain_chat {
        memory_config.enabled = false;
    }
    let memory_context =
        crate::features::memory::memory_context(&state.config_path, &folder, &memory_config);
    let files_before = if plain_chat {
        Default::default()
    } else {
        crate::features::changes::snapshot(std::path::Path::new(&folder)).await
    };
    let may_write = !plain_chat && agent.unwrap_or(request.permission) != crate::chat::Permission::Read;
    let tree_before = if may_write {
        crate::features::changes::undo::capture(&state.config_path, std::path::Path::new(&folder)).await
    } else {
        None
    };
    let mut provider_request = ProviderRequest {
        provider: provider_config,
        model: request.model,
        folder,
        permission: agent.unwrap_or(request.permission),
        effort,
        messages: record
            .messages
            .iter()
            .take(record.messages.len().saturating_sub(1))
            // Failed/empty assistant turns would be rejected by chat APIs.
            .filter(|message| message.role != "assistant" || !message.content.trim().is_empty())
            .cloned()
            .map(|mut message| {
                if message.plan_id.is_some() || message.debate_id.is_some() {
                    message.plan_id = None;
                    message.debate_id = None;
                    message.logs.clear();
                    message.reasoning.clear();
                    message.diff.clear();
                    message.attachments.clear();
                }
                message
            })
            .collect(),
        system_rules: Vec::new(),
        session_id: record.session_id.clone(),
        mutis: mutis_config.clone(),
        mcp,
        write_scope: Vec::new(),
        checker_session_id: record.checker_session_id.clone(),
    };
    // Old screenshots and photos of other tabs must not compete with the active drawing.
    if cad_turn {
        if let Some((_, history)) = provider_request.messages.split_last_mut() {
            for message in history {
                message.attachments.retain(|f| !f.is_image());
            }
        }
    }
    let mut injected_skills = Vec::new();
    if let Some(expanded) = expanded_message {
        injected_skills = expanded.skills;
        if let Some(message) = provider_request.messages.last_mut() {
            message.content = expanded.content;
        }
    }
    if let Some(message) = provider_request.messages.last_mut() {
        message.attachments.splice(..0, references);
        if let Some((token, count, review)) = spacesift::photo_turn(message) {
            let save = || -> anyhow::Result<()> {
                let chat = uuid::Uuid::parse_str(&request.chat_id)?;
                let dir = crate::core::paths::data_dir(&state.config_path)?
                    .join("cad-sessions").join(chat.to_string());
                std::fs::create_dir_all(&dir)?;
                let suffix = if review { "review" } else { "photos" };
                crate::core::fs::write_atomic(&dir.join(format!("{token}.{suffix}")), &[u8::try_from(count)?], true)?;
                Ok(())
            };
            save().map_err(|_| crate::api::ApiError::new(axum::http::StatusCode::INTERNAL_SERVER_ERROR, "Không lưu được số ảnh gốc CAD"))?;
        }
        spacesift::inject(&mut message.content, &space_prompt, &provider_request.mcp);
        spacesift::guide_photos(message);
    }
    let docs_enabled = provider_request.mcp.iter().any(|server| server.name == crate::config::DOCS_SERVER);
    for message in &mut provider_request.messages {
        if docs_enabled && message.role == "user" {
            message.content += &crate::chat::document_prompt(&message.attachments);
        } else {
            message.attachments.retain(|file| !file.is_document());
        }
    }
    if let Some(preamble) = dev_preamble {
        if let Some(first) = provider_request
            .messages
            .iter_mut()
            .find(|message| message.role == "user")
        {
            if !first.content.starts_with(&preamble) {
                first.content = format!("{preamble}\n\n{}", first.content);
            }
        }
    }
    if memory_config.enabled {
        crate::features::memory::inject(&mut provider_request, &memory_context);
    }
    // Plan workers run unattended; interactive chat supports user decision cards on every turn.
    // The delegated worker decides which protocol Codex gets: exact edits for DeepSeek, goals and limits for any other model.
    rules::attach_webtest(&mut provider_request, &request.chat_id, &provider_sender).await;
    apply_rules(
        &mut provider_request,
        &provider_sender,
        &state,
        request.plan_id.is_some(),
        plain_chat,
        mutis_level.is_some(),
        &mutis_config,
        delegate_worker.is_some(),
        delegate_checker.is_some(),
    )
    .await;
    // Report server-injected CAD skills in Activity so users see them like self-loaded skills.
    if !injected_skills.is_empty() {
        let _ = provider_sender
            .send(ProviderEvent::text(
                "log",
                format!("Skill CAD: {}", injected_skills.join(", ")),
            ))
            .await;
    }
    // With a worker the delegate provider says its note itself.
    if let (None, Some(note)) = (&delegate_worker, &checker_note) {
        let _ = provider_sender.send(ProviderEvent::text("log", note.clone())).await;
    }
    Ok(start(
        state,
        provider,
        provider_request,
        record,
        cancel,
        provider_cancel,
        request_id,
        sse_sender,
        sse_receiver,
        provider_sender,
        provider_receiver,
        mutis_config,
        memory_config,
        files_before,
        tree_before,
        rotated,
        token_budget,
        request.chat_id,
        request.plan_id,
        request.task_id,
        request.task_kind,
    )
    .await)
}

#[cfg(test)]
mod tests;

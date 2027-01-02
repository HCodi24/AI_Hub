//! The "sample data" step: a hidden, one-off AI run (no chat, no session history) writes the entry for one source
//! file, the app bundles it, and only then saves it for that file.
use super::{failure, full_path, project_folder, run_build, saved_path, source_file, ApiResult, Saved, Source, MAX_ENTRY_BYTES};
use crate::{
    app::{AppState, JobGuard},
    chat::{self, ChatMessage},
    providers::{self, ProviderEvent, ProviderRequest},
};
use axum::{extract::State, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::Value;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

const RUN_TIMEOUT: Duration = Duration::from_secs(600);
const MAX_SOURCE_BYTES: usize = 60_000;
const MAX_ATTEMPTS: usize = 3;
const MAX_ERROR_BYTES: usize = 4_000;

#[derive(Deserialize)]
pub(crate) struct AuthorRequest {
    folder: String,
    file: String,
    #[serde(default)]
    provider_id: String,
    #[serde(default)]
    model: String,
}

fn prompt(folder: &str, file: &str, source: &str) -> String {
    format!(
        "You write the sample-data entry that the MutiS app bundles to preview ONE source file. Do not edit or create any file.\n\
         Project folder: {folder}\nSource file: {file}\n\n\
         Read the file below and whatever it imports as needed (props types, API modules and their schemas, the app shell `_app` or layout for global CSS, providers and wrappers). \
         Then reply with exactly one fenced `mutis-preview` block and nothing else. The block is a TSX entry:\n\
         - the first line is `// preview-for: {file}`;\n\
         - render into `#root` with `createRoot(document.getElementById(\"root\")!)`;\n\
         - import the real component and the project's global CSS; mirror the wrappers, providers, CSS variables and scope attribute the app shell adds (copy values that live in an inline style);\n\
         - pass realistic Vietnamese sample props; for components that read queries, create a `QueryClient` and `setQueryData` for every query key the screen reads so no network call is needed; wrap in a stub `RouterContext.Provider` (from `next/dist/shared/lib/router-context.shared-runtime`) when `next/router` is used;\n\
         - if the project is in a subfolder of the project folder, write that subfolder after the info string: ```mutis-preview apps/web.\n\n\
         --- {file} ---\n{source}"
    )
}

pub(super) fn fix_prompt(file: &str, build_error: &str) -> String {
    let error: String = build_error.chars().take(MAX_ERROR_BYTES).collect();
    format!(
        "The previous `mutis-preview` entry for `{file}` failed to bundle with esbuild:\n\
         ```\n{error}\n```\n\
         Fix the imports, types, or syntax and reply with ONLY one complete fenced `mutis-preview` block (starting with `// preview-for: {file}`)."
    )
}

pub(super) fn format_fix_prompt(file: &str) -> String {
    format!(
        "Your previous reply did not contain a valid fenced `mutis-preview` block for `{file}`.\n\
         Reply with ONLY one complete fenced block starting with ```mutis-preview (no explanation before or after), \
         with `// preview-for: {file}` on the first line and `createRoot(document.getElementById(\"root\")!)` rendering the component."
    )
}

fn looks_like_preview_entry(body: &str) -> bool {
    body.contains("// preview-for:") || (body.contains("createRoot") && body.contains("getElementById"))
}

fn reply_snippet(text: &str) -> Option<String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    let mut snippet: String = trimmed.chars().take(240).collect();
    if trimmed.chars().count() > 240 {
        snippet.push('…');
    }
    Some(snippet)
}

/// The first complete `mutis-preview` block of a reply: `(project subfolder, entry)`.
/// Falls back to a fenced `tsx`/`jsx`/`ts`/`js` block that clearly contains a preview entry (`// preview-for:` or `createRoot` + `getElementById`).
pub(super) fn find_entry(text: &str) -> Option<(String, String)> {
    const FALLBACK_LANGS: &[&str] = &["", "tsx", "jsx", "ts", "js", "typescript", "javascript"];
    let mut open: Option<(bool, String, Vec<&str>)> = None;
    let mut fallback: Option<(String, String)> = None;
    for line in text.lines() {
        let trimmed = line.trim_start_matches(' ');
        let indent = line.len() - trimmed.len();
        let Some(rest) = trimmed.strip_prefix("```").filter(|_| indent <= 3) else {
            if let Some((_, _, body)) = open.as_mut() {
                body.push(line);
            }
            continue;
        };
        match open.take() {
            Some((true, root, body)) if rest.trim().is_empty() => {
                let entry = body.join("\n").trim().to_owned();
                if !entry.is_empty() {
                    return Some((root, entry));
                }
            }
            Some((false, _, body)) if rest.trim().is_empty() => {
                let entry = body.join("\n").trim().to_owned();
                if fallback.is_none() && !entry.is_empty() && looks_like_preview_entry(&entry) {
                    fallback = Some((String::new(), entry));
                }
            }
            Some((is_primary, root, mut body)) => {
                body.push(line);
                open = Some((is_primary, root, body));
            }
            None => {
                let info = rest.trim();
                if info == "mutis-preview" || info.starts_with("mutis-preview ") {
                    open = Some((true, info["mutis-preview".len()..].trim().to_owned(), Vec::new()));
                } else {
                    let lang = info.split_whitespace().next().unwrap_or("").to_ascii_lowercase();
                    if FALLBACK_LANGS.contains(&lang.as_str()) {
                        open = Some((false, String::new(), Vec::new()));
                    }
                }
            }
        }
    }
    fallback
}

/// The source to run: the chat's own source, or the MutiS lead when the chat is at the MutiS source.
async fn pick_source(state: &AppState, provider_id: &str, model: &str) -> ApiResult<(crate::config::ProviderConfig, String, chat::Effort)> {
    if provider_id == "mutis" {
        let lead = crate::mutis::resolve_lead(state)
            .await
            .ok_or_else(|| failure(StatusCode::BAD_REQUEST, "MutiS chưa có Lead đang kết nối: vào Cài đặt › MutiS để chọn nguồn cho Lead"))?;
        return Ok((lead.provider, lead.model, chat::parse_effort(&lead.effort).unwrap_or_default()));
    }
    let config = state.config.read().await;
    let provider = crate::config::resolve_provider_id(&config.providers, provider_id)
        .ok_or_else(|| failure(StatusCode::BAD_REQUEST, "Hãy chọn nguồn AI cho chat trước"))?
        .clone();
    let model = if model.trim().is_empty() { provider.models.first().cloned().unwrap_or_default() } else { model.to_owned() };
    Ok((provider, model, chat::Effort::Default))
}

async fn run_ai_turn(
    runner: &dyn providers::Provider,
    provider_request: ProviderRequest,
    cancel: CancellationToken,
) -> (String, Option<String>) {
    let (sender, mut receiver) = mpsc::channel::<ProviderEvent>(64);
    let run_cancel = cancel.clone();
    let run_future = runner.run(provider_request, sender.clone(), run_cancel);
    let collect_future = async {
        let (mut text, mut error) = (String::new(), None);
        while let Some(event) = receiver.recv().await {
            let value = event.data["text"].as_str().unwrap_or_default();
            match event.name {
                "delta" => text.push_str(value),
                "error" => error = Some(value.to_owned()),
                _ => {}
            }
        }
        (text, error)
    };
    let (run_res, (text, mut error)) = tokio::join!(
        async {
            if let Err(err) = run_future.await {
                let _ = sender.send(ProviderEvent::text("error", err.to_string())).await;
            }
            drop(sender);
        },
        collect_future
    );
    let _ = run_res;
    if error.is_none() && cancel.is_cancelled() {
        error = Some("Đã dừng viết dữ liệu mẫu".into());
    }
    (text, error)
}

pub(crate) async fn author(State(state): State<AppState>, Json(request): Json<AuthorRequest>) -> ApiResult<Json<Value>> {
    let folder = project_folder(&request.folder)?;
    let file = source_file(&folder, &request.file)?;
    let source = std::fs::read_to_string(&file).map_err(|_| failure(StatusCode::NOT_FOUND, "Không tìm thấy file nguồn"))?;
    let source: String = source.chars().take(MAX_SOURCE_BYTES).collect();
    let (provider, model, effort) = pick_source(&state, &request.provider_id, &request.model).await?;
    let runner = providers::for_kind(&provider.kind).map_err(|error| failure(StatusCode::BAD_REQUEST, error.to_string()))?;
    let mutis = state.config.read().await.mutis.clone();
    let folder_text = folder.to_string_lossy().into_owned();
    let file_text = request.file.trim().to_owned();

    let mut first = ChatMessage::assistant("", String::new());
    first.role = "user".into();
    first.content = prompt(&folder_text, &file_text, &source);
    let mut messages = vec![first];

    let _job = JobGuard::new(state.active_jobs.clone());
    let cancel = CancellationToken::new();
    // Dropping this handler (the client gave up or aborted) stops the AI run too.
    let _stop = cancel.clone().drop_guard();

    let loop_future = async {
        for attempt in 1..=MAX_ATTEMPTS {
            let provider_request = ProviderRequest {
                provider: provider.clone(),
                model: model.clone(),
                folder: folder_text.clone(),
                // The run only reads: nothing is edited, and it never appears in a chat.
                permission: chat::Permission::Read,
                effort,
                messages: messages.clone(),
                system_rules: Vec::new(),
                session_id: None,
                mutis: mutis.clone(),
                mcp: Vec::new(),
                write_scope: Vec::new(),
                checker_session_id: None,
            };
            let (text, error) = run_ai_turn(runner.as_ref(), provider_request, cancel.clone()).await;
            if let Some(err) = error {
                return Err(failure(StatusCode::BAD_GATEWAY, err));
            }
            let Some((root, entry)) = find_entry(&text).filter(|(_, entry)| entry.len() <= MAX_ENTRY_BYTES) else {
                if attempt < MAX_ATTEMPTS {
                    messages.push(ChatMessage::assistant("", if text.trim().is_empty() { "(empty reply)".into() } else { text }));
                    let mut retry = ChatMessage::assistant("", String::new());
                    retry.role = "user".into();
                    retry.content = format_fix_prompt(&file_text);
                    messages.push(retry);
                    continue;
                }
                let reason = match reply_snippet(&text) {
                    Some(snippet) => format!("AI không trả về khối mutis-preview hợp lệ.\nPhản hồi AI: {snippet}"),
                    None => "AI không trả về khối mutis-preview hợp lệ (phản hồi trống)".into(),
                };
                return Err(failure(StatusCode::BAD_GATEWAY, reason));
            };

            let root_opt = (!root.is_empty())
                .then_some(root)
                .or_else(|| super::project_rel_for_file(&folder, &file));
            match run_build(&state, &request.folder, root_opt.as_deref(), Source::Entry(&entry)).await {
                Ok(built) => {
                    // Only an entry that bundles is kept for the file.
                    let path = saved_path(&state, &folder, &full_path(&folder, root_opt.as_deref(), &file_text))?;
                    if let Ok(body) = serde_json::to_vec(&Saved { entry, root: root_opt }) {
                        let _ = tokio::fs::create_dir_all(path.parent().unwrap_or(&path)).await;
                        let _ = crate::core::fs::write_atomic(&path, &body, false);
                    }
                    return Ok(built);
                }
                Err(build_error) if build_error.status == StatusCode::UNPROCESSABLE_ENTITY && attempt < MAX_ATTEMPTS => {
                    messages.push(ChatMessage::assistant("", text));
                    let mut retry = ChatMessage::assistant("", String::new());
                    retry.role = "user".into();
                    retry.content = fix_prompt(&file_text, &build_error.message);
                    messages.push(retry);
                }
                Err(build_error) => return Err(build_error),
            }
        }
        Err(failure(StatusCode::UNPROCESSABLE_ENTITY, "Đóng gói giao diện thất bại sau nhiều lần thử"))
    };

    tokio::time::timeout(RUN_TIMEOUT, loop_future)
        .await
        .map_err(|_| failure(StatusCode::GATEWAY_TIMEOUT, "AI viết dữ liệu mẫu quá lâu, đã dừng"))?
}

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

/// The first complete `mutis-preview` block of a reply: `(project subfolder, entry)`.
pub(super) fn find_entry(text: &str) -> Option<(String, String)> {
    let mut open: Option<(String, Vec<&str>)> = None;
    for line in text.lines() {
        let trimmed = line.trim_start_matches(' ');
        let indent = line.len() - trimmed.len();
        let Some(rest) = trimmed.strip_prefix("```").filter(|_| indent <= 3) else {
            if let Some((_, body)) = open.as_mut() {
                body.push(line);
            }
            continue;
        };
        match open.take() {
            Some((root, body)) if rest.trim().is_empty() => {
                let entry = body.join("\n").trim().to_owned();
                return (!entry.is_empty()).then_some((root, entry));
            }
            Some((root, mut body)) => {
                body.push(line);
                open = Some((root, body));
            }
            None => {
                let info = rest.trim();
                if info == "mutis-preview" || info.starts_with("mutis-preview ") {
                    open = Some((info["mutis-preview".len()..].trim().to_owned(), Vec::new()));
                }
            }
        }
    }
    None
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

    let mut message = ChatMessage::assistant("", String::new());
    message.role = "user".into();
    message.content = prompt(&folder_text, &file_text, &source);
    let provider_request = ProviderRequest {
        provider,
        model,
        folder: folder_text.clone(),
        // The run only reads: nothing is edited, and it never appears in a chat.
        permission: chat::Permission::Read,
        effort,
        messages: vec![message],
        session_id: None,
        mutis,
        mcp: Vec::new(),
        write_scope: Vec::new(),
        checker_session_id: None,
    };

    let _job = JobGuard::new(state.active_jobs.clone());
    let cancel = CancellationToken::new();
    // Dropping this handler (the client gave up) stops the AI run too.
    let _stop = cancel.clone().drop_guard();
    let (sender, mut receiver) = mpsc::channel::<ProviderEvent>(64);
    let run_cancel = cancel.clone();
    tokio::spawn(async move {
        if let Err(error) = runner.run(provider_request, sender.clone(), run_cancel).await {
            let _ = sender.send(ProviderEvent::text("error", error.to_string())).await;
        }
    });
    let collect = async {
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
    let (text, error) = tokio::time::timeout(RUN_TIMEOUT, collect)
        .await
        .map_err(|_| failure(StatusCode::GATEWAY_TIMEOUT, "AI viết dữ liệu mẫu quá lâu, đã dừng"))?;
    let Some((root, entry)) = find_entry(&text).filter(|(_, entry)| entry.len() <= MAX_ENTRY_BYTES) else {
        let reason = error.unwrap_or_else(|| "AI không trả về khối mutis-preview hợp lệ".into());
        return Err(failure(StatusCode::BAD_GATEWAY, reason));
    };

    let root = (!root.is_empty()).then_some(root);
    let built = run_build(&state, &request.folder, root.as_deref(), Source::Entry(&entry)).await?;
    // Only an entry that bundles is kept for the file.
    let path = saved_path(&state, &folder, &full_path(&folder, root.as_deref(), &file_text))?;
    if let Ok(body) = serde_json::to_vec(&Saved { entry, root }) {
        let _ = tokio::fs::create_dir_all(path.parent().unwrap_or(&path)).await;
        let _ = crate::core::fs::write_atomic(&path, &body, false);
    }
    Ok(built)
}

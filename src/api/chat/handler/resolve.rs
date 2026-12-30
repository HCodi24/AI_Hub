use super::super::request;
use crate::{
    api::{ApiError, ApiResult},
    app::AppState,
    chat::{self, ChatRequest},
    config::{McpServerConfig, ProviderConfig, DOCS_SERVER},
};
use axum::http::StatusCode;

/// The `provider_id` of the "MutiS" source: the server picks the lead model, so the request does not say which one runs.
const MUTIS_SOURCE: &str = "mutis";

pub(super) fn should_remember_folder(current: &str, folder: &str, plain_chat: bool, dev_chat: bool) -> bool {
    !plain_chat && !dev_chat && current != folder
}

pub(super) struct Resolved {
    pub(super) mutis_level: Option<String>,
    pub(super) existing: Option<chat::ChatRecord>,
    pub(super) dev_chat: bool,
    pub(super) folder: String,
    pub(super) plain_chat: bool,
    pub(super) effort: chat::Effort,
    pub(super) provider_config: ProviderConfig,
    pub(super) file_tools: chat::FileTools,
    pub(super) agent: Option<chat::Permission>,
    pub(super) mcp: Vec<McpServerConfig>,
    pub(super) space_prompt: String,
}

pub(super) async fn resolve_request(
    state: &AppState,
    request: &mut ChatRequest,
) -> ApiResult<Resolved> {
    if !chat::valid_id(&request.chat_id) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "chat_id phải là UUID hợp lệ",
        ));
    }
    // A chat at the MutiS source runs on the lead role's source; only such a chat is a MutiS chat (delegation, rules, role label).
    // `mutis_level` marks a MutiS chat; `request.effort` becomes the lead's own.
    let mutis_level = if request.provider_id == MUTIS_SOURCE {
        let lead = crate::mutis::resolve_lead(state)
            .await
            .ok_or_else(|| {
                ApiError::new(
                    StatusCode::BAD_REQUEST,
                    "MutiS chưa có Lead đang kết nối: vào Cài đặt › MutiS để chọn nguồn cho Lead",
                )
            })?;
        request.file_tools = chat::file_tools_for(&lead.provider, request.permission);
        request.provider_id = lead.provider.id;
        request.model = lead.model;
        request.effort = Some(lead.effort);
        Some("mutis".into())
    } else {
        None
    };
    let existing = state
        .chats
        .get(&request.chat_id)
        .map_err(|error| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, error.to_string()))?;
    let dev_chat = request.dev_chat || existing.as_ref().is_some_and(|chat| chat.dev_chat);
    let folder = request::resolve_folder(state, request, dev_chat)?;
    let plain_chat = !dev_chat && request.folder.trim().is_empty();
    let current_folder = state.config.read().await.default_folder.clone();
    if should_remember_folder(&current_folder, &folder, plain_chat, dev_chat) {
        let mut config = state.config.write().await;
        if config.default_folder != folder {
            config.default_folder = folder.clone();
            if let Err(error) = crate::config::save(&state.config_path, &config) {
                eprintln!("Không lưu được thư mục làm việc gần đây: {error}");
            }
        }
    }
    let effort = request::check_request(request)?;
    let (mut provider_config, mut mcp) = {
        let config = state.config.read().await;
        // Old chats may still point at the removed "DeepSeek làm việc" source: resolve it to the Deploy source.
        let provider = crate::config::resolve_provider_id(&config.providers, &request.provider_id)
            .cloned()
            .ok_or_else(|| ApiError::new(StatusCode::NOT_FOUND, "Không tìm thấy nhà cung cấp"))?;
        // scope() removes disabled SpaceSift and can tell the model that no depth is available.
        let mcp = config.mcp_servers.iter()
            .filter(|server| server.enabled || server.name == crate::config::SPACE_SERVER)
            .cloned().collect::<Vec<_>>();
        (provider, mcp)
    };
    let latest = request.messages.last().expect("validated user message");
    let chosen = crate::core::rule::cad::tool_choice(
        request.messages.iter().rev().filter(|message| message.role == "user").map(|message| message.content.as_str()),
    );
    crate::core::rule::cad::select_servers(&mut mcp, chosen);
    if mcp.iter().any(|server| server.name == "solidcraft") {
        crate::config::connect_solidcraft(&mut mcp, crate::config::solidcraft_window_open());
    }
    if latest.attachments.iter().any(chat::ChatAttachment::is_document)
        && !mcp.iter().any(|server| server.name == DOCS_SERVER)
    {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, crate::api::attachments::DOCSIFT_DISABLED));
    }
    for message in &mut request.messages {
        message.attachments = crate::api::attachments::resolve_message_attachments(
            state, &request.chat_id, &message.attachments,
        )?;
    }
    super::spacesift::prepare_cad_images(request);
    let mut space_prompt = super::spacesift::scope(&mut mcp, request, &provider_config.kind);
    if request.cad_space.as_deref() == Some("auto") {
        if let Some(index) = mcp.iter().position(|s| s.name == crate::config::SPACE_SERVER) {
            let server = mcp.remove(index);
            space_prompt = super::spacesift::preflight(&server, &request.chat_id, &folder).await;
        }
    }
    let has_space = mcp.iter().any(|s| s.name == crate::config::SPACE_SERVER);
    let docs_files: Vec<_> = request.messages.iter().filter(|message| message.role == "user")
        .flat_map(|message| &message.attachments).filter(|file| file.is_document()).collect();
    let mut has_docs = false;
    if let Some(mut docs) = crate::config::docs_server(&mcp, &folder).filter(|_| !docs_files.is_empty()) {
        // Each attached file is allowed by itself, so a linked document does not open the folder around it.
        for file in &docs_files {
            crate::config::add_docs_root(&mut docs, std::path::Path::new(&file.path)).map_err(|_| {
                ApiError::new(StatusCode::BAD_REQUEST, "Không thể cho docsift đọc file tài liệu đính kèm")
            })?;
        }
        mcp.retain(|server| server.name != DOCS_SERVER);
        mcp.push(docs);
        has_docs = true;
    }
    // File tools = agent mode of the SAME source; Full also grants API-key sources run_command.
    let file_tools = if plain_chat {
        chat::FileTools::None
    } else {
        request.file_tools
    };
    let agent = chat::agent_permission(&provider_config, file_tools, request.permission)
        .map_err(|message| ApiError::new(StatusCode::BAD_REQUEST, message))?;
    if provider_config.kind == "anthropic" {
        // Anthropic keeps its provider kind; the request-local flag tells it to enter the file-tool loop.
        provider_config.agent_capable = agent.is_some();
    } else if agent.is_some() {
        provider_config.kind = "deepseek_agent".into();
    } else if provider_config.kind == "openai_compat"
        && !mcp.is_empty()
        && (has_docs || has_space || request.messages.last().is_none_or(|message| {
            !message.attachments.iter().any(chat::ChatAttachment::is_image)
        }))
    {
        // MCP servers enabled in the app: this key-based source runs the tool loop (MCP tools only, no file tools).
        // A picture on its own used to run without tools. Grant just its reader.
        if has_space && !has_docs {
            mcp.retain(|s| s.name == crate::config::SPACE_SERVER);
        }
        provider_config.kind = "mcp_agent".into();
    }
    Ok(Resolved {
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
    })
}

use crate::{
    app::AppState,
    config::MutisConfig,
    providers::{self, ProviderEvent, ProviderRequest},
};
use tokio::sync::mpsc;

fn is_cli_provider(request: &ProviderRequest) -> bool {
    matches!(request.provider.kind.as_str(), "codex_cli" | "claude_cli" | "antigravity_cli")
}

/// First user message of the conversation gets the fixed rules in front of it. Before that the app builds or syncs
/// the project's CodeGraph index; problems go to the chat's activity log through `events`.
#[cfg(test)]
pub(super) async fn add_first_request_rules(request: &mut ProviderRequest, events: &mpsc::Sender<ProviderEvent>) {
    add_first_request_rules_if(request, events, true, false).await;
}

/// `app_rules` off (MutiS lead switch): the first message is left as it is.
pub(super) async fn add_first_request_rules_if(request: &mut ProviderRequest, events: &mpsc::Sender<ProviderEvent>, app_rules: bool, skip_guides: bool) {
    if !app_rules || !is_cli_provider(request) || request.messages.iter().filter(|m| m.role == "user").count() != 1 {
        return;
    }
    let prepared = crate::features::extensions::prepare(std::path::Path::new(&request.folder)).await;
    for note in prepared.notes {
        let _ = providers::emit_text(events, "log", note).await;
    }
    if let Some(message) = request.messages.iter_mut().find(|m| m.role == "user") {
        let guides = if skip_guides { format!("\n{}", crate::core::rule::project_guides::RULE) } else { String::new() };
        message.content = format!(
            "{}{guides}\n\n{}",
            crate::core::rule::first_request_rules(prepared.indexed, prepared.synced),
            message.content
        );
    }
}

/// Gives the AI CodeGraph's MCP server (every turn, so a resumed session keeps the tool) once the project has an index.
pub(super) fn attach_codegraph(request: &mut ProviderRequest) {
    let indexed = std::path::Path::new(&request.folder).join(".codegraph/codegraph.db").is_file();
    if is_cli_provider(request) && indexed && !request.mcp.iter().any(|server| server.name == "codegraph") {
        request.mcp.push(crate::config::McpServerConfig {
            name: "codegraph".into(),
            command: "codegraph".into(),
            args: vec!["serve".into(), "--mcp".into()],
            env: Default::default(),
            enabled: true,
        });
    }
}

pub(super) fn attach_desktop(request: &mut ProviderRequest) {
    if !cfg!(windows)
        || !is_cli_provider(request)
        || request.mcp.iter().any(|server| server.name == "desktop")
        || !request
            .messages
            .iter()
            .any(|message| message.role == "user" && message.content.contains("/desktop-test"))
    {
        return;
    }
    let Ok(command) = std::env::current_exe() else {
        return;
    };
    request.mcp.push(crate::config::McpServerConfig {
        name: "desktop".into(),
        command: command.to_string_lossy().into_owned(),
        args: vec!["desktop".into(), "mcp".into()],
        env: Default::default(),
        enabled: true,
    });
}

/// A `/web-test` chat gets Playwright MCP on its own hidden browser; a browser that cannot start is said in the activity log.
pub(super) async fn attach_webtest(request: &mut ProviderRequest, chat_id: &str, events: &mpsc::Sender<ProviderEvent>) {
    use crate::features::webtest;
    if !is_cli_provider(request)
        || request.mcp.iter().any(|server| server.name == webtest::SERVER)
        || !request.messages.iter().any(|message| message.role == "user" && message.content.contains("/web-test"))
    {
        return;
    }
    match webtest::ensure(chat_id).await {
        Ok(port) => request.mcp.push(webtest::server(port)),
        Err(error) => {
            let _ = crate::providers::emit_text(events, "log", format!("Cảnh báo: {error}")).await;
        }
    }
}

/// Every turn except the app's own CAD prompts. A plain `openai_compat` turn runs no tools, so only MSCAD is offered.
pub(super) fn add_draw_rule(request: &mut ProviderRequest, servers: &[crate::config::McpServerConfig]) {
    let external: &[_] = if request.provider.kind == "openai_compat" { &[] } else { servers };
    let Some(message) = request.messages.iter_mut().rev().find(|m| m.role == "user") else { return };
    if !crate::features::addons::cad::internal(message.content.trim_start()) {
        message.content = format!("{}\n\n{}", crate::core::rule::cad::draw_rule(external), message.content);
    }
}

pub(super) fn add_question_rules(request: &mut ProviderRequest) {
    if let Some(message) = request.messages.iter_mut().rev().find(|m| m.role == "user") {
        message.content = format!(
            "{}\n\n{}",
            crate::core::rule::chat_questions::RULE,
            message.content
        );
    }
}

/// Every turn of a single-model chat, API or CLI: the reply opens with the task list the app draws as a board.
/// MutiS replies already have the worker board.
pub(super) fn add_task_rule(request: &mut ProviderRequest) {
    if let Some(message) = request.messages.iter_mut().rev().find(|m| m.role == "user") {
        message.content = format!("{}\n\n{}", crate::core::rule::task_list::RULE, message.content);
    }
}

/// Every turn with a CAD server attached. A plain `openai_compat` turn runs no tools, so it gets no rule.
pub(super) fn add_cad_rule(request: &mut ProviderRequest) {
    if request.provider.kind == "openai_compat" {
        return;
    }
    let Some(rule) = crate::core::rule::cad::rule(&request.mcp) else { return };
    if let Some(message) = request.messages.iter_mut().rev().find(|m| m.role == "user") {
        message.content = format!("{rule}\n\n{}", message.content);
    }
}

/// Every turn, since a plan is agreed mid-chat and compaction can drop earlier text. `openai_compat` cannot read or write files.
pub(super) fn add_plan_rule(request: &mut ProviderRequest) {
    if request.provider.kind == "openai_compat" {
        return;
    }
    if let Some(message) = request.messages.iter_mut().rev().find(|m| m.role == "user") {
        message.content = format!("{}\n\n{}", crate::core::rule::plan_files::RULE, message.content);
    }
}

/// Every turn, while the setting is on.
pub(super) fn add_diagram_rule(request: &mut ProviderRequest) {
    if let Some(message) = request.messages.iter_mut().rev().find(|m| m.role == "user") {
        message.content = format!("{}\n\n{}", crate::core::rule::diagrams::RULE, message.content);
    }
}

#[allow(clippy::too_many_arguments)]
pub(super) async fn apply_rules(
    provider_request: &mut ProviderRequest,
    provider_sender: &mpsc::Sender<ProviderEvent>,
    state: &AppState,
    is_plan_task: bool,
    plain_chat: bool,
    is_mutis: bool,
    mutis_config: &MutisConfig,
    has_worker: bool,
    has_delegate_checker: bool,
) {
    if !is_plan_task {
        // First, while an internal CAD prompt still starts the message.
        add_draw_rule(provider_request, &state.config.read().await.mcp_servers);
        add_question_rules(provider_request);
        add_cad_rule(provider_request);
        // A plain chat has no project folder to keep plans in.
        if !plain_chat {
            add_plan_rule(provider_request);
        }
        if state.config.read().await.chat_diagrams {
            add_diagram_rule(provider_request);
        }
        if !is_mutis {
            add_task_rule(provider_request);
        }
        if is_mutis {
            let rule = crate::core::rule::mutis_delegation::for_chat(
                is_mutis,
                provider_request
                    .mcp
                    .iter()
                    .any(|server| {
                        !plain_chat
                            && server.enabled
                            && (server.name.contains("delegate") || server.name.contains("deepseek"))
                    }),
                has_worker,
            );
            if !rule.is_empty() {
                let rule = if has_delegate_checker {
                    format!("{rule}\n{}", crate::core::rule::mutis_checker::NOTE)
                } else {
                    rule.to_owned()
                };
                if let Some(message) = provider_request
                    .messages
                    .iter_mut()
                    .rev()
                    .find(|m| m.role == "user")
                {
                    message.content = format!("{rule}\n\n{}", message.content);
                }
            }
        }
    }
    // A source that starts without its own session only gets a written copy of the earlier chat: say so, since it cannot see what others ran.
    let others = provider_request.messages.iter().any(|m| {
        m.role == "assistant"
            && !m.provider.is_empty()
            && m.provider != provider_request.provider.kind
    });
    if provider_request.session_id.is_none()
        && others
        && provider_request.provider.kind.ends_with("_cli")
    {
        let _ = providers::emit_text(
            provider_sender,
            "log",
            format!(
                "Chuyển sang {}: AI này chỉ nhận bản chép hội thoại và danh sách file đã đổi, không thấy lệnh hay công cụ nguồn trước đã chạy.",
                provider_request.provider.name
            ),
        )
        .await;
    }
    // Plan task workers cannot stop to ask the user, so they skip the first-request rules.
    let skip_guides = if !is_plan_task && !plain_chat {
        let config = state.config.read().await;
        config
            .codegraph_enabled
            .then(|| match provider_request.provider.kind.as_str() {
                "codex_cli" => !config.codex.project_instructions,
                "claude_cli" => !config.claude.project_instructions,
                "antigravity_cli" => !config.antigravity.project_instructions,
                _ => false,
            })
    } else {
        None
    };
    if let Some(skip_guides) = skip_guides {
        add_first_request_rules_if(
            provider_request,
            provider_sender,
            !is_mutis || mutis_config.lead_app_rules,
            skip_guides,
        )
        .await;
        attach_codegraph(provider_request);
    }
    attach_desktop(provider_request);
    // The user's own rules for the MutiS lead go in front of the first message, after the app's.
    if is_mutis && !is_plan_task && !plain_chat && !mutis_config.lead_rules.trim().is_empty()
        && provider_request.messages.iter().filter(|m| m.role == "user").count() == 1
    {
        if let Some(message) = provider_request.messages.iter_mut().find(|m| m.role == "user") {
            message.content = format!(
                "Rules from the user:\n{}\n\n{}",
                mutis_config.lead_rules.trim(),
                message.content
            );
        }
    }
}

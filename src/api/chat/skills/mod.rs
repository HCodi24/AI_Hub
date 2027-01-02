use crate::{
    api::{ApiError, ApiResult},
    app::AppState,
    features::addons,
};
use axum::http::StatusCode;

fn slash_command(content: &str) -> Option<&str> {
    content
        .trim_start()
        .strip_prefix('/')?
        .split(char::is_whitespace)
        .next()
}

fn skill_context(name: &str, directory: Option<&std::path::Path>, content: &str) -> String {
    let resources = directory
        .map(|directory| format!(" Tài nguyên đi kèm nằm trong «{}».", directory.display()))
        .unwrap_or_default();
    format!(
        "Skill MutiS «/{name}» được chọn cho yêu cầu này.{resources} Hãy dùng công cụ và quyền hiện có của phiên chat.\n\n<mutis-skill>\n{content}\n</mutis-skill>"
    )
}

/// Skill chips placed inside the text (`... với /desktop-test ...`): `/name` words, minus trailing punctuation.
fn inline_skill_names(content: &str) -> Vec<String> {
    let mut names: Vec<String> = Vec::new();
    for word in content.split_whitespace() {
        let Some(name) = word.strip_prefix('/') else { continue };
        let name = name.trim_end_matches(|c: char| ",.;:!?)\"'".contains(c));
        if addons::valid_skill_name(name) && !names.iter().any(|known| known == name) {
            names.push(name.to_owned());
        }
    }
    names
}

pub(super) struct ExpandedMessage {
    pub(super) content: String,
    pub(super) skills: Vec<String>,
}

/// Work from the raw user message, before any chat rules or memory are added.
pub(super) async fn expand_message(
    state: &AppState,
    content: &str,
    provider_kind: &str,
    model: &str,
) -> ApiResult<Option<ExpandedMessage>> {
    let cli = matches!(provider_kind, "claude_cli" | "codex_cli" | "antigravity_cli");
    if addons::cad::internal(content) {
        let path = state.config_path.clone();
        let prompt = content.to_owned();
        let limit = state.config.read().await.cad_prompt_limits.get(model).copied();
        return tokio::task::spawn_blocking(move || addons::cad::expand(&path, &prompt, limit, cli))
            .await
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Không đọc được skill CAD"))?
            .map(|expanded| Some(ExpandedMessage {
                content: expanded.prompt,
                skills: expanded.skills,
            }))
            .map_err(|e| ApiError::new(StatusCode::BAD_REQUEST, e.to_string()));
    }
    let leading = slash_command(content).is_some();
    let names = match slash_command(content) {
        Some(name) if addons::valid_skill_name(name) => vec![name.to_owned()],
        Some(_) => return Ok(None),
        None => inline_skill_names(content),
    };
    if names.is_empty() && !cli {
        return Ok(None);
    }
    let providers = if names.is_empty() {
        Vec::new()
    } else {
        state.config.read().await.providers.clone()
    };
    let config_path = state.config_path.clone();
    let context = tokio::task::spawn_blocking(move || -> anyhow::Result<String> {
        // A `/word` in the text that is no installed skill (a path, say) is just text.
        for name in &names {
            if let Some(skill) = addons::load_skill(&config_path, &providers, name)? {
                return Ok(skill_context(name, skill.directory.as_deref(), &skill.content));
            }
        }
        if leading || !cli {
            return Ok(String::new());
        }
        let catalogues = [addons::builtin_skill_catalogue(&config_path), addons::shared_skill_catalogue(&config_path)];
        Ok(catalogues.into_iter().filter(|text| !text.is_empty()).collect::<Vec<_>>().join("

"))
    })
    .await
    .map_err(|error| {
        eprintln!("Could not read skill: {error}");
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Không đọc được skill của MutiS",
        )
    })?
    .map_err(|error| ApiError::new(StatusCode::BAD_REQUEST, format!("{error:#}")))?;
    Ok((!context.is_empty()).then(|| ExpandedMessage {
        content: format!("{context}\n\nYêu cầu của người dùng\n{content}"),
        skills: Vec::new(),
    }))
}

#[cfg(test)]
mod tests;

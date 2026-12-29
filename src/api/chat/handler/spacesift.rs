use crate::providers::mcp::McpClient;
use crate::{
    chat::{ChatAttachment, ChatMessage, ChatRequest},
    config::{McpServerConfig, SPACE_SERVER},
};
use serde_json::{json, Value};
use std::path::Path;
use std::{collections::VecDeque, time::Duration};
use tokio::sync::Mutex;

// Only summaries are retained. Every request must first resolve its own grants.
static CACHE: Mutex<VecDeque<([u8; 32], Value)>> = Mutex::const_new(VecDeque::new());

async fn summary(
    server: &McpServerConfig,
    chat: &str,
    folder: &str,
    id: &str,
    path: &str,
) -> Option<Value> {
    use ring::digest::{Context, SHA256};
    let mut hash = Context::new(&SHA256);
    let mut args = server.args.clone();
    let first = args.iter().position(|s| s == "--image")?;
    let review = args
        .iter()
        .position(|s| s == "--review")
        .map(|i| args[i + 1].clone());
    args.truncate(first);
    hash.update(&serde_json::to_vec(&(chat, &server.command, &args)).ok()?);
    hash.update(&tokio::fs::read(path).await.ok()?);
    let key = hash.finish().as_ref().try_into().ok()?;
    let cached = CACHE
        .lock()
        .await
        .iter()
        .find(|(k, _)| *k == key)
        .map(|(_, v)| v.clone());
    if review.is_none() && cached.is_some() {
        return cached;
    }
    // On review, recompute only the 2D projection gaps, without loading ONNX again.
    if cached.is_some() {
        args.truncate(1);
    }
    args.extend(["--image".into(), id.into(), path.into()]);
    if let Some(sheet) = review {
        args.extend(["--review".into(), sheet]);
    }
    let mut config = server.clone();
    config.args = args;
    let mut client = McpClient::start(&config, folder).await.ok()?;
    let raw = client
        .call("analyze_image", json!({"image_id":id}))
        .await
        .ok()?;
    let data: Value = serde_json::from_str(&raw).ok()?;
    if data["image_id"] != id {
        return None;
    }
    let mut value = json!({"edges":data["edges_2d"],"near":data["near_pct_grid"]});
    if let Some(old) = cached {
        value["near"] = old["near"].clone();
    } else if data["depth_status"] == "ready" {
        let mut base = value.clone();
        if let Some(edges) = base["edges"].as_object_mut() {
            edges.remove("review_2d");
        }
        let mut cache = CACHE.lock().await;
        cache.push_front((key, base));
        cache.truncate(32);
    }
    Some(value)
}

pub(super) async fn preflight(server: &McpServerConfig, chat: &str, folder: &str) -> String {
    let result = tokio::time::timeout(Duration::from_secs(25), async {
        let mut items = Vec::new();
        for args in server.args.windows(3).filter(|a| a[0] == "--image") {
            items.push(summary(server, chat, folder, &args[1], &args[2]).await);
        }
        items
    })
    .await
    .unwrap_or_default();
    if result.iter().all(Option::is_none) {
        return "\nSpaceSift unavailable. Use the original images only.".into();
    }
    format!("\nSpaceSift 2D hints in reference order. near is a 4x4 grid from top left, higher is closer within that photo only, never mm. Null means unknown. No tool calls. {}",json!(result))
}

#[cfg(test)]
mod tests;

const REVIEW: &str = "\nReview the built drawing: the last attached picture";

/// Adapt only the generated CAD protocol on the provider copy. Never rewrite the
/// user's request, the serialized project or the ordinary MUTIS_DRAW routing rule.
pub(super) fn inject(content: &mut String, prompt: &str, servers: &[McpServerConfig]) {
    if prompt.is_empty() {
        return;
    }
    if !crate::features::addons::cad::internal(content) {
        content.push_str(prompt);
        return;
    }
    let end = content.find('\n').unwrap_or(content.len());
    let mut protocol = content[..end].to_owned();
    let tools = servers.iter().any(|s| s.enabled && s.name == SPACE_SERVER);
    if tools {
        protocol = protocol.replacen(
            "not run tools or edit files.",
            "not edit files. The only allowed tools while modeling are SpaceSift analyze_image, inspect_region and compare_regions.",
            1,
        );
    }
    if tools || prompt.starts_with("\nSpaceSift 2D") {
        protocol.push_str("\nStudy the original first. Preserve its silhouette, curves, trim, openings, part counts and proportions. Use depth only for uncertain overlaps. Keep scale assumptions explicit within the CAD format.");
        if content.contains(REVIEW) {
            protocol.push_str("\nThe last image is a four-view render, never a depth reference. review_2d lists projected width/height changes (%) and mean edge gaps (% of span) vs original. Check the top-down bands against the closest camera visually. Perspective, shadows and background can mislead. Fix only confirmed errors in one review, otherwise use the no-change reply.");
        }
    }
    protocol.push_str(prompt);
    content.replace_range(..end, &protocol);
}

// cadReviewFeedback sends the four-view render last. Resolution strips image names,
// so never identify a render by its filename (a user's file may have the same name).
fn references(message: &ChatMessage) -> &[ChatAttachment] {
    if message.role != "user" || message.plan_id.is_some() || message.debate_id.is_some() {
        return &[];
    }
    let files = &message.attachments;
    if message.content.contains(REVIEW) {
        &files[..files.len().saturating_sub(1)]
    } else {
        files
    }
}

/// Run only after resolve_message_attachments. Never grant a directory or use a client path.
pub(super) fn scope(
    servers: &mut Vec<McpServerConfig>,
    request: &ChatRequest,
    kind: &str,
) -> String {
    let Some(index) = servers.iter().position(|s| s.name == SPACE_SERVER) else {
        return String::new();
    };
    let mut server = servers.remove(index);
    // Even a manually edited, invalid configuration must not forward a second static grant.
    servers.retain(|s| s.name != SPACE_SERVER);
    let Some((latest, history)) = request.messages.split_last() else {
        return String::new();
    };
    if !crate::features::addons::cad::internal(&latest.content)
        || !matches!(request.cad_space.as_deref(), Some("auto" | "manual"))
    {
        return String::new();
    }
    let mut images: Vec<_> = references(latest).iter().filter(|f| f.is_image()).collect();
    // A resumed CLI already has the original picture. The editor identifies the
    // drawing's references, but only images present in this chat can be granted.
    if latest.attachments.is_empty() && latest.role == "user" && kind.ends_with("_cli") {
        for id in request.earlier_image_ids.iter().take(4) {
            if let Some(file) = history
                .iter()
                .rev()
                .flat_map(references)
                .find(|f| f.is_image() && f.id == *id)
            {
                images.push(file);
            }
        }
    }
    if images.is_empty() {
        return String::new();
    }
    // Antigravity writes a shared on-disk MCP configuration across chats.
    // Only pass grants to adapters with per-run configuration.
    let supported = matches!(
        kind,
        "openai_compat" | "mcp_agent" | "deepseek_agent" | "anthropic" | "codex_cli" | "claude_cli"
    );
    let valid_args = matches!(server.args.as_slice(), [serve] if serve == "serve")
        || matches!(server.args.as_slice(), [serve, flag, model]
            if serve == "serve" && flag == "--model" && Path::new(model).is_absolute() && Path::new(model).is_file());
    if !server.enabled
        || !supported
        || !valid_args
        || !Path::new(&server.command).is_absolute()
        || !Path::new(&server.command).is_file()
    {
        return "\n\nSpaceSift unavailable. Use the original images only. Relative depth is unknown.".into();
    }
    let mut ids = Vec::new();
    for image in images {
        if !ids.contains(&image.id.as_str()) && ids.len() < 4 {
            ids.push(image.id.as_str());
            server
                .args
                .extend(["--image".into(), image.id.clone(), image.path.clone()]);
        }
    }
    if latest.content.contains(REVIEW) {
        if let Some(render) = latest.attachments.last().filter(|f| f.is_image()) {
            server.args.extend(["--review".into(), render.path.clone()]);
        }
    }
    servers.push(server);
    format!("\n\nSpaceSift reference image_id(s) in order: {}. Call analyze_image once per needed reference without preview. At most one follow-up per image using analysis_id: compare_regions (a,b plus optional extra array of [a,b] pairs, 8 total) or inspect_region for one unclear detail. Boxes [left,top,right,bottom] in 0..1. Depth is relative, never mm or hidden geometry. On failure or unknown use original, no retry or external upload.", ids.join(", "))
}

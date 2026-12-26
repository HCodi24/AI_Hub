//! What the user has selected in the open SolidCraft window, so a message can say "this".
use crate::{app::AppState, config, providers::mcp::McpClient};
use axum::{extract::State, Json};
use serde_json::{json, Value};
use tokio::sync::Mutex;

const MAX_ITEMS: usize = 10;

/// Kept between polls: starting solidcraft-cli every time would cost more than the read.
static CLIENT: Mutex<Option<McpClient>> = Mutex::const_new(None);

/// `{label, text}` of the selection, or `null` when there is none, no window, or SolidCraft is not connected.
pub(crate) async fn selection(State(state): State<AppState>) -> Json<Value> {
    let mut client = CLIENT.lock().await;
    if !tokio::task::spawn_blocking(config::solidcraft_window_open).await.unwrap_or(false) {
        *client = None;
        return Json(Value::Null);
    }
    let Some(server) = state.config.read().await.mcp_servers.iter()
        .find(|server| server.enabled && server.name == "solidcraft").cloned() else {
        *client = None;
        return Json(Value::Null);
    };
    match read(&mut client, server).await {
        Ok(reply) => Json(chip(&reply).unwrap_or(Value::Null)),
        Err(_) => {
            *client = None;
            Json(Value::Null)
        }
    }
}

async fn read(client: &mut Option<McpClient>, server: config::McpServerConfig) -> anyhow::Result<String> {
    if client.is_none() {
        let mut servers = [server];
        config::connect_solidcraft(&mut servers, true);
        *client = Some(McpClient::start(&servers[0], ".").await?);
    }
    let client = client.as_mut().expect("started above");
    client.call("call_command", json!({"id": "selection.get", "params": {"detail": true}})).await
}

/// The reply is JSON, which SolidCraft may follow with a prose summary of the same selection.
fn chip(reply: &str) -> Option<Value> {
    let value = serde_json::Deserializer::from_str(reply).into_iter::<Value>().next()?.ok()?;
    let items = value["items"].as_array()?;
    let first = items.first()?;
    let kind = match first["kind"].as_str()? {
        "face" if first["planar"] == true => "Mặt phẳng",
        "face" => "Mặt cong",
        "edge" => "Cạnh",
        "vertex" => "Đỉnh",
        "body" => "Khối",
        "plane" => "Mặt chuẩn",
        other => other,
    };
    let mut label = format!("SolidCraft: {kind}");
    if let Some(name) = first["body"].as_str().or_else(|| first["name"].as_str()) {
        label += &format!(" · {name}");
    }
    if items.len() > 1 {
        label += &format!(" +{}", items.len() - 1);
    }
    let shown = &items[..items.len().min(MAX_ITEMS)];
    let text = format!(
        "Selected by the user in the open SolidCraft window ({} item(s)); \"this\" / \"cái này\" means it. Read selection.get again before changing it, change the parameter or feature that drives it, then measure.\n{}",
        items.len(),
        Value::from(shown.to_vec()),
    );
    Some(json!({ "label": label, "text": text }))
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_selection_becomes_one_chip() {
        let reply = r#"{"count":2,"items":[{"kind":"face","planar":true,"body":"Seat"},{"kind":"edge","body":"Seat"}]}
[Selected in SolidCraft right now: 2 item(s).]"#;
        let chip = super::chip(reply).unwrap();
        assert_eq!(chip["label"], "SolidCraft: Mặt phẳng · Seat +1");
        assert!(chip["text"].as_str().unwrap().contains("\"body\":\"Seat\""));
        assert!(super::chip(r#"{"count":0,"items":[]}"#).is_none());
        assert!(super::chip("no SolidCraft app is listening").is_none());
    }
}

use crate::app::AppState;
use axum::{extract::{Path, State}, Json};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub(crate) struct ExtensionQuery {
    folder: Option<String>,
}
#[derive(Serialize)]
pub(crate) struct StopResponse {
    stopped: bool,
}

pub(crate) async fn extension_list(
    State(state): State<AppState>,
    axum::extract::Query(q): axum::extract::Query<ExtensionQuery>,
) -> Json<Vec<crate::extensions::Card>> {
    let mut cards = crate::extensions::status(q.folder.as_deref()).await;
    let docsift = state.config.read().await.mcp_servers.iter().find(|server| server.name == "docsift").cloned();
    cards.push(crate::extensions::docsift_card(docsift.as_ref()).await);
    let cfg = state.config.read().await;
    let server = cfg.mcp_servers.iter().find(|s| s.name == crate::config::SPACE_SERVER);
    if let Ok(card) = crate::extensions::spacesift::card(&state.config_path, server) {
        cards.push(card);
    }
    Json(cards)
}
pub(crate) async fn extension_stop(
    State(state): State<AppState>,
    Path(id): Path<String>,
) -> Json<StopResponse> {
    let token = state.extension_running.lock().await.get(&id).cloned();
    if let Some(token) = token {
        token.cancel();
        Json(StopResponse { stopped: true })
    } else {
        Json(StopResponse { stopped: false })
    }
}

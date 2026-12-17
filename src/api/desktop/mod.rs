//! HTTP API routes for native Windows desktop control (`/api/desktop/*`).

mod actions;
mod locate;
mod shared;
mod snapshot;
#[cfg(test)]
mod tests;
mod usage;

use axum::{
    extract::rejection::JsonRejection,
    http::HeaderMap,
    response::Response,
    routing::{get, post},
    Json, Router,
};
use serde::Deserialize;
use serde_json::json;

use crate::api::local_host::origin_matches_host;
use crate::app::AppState;
use crate::features::desktop::{
    scope::{self, Scope},
    stop_requested, DesktopError, DesktopResult,
};
use shared::{browser_origin_denied_response, err_response, extract_json, ok_response};

const DEFAULT_GRANT_TTL_SECS: u64 = 1800;
const MAX_GRANT_APPS: usize = 10;

/// Mounts all Windows-only `/api/desktop/*` routes onto the application router.
pub(crate) fn mount(router: Router<AppState>) -> Router<AppState> {
    let desktop = Router::new()
        .route("/api/desktop/status", get(status))
        .route("/api/desktop/grant", post(grant))
        .route("/api/desktop/revoke", post(revoke))
        .route("/api/desktop/resume", post(resume))
        .route("/api/desktop/stop", post(stop))
        .route("/api/desktop/windows", get(snapshot::windows))
        .route("/api/desktop/snapshot", post(snapshot::snapshot))
        .route("/api/desktop/preview", post(actions::preview))
        .route("/api/desktop/open", post(actions::open_app))
        .route("/api/desktop/click", post(actions::click))
        .route("/api/desktop/type", post(actions::type_text))
        .route("/api/desktop/press", post(actions::press))
        .route("/api/desktop/scroll", post(actions::scroll))
        .layer(axum::middleware::from_fn(usage::count));
    router.merge(desktop)
}

#[derive(Deserialize)]
struct GrantRequest {
    scope: ScopeRequest,
    ttl_secs: Option<u64>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum ScopeRequest {
    Apps { apps: Vec<String> },
    Desktop,
}

async fn status() -> Response {
    ok_response(json!({
        "platform": "windows",
        "grant": scope::current(),
        "stopped": stop_requested(),
        "usage": usage::current(),
    }))
}

async fn grant(
    headers: HeaderMap,
    payload: Result<Json<GrantRequest>, JsonRejection>,
) -> Response {
    if !origin_matches_host(&headers) {
        return browser_origin_denied_response();
    }

    let req = match extract_json(payload) {
        Ok(req) => req,
        Err(err) => return err_response(err),
    };

    let scope = match validate_grant_scope(req.scope) {
        Ok(scope) => scope,
        Err(err) => return err_response(err),
    };

    let ttl = req.ttl_secs.unwrap_or(DEFAULT_GRANT_TTL_SECS);
    let granted = scope::grant(scope, ttl);
    usage::reset();
    ok_response(granted)
}

async fn revoke(headers: HeaderMap) -> Response {
    if !origin_matches_host(&headers) {
        return browser_origin_denied_response();
    }
    scope::revoke();
    ok_response(json!({ "revoked": true }))
}

async fn resume(headers: HeaderMap) -> Response {
    if !origin_matches_host(&headers) {
        return browser_origin_denied_response();
    }
    scope::resume();
    ok_response(json!({ "stopped": stop_requested() }))
}

async fn stop() -> Response {
    scope::request_stop();
    ok_response(json!({ "stopped": true }))
}

fn validate_grant_scope(req: ScopeRequest) -> DesktopResult<Scope> {
    match req {
        ScopeRequest::Desktop => Ok(Scope::Desktop),
        ScopeRequest::Apps { apps } => {
            if apps.is_empty() || apps.len() > MAX_GRANT_APPS {
                return Err(DesktopError::InvalidInput(format!(
                    "Danh sách ứng dụng phải chứa từ 1 đến {MAX_GRANT_APPS} mục."
                )));
            }
            if apps.iter().any(|name| name.trim().is_empty()) {
                return Err(DesktopError::InvalidInput(
                    "Tên ứng dụng trong danh sách không được để trống.".into(),
                ));
            }
            let scope = Scope::apps(apps);
            if matches!(&scope, Scope::Apps(list) if list.is_empty()) {
                return Err(DesktopError::InvalidInput(
                    "Danh sách ứng dụng không chứa tên tiến trình hợp lệ.".into(),
                ));
            }
            Ok(scope)
        }
    }
}

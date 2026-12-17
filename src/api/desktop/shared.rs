//! Plumbing every desktop handler shares: the JSON envelope, error mapping, the blocking runner and the action lock.

use std::sync::OnceLock;
use std::time::Duration;

use axum::{
    extract::rejection::JsonRejection,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Serialize;
use serde_json::{json, Value};

use crate::features::desktop::{uia, DesktopError, DesktopResult};

const ACTION_SETTLE_DELAY: Duration = Duration::from_millis(150);

pub(super) fn action_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

pub(super) async fn run_blocking<T, F>(f: F) -> DesktopResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> DesktopResult<T> + Send + 'static,
{
    tokio::task::spawn_blocking(f).await.map_err(|err| {
        DesktopError::Internal(format!("Tác vụ điều khiển màn hình bị gián đoạn: {err}"))
    })?
}

fn error_status(err: &DesktopError) -> StatusCode {
    match err {
        DesktopError::InvalidInput(_) => StatusCode::BAD_REQUEST,
        DesktopError::NotGranted
        | DesktopError::OutOfScope(_)
        | DesktopError::PermDenied(_) => StatusCode::FORBIDDEN,
        DesktopError::NotFound(_) => StatusCode::NOT_FOUND,
        DesktopError::StaleRef
        | DesktopError::AmbiguousTarget(_)
        | DesktopError::Stopped => StatusCode::CONFLICT,
        DesktopError::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

pub(super) fn ok_response<T: Serialize>(data: T) -> Response {
    (StatusCode::OK, Json(json!({ "ok": true, "data": data }))).into_response()
}

pub(super) fn err_response(err: DesktopError) -> Response {
    let status = error_status(&err);
    let body = json!({
        "ok": false,
        "error": {
            "code": err.code(),
            "message": err.to_string(),
        }
    });
    (status, Json(body)).into_response()
}

pub(super) fn into_envelope<T: Serialize>(result: DesktopResult<T>) -> Response {
    match result {
        Ok(data) => ok_response(data),
        Err(err) => err_response(err),
    }
}

pub(super) fn browser_origin_denied_response() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({
            "ok": false,
            "error": {
                "code": DesktopError::NotGranted.code(),
                "message": "Chỉ người dùng thao tác trực tiếp từ giao diện ứng dụng mới có thể cấp, thu hồi hoặc tiếp tục quyền điều khiển màn hình.",
            }
        })),
    )
        .into_response()
}

pub(super) fn extract_json<T>(payload: Result<Json<T>, JsonRejection>) -> DesktopResult<T> {
    payload
        .map(|Json(value)| value)
        .map_err(|err| DesktopError::InvalidInput(format!("Dữ liệu JSON không hợp lệ: {}", err.body_text())))
}

pub(super) async fn action_response(result: DesktopResult<Value>) -> Response {
    let mut data = match result {
        Ok(data) => data,
        Err(err) => return err_response(err),
    };
    tokio::time::sleep(ACTION_SETTLE_DELAY).await;
    let (window, focused) = run_blocking(uia::action_observation).await.unwrap_or_default();
    data["window"] = json!(window);
    data["focused"] = json!(focused);
    ok_response(data)
}

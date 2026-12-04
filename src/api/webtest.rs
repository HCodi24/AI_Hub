use crate::api::{ApiError, ApiResult};
use axum::{extract::Query, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};

#[derive(Deserialize)]
pub(crate) struct Chat {
    chat: String,
}

/// The latest frame of a chat's hidden test browser: its page `url` and `image` (a base64 JPEG), both null while no browser runs.
pub(crate) async fn frame(Query(chat): Query<Chat>) -> ApiResult<Json<Value>> {
    let frame = crate::features::webtest::frame(&chat.chat)
        .await
        .map_err(|error| ApiError::new(StatusCode::BAD_GATEWAY, error))?;
    let (url, image) = frame.unzip();
    Ok(Json(json!({ "url": url, "image": image })))
}

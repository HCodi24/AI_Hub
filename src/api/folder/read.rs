use crate::api::{ApiError, ApiResult};
use axum::{http::StatusCode, Json};
use serde_json::{json, Value};
use std::io::Read;

pub(super) const MAX_FILE_BYTES: usize = 512 * 1024;

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ReadFileError {
    Unreadable,
    NotText,
}

/// Read a local UTF-8 text file (up to 512 KB) for previewing from the folder tree.
/// shortcut: any readable local path is served (local single-user app), restrict to the chat folder if the server is ever exposed.
pub(crate) async fn read_file(
    axum::extract::Query(q): axum::extract::Query<std::collections::HashMap<String, String>>,
) -> ApiResult<Json<Value>> {
    let path = q.get("path").cloned().unwrap_or_default();
    let (content, truncated) = tokio::task::spawn_blocking(move || read_text_file(&path))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Không đọc được tệp"))?
        .map_err(|err| match err {
            ReadFileError::Unreadable => {
                ApiError::new(StatusCode::BAD_REQUEST, "Không đọc được tệp")
            }
            ReadFileError::NotText => {
                ApiError::new(StatusCode::BAD_REQUEST, "Tệp không phải văn bản")
            }
        })?;
    Ok(Json(json!({ "content": content, "truncated": truncated })))
}

pub(super) fn read_text_file(path: &str) -> Result<(String, bool), ReadFileError> {
    if path.is_empty() {
        return Err(ReadFileError::Unreadable);
    }
    let file = std::fs::File::open(path).map_err(|_| ReadFileError::Unreadable)?;
    let meta = file.metadata().map_err(|_| ReadFileError::Unreadable)?;
    if !meta.is_file() {
        return Err(ReadFileError::Unreadable);
    }

    let limit = (MAX_FILE_BYTES + 1) as u64;
    let mut buf = Vec::with_capacity(meta.len().min(limit) as usize);
    file.take(limit)
        .read_to_end(&mut buf)
        .map_err(|_| ReadFileError::Unreadable)?;

    let truncated = buf.len() > MAX_FILE_BYTES;
    if truncated {
        buf.truncate(MAX_FILE_BYTES);
    }

    if buf.contains(&0) {
        return Err(ReadFileError::NotText);
    }

    match String::from_utf8(buf) {
        Ok(content) => Ok((content, truncated)),
        Err(err) if truncated && err.utf8_error().error_len().is_none() => {
            let valid_up_to = err.utf8_error().valid_up_to();
            let mut bytes = err.into_bytes();
            bytes.truncate(valid_up_to);
            let content = String::from_utf8(bytes).map_err(|_| ReadFileError::NotText)?;
            Ok((content, true))
        }
        Err(_) => Err(ReadFileError::NotText),
    }
}

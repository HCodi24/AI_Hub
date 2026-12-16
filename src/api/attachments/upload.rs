use super::{
    attachment_chat_dir, checked_chat_dir,
    image::{decode_base64, image_type},
    internal_error, DocKind, DOCSIFT_DISABLED, MAX_IMAGE_BYTES,
};
use crate::{
    api::{ApiError, ApiResult},
    app::AppState,
};
use axum::{
    body::Body,
    extract::{Query, State},
    http::{header, HeaderMap, StatusCode},
    Json,
};
use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::Path};
use tokio::io::AsyncWriteExt;
use uuid::Uuid;

#[derive(Deserialize)]
pub(crate) struct UploadRequest {
    chat_id: String,
    data: String,
}

#[derive(Serialize)]
pub(crate) struct UploadResponse {
    id: String,
    url: String,
    mime: String,
    bytes: usize,
}

pub(crate) async fn upload(
    State(state): State<AppState>,
    Json(request): Json<UploadRequest>,
) -> ApiResult<Json<UploadResponse>> {
    let chat_id = Uuid::parse_str(&request.chat_id)
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "chat_id không hợp lệ"))?
        .to_string();
    let dir = attachment_chat_dir(&state, &chat_id)?;
    let limit = MAX_IMAGE_BYTES;
    let size_error = || ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "Ảnh phải nhỏ hơn hoặc bằng 10 MB");
    let padding = request.data.as_bytes().iter().rev().take(2).take_while(|&&byte| byte == b'=').count();
    if (request.data.len() / 4 * 3).saturating_sub(padding) > limit {
        return Err(size_error());
    }
    let bytes = decode_base64(&request.data, limit)
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "Dữ liệu file mã hóa không hợp lệ"))?;
    if bytes.is_empty() {
        return Err(size_error());
    }
    let (mime, ext) = image_type(&bytes)
        .ok_or_else(|| ApiError::new(StatusCode::BAD_REQUEST, "Chỉ hỗ trợ PNG, JPEG, WebP và GIF"))?;
    let id = Uuid::new_v4().to_string();
    let dir = checked_chat_dir(&dir, true)?;
    let path = dir.join(format!("{id}.{ext}"));
    let mut file = fs::File::create_new(&path).map_err(internal_error)?;
    if let Err(error) = file.write_all(&bytes) {
        drop(file);
        let _ = fs::remove_file(&path);
        return Err(internal_error(error));
    }
    Ok(Json(UploadResponse {
        id: id.clone(),
        url: format!("/api/attachments/{chat_id}/{id}.{ext}"),
        mime: mime.to_owned(),
        bytes: bytes.len(),
    }))
}

#[derive(Deserialize)]
pub(crate) struct DocQuery {
    chat_id: String,
    name: String,
}

/// A dropped PDF or Word (.docx) of any size: the raw body goes straight to disk, never held in memory.
pub(crate) async fn upload_document(
    State(state): State<AppState>,
    Query(query): Query<DocQuery>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Json<UploadResponse>> {
    let chat_id = Uuid::parse_str(&query.chat_id)
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "chat_id không hợp lệ"))?
        .to_string();
    // A non-simple content type, so another site cannot post here without a CORS preflight.
    let kind = headers
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .and_then(DocKind::from_mime)
        .ok_or_else(|| {
            ApiError::new(
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "Chỉ hỗ trợ file PDF và Word (.docx)",
            )
        })?;
    if !kind.valid_name(&query.name) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            format!("Tên file {} không hợp lệ", kind.label()),
        ));
    }
    if !state
        .config
        .read()
        .await
        .mcp_servers
        .iter()
        .any(|server| server.enabled && server.name == crate::config::DOCS_SERVER)
    {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, DOCSIFT_DISABLED));
    }
    let dir = checked_chat_dir(&attachment_chat_dir(&state, &chat_id)?, true)?;
    let id = Uuid::new_v4().to_string();
    let ext = kind.ext();
    let partial = dir.join(format!("{id}.part"));
    let written = write_document(&partial, body, kind).await.and_then(|bytes| {
        fs::rename(&partial, dir.join(format!("{id}.{ext}"))).map_err(internal_error)?;
        Ok(bytes)
    });
    if written.is_err() {
        let _ = fs::remove_file(&partial);
    }
    Ok(Json(UploadResponse {
        url: format!("/api/attachments/{chat_id}/{id}.{ext}"),
        id,
        mime: kind.mime().to_owned(),
        bytes: written?,
    }))
}

pub(crate) async fn upload_pdf(
    state: State<AppState>,
    query: Query<DocQuery>,
    headers: HeaderMap,
    body: Body,
) -> ApiResult<Json<UploadResponse>> {
    upload_document(state, query, headers, body).await
}

async fn write_document(path: &Path, body: Body, kind: DocKind) -> ApiResult<usize> {
    let mut file = tokio::fs::File::create_new(path).await.map_err(internal_error)?;
    let mut stream = body.into_data_stream();
    let (mut header, mut total) = (Vec::new(), 0);
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(internal_error)?;
        header.extend(chunk.iter().take(8 - header.len().min(8)));
        total += chunk.len();
        file.write_all(&chunk).await.map_err(internal_error)?;
    }
    file.flush().await.map_err(internal_error)?;
    if !kind.magic(&header) {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            format!("File {} không hợp lệ", kind.label()),
        ));
    }
    Ok(total)
}

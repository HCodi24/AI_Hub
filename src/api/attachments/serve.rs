use super::{
    attachment_chat_dir, checked_chat_dir,
    image::{image_type, mime_for_ext},
    internal_error, link::linked_document, safe_file, DocKind,
};
use crate::{
    api::{ApiError, ApiResult},
    app::AppState,
};
use axum::{
    extract::{Path, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
};
use std::fs;
use uuid::Uuid;

pub(crate) async fn serve(
    State(state): State<AppState>,
    Path((chat, file)): Path<(String, String)>,
) -> ApiResult<Response> {
    let missing = || ApiError::new(StatusCode::NOT_FOUND, "Không tìm thấy file đính kèm");
    let chat_id = Uuid::parse_str(&chat).map_err(|_| missing())?;
    let (id, ext) = file.rsplit_once('.').ok_or_else(missing)?;
    let id = Uuid::parse_str(id).map_err(|_| missing())?;
    let doc = DocKind::from_ext(ext).filter(|kind| kind.ext() == ext);
    let expected_mime = if let Some(kind) = doc {
        kind.mime()
    } else {
        mime_for_ext(ext).ok_or_else(missing)?
    };
    let dir = attachment_chat_dir(&state, &chat_id.to_string())?;
    let dir = checked_chat_dir(&dir, false).map_err(|_| missing())?;
    let path = dir.join(format!("{id}.{ext}"));
    if let Some((target, kind)) = doc
        .filter(|_| !path.exists())
        .and_then(|kind| linked_document(&dir, id, kind).map(|target| (target, kind)))
    {
        return stream_document(target, kind.mime()).await;
    }
    let safe = safe_file(&path, &dir)
        .filter(|safe| doc.is_none() || safe == &path)
        .ok_or_else(missing)?;
    if let Some(kind) = doc {
        let mut magic = [0; 8];
        std::io::Read::read_exact(&mut fs::File::open(&safe).map_err(internal_error)?, &mut magic)
            .map_err(|_| missing())?;
        if !kind.magic(&magic) {
            return Err(missing());
        }
        return stream_document(safe, kind.mime()).await;
    }
    let bytes = fs::read(safe).map_err(internal_error)?;
    if image_type(&bytes).is_none_or(|(mime, _)| mime != expected_mime) {
        return Err(missing());
    }
    let mut response = bytes.into_response();
    response.headers_mut().insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static(expected_mime),
    );
    response.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    Ok(response)
}

/// A PDF or Word (.docx) can be any size: send it in pieces instead of loading it.
async fn stream_document(path: std::path::PathBuf, mime: &'static str) -> ApiResult<Response> {
    let mut file = tokio::fs::File::open(path).await.map_err(internal_error)?;
    let stream = async_stream::stream! {
        let mut buffer = vec![0; 64 * 1024];
        loop {
            match tokio::io::AsyncReadExt::read(&mut file, &mut buffer).await {
                Ok(0) => break,
                Ok(read) => yield Ok::<_, std::io::Error>(buffer[..read].to_vec()),
                Err(error) => { yield Err(error); break; }
            }
        }
    };
    let mut response = axum::body::Body::from_stream(stream).into_response();
    response
        .headers_mut()
        .insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("attachment"));
    response
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    response
        .headers_mut()
        .insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    Ok(response)
}

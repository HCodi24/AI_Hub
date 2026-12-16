use super::{
    attachment_chat_dir, checked_chat_dir,
    image::{image_type, mime_for_ext},
    internal_error, link::linked_pdf, pdf_magic, safe_file,
};
use crate::{
    api::{ApiError, ApiResult},
    app::AppState,
    chat::PDF_MIME,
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
    let (id, ext) = file
        .rsplit_once('.')
        .ok_or_else(missing)?;
    let id = Uuid::parse_str(id).map_err(|_| missing())?;
    let pdf = ext == "pdf";
    let expected_mime = if pdf { PDF_MIME } else { mime_for_ext(ext).ok_or_else(missing)? };
    let dir = attachment_chat_dir(&state, &chat_id.to_string())?;
    let dir = checked_chat_dir(&dir, false).map_err(|_| missing())?;
    let path = dir.join(format!("{id}.{ext}"));
    if let Some(target) = (pdf && !path.exists()).then(|| linked_pdf(&dir, id)).flatten() {
        return stream_pdf(target).await;
    }
    let safe = safe_file(&path, &dir)
        .filter(|safe| !pdf || safe == &path)
        .ok_or_else(missing)?;
    if pdf {
        let mut magic = [0; 8];
        std::io::Read::read_exact(&mut fs::File::open(&safe).map_err(internal_error)?, &mut magic).map_err(|_| missing())?;
        if !pdf_magic(&magic) {
            return Err(missing());
        }
        return stream_pdf(safe).await;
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

/// A PDF can be any size: send it in pieces instead of loading it.
async fn stream_pdf(path: std::path::PathBuf) -> ApiResult<Response> {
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
    response.headers_mut().insert(header::CONTENT_DISPOSITION, HeaderValue::from_static("attachment"));
    response.headers_mut().insert(header::CONTENT_TYPE, HeaderValue::from_static(PDF_MIME));
    response.headers_mut().insert("x-content-type-options", HeaderValue::from_static("nosniff"));
    Ok(response)
}

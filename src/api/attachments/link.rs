//! PDFs attached by path: the file stays where it is, so its size does not matter.
//! Only the native dialog on this machine can create a link; the browser never sends a path.
use super::{attachment_chat_dir, checked_chat_dir, internal_error, pdf_magic, valid_pdf_name, DOCSIFT_DISABLED};
use crate::{
    api::{ApiError, ApiResult},
    app::AppState,
    chat::PDF_MIME,
};
use axum::{extract::State, http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
};
use uuid::Uuid;

const LINK_EXT: &str = "pdflink";

#[derive(Deserialize)]
pub(crate) struct PickRequest {
    chat_id: String,
}

fn is_pdf_file(path: &Path) -> bool {
    let mut header = [0; 8];
    path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("pdf"))
        && fs::File::open(path).and_then(|mut file| file.read_exact(&mut header)).is_ok()
        && pdf_magic(&header)
}

/// Records `target` as an attachment of the chat whose folder is `dir`.
pub(super) fn create_link(dir: &Path, target: &Path) -> ApiResult<(String, String)> {
    let bad = |message: &str| ApiError::new(StatusCode::BAD_REQUEST, message.to_owned());
    let name = target.file_name().and_then(|name| name.to_str()).filter(|name| valid_pdf_name(name))
        .ok_or_else(|| bad("Tên file PDF không hợp lệ"))?;
    let real = fs::canonicalize(target).map_err(|_| bad("Không mở được file PDF"))?;
    let real = crate::core::text::strip_verbatim(real);
    if !is_pdf_file(&real) {
        return Err(bad("File PDF không hợp lệ"));
    }
    let id = Uuid::new_v4().to_string();
    let dir = checked_chat_dir(dir, true)?;
    fs::write(dir.join(format!("{id}.{LINK_EXT}")), real.to_string_lossy().as_bytes()).map_err(internal_error)?;
    Ok((id, name.to_owned()))
}

/// The PDF a link of this chat points at, if it is still a PDF.
pub(super) fn linked_pdf(dir: &Path, id: Uuid) -> Option<PathBuf> {
    let target = PathBuf::from(fs::read_to_string(dir.join(format!("{id}.{LINK_EXT}"))).ok()?);
    (target.is_absolute() && is_pdf_file(&target)).then_some(target)
}

/// Native "choose PDF" dialog on the machine running the app. `{"id": null}` when the user cancels.
pub(crate) async fn pick_pdf(State(state): State<AppState>, Json(request): Json<PickRequest>) -> ApiResult<Json<Value>> {
    let dir = attachment_chat_dir(&state, &request.chat_id)?;
    if !state.config.read().await.mcp_servers.iter().any(|server| server.enabled && server.name == crate::config::DOCS_SERVER) {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, DOCSIFT_DISABLED));
    }
    #[cfg(windows)]
    {
        let picked = tokio::task::spawn_blocking(|| crate::api::folder::pick::pick_windows(true))
            .await
            .map_err(internal_error)?
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Không mở được hộp thoại chọn file"))?;
        let Some(path) = picked else { return Ok(Json(json!({ "id": null }))) };
        let (id, name) = create_link(&dir, Path::new(&path))?;
        Ok(Json(json!({ "id": id, "name": name, "mime": PDF_MIME })))
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
        Err(ApiError::new(StatusCode::NOT_IMPLEMENTED, "Chỉ hỗ trợ trên Windows"))
    }
}

//! PDF and Word (.docx) files attached by path: the file stays where it is, so its size does not matter.
//! Only the native dialog on this machine can create a link; the browser never sends a path.
use super::{attachment_chat_dir, checked_chat_dir, internal_error, DocKind, DOCSIFT_DISABLED};
use crate::{
    api::{ApiError, ApiResult},
    app::AppState,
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

#[derive(Deserialize)]
pub(crate) struct PickRequest {
    chat_id: String,
}

fn is_document_file(path: &Path, kind: DocKind) -> bool {
    let mut header = [0; 8];
    path.extension().and_then(|ext| ext.to_str()).and_then(DocKind::from_ext) == Some(kind)
        && fs::File::open(path).and_then(|mut file| file.read_exact(&mut header)).is_ok()
        && kind.magic(&header)
}

/// Records `target` as an attachment of the chat whose folder is `dir`.
pub(super) fn create_link(dir: &Path, target: &Path) -> ApiResult<(String, String, DocKind)> {
    let bad = |message: String| ApiError::new(StatusCode::BAD_REQUEST, message);
    let kind = target
        .extension()
        .and_then(|ext| ext.to_str())
        .and_then(DocKind::from_ext)
        .ok_or_else(|| bad("Chỉ hỗ trợ file PDF và Word (.docx)".to_owned()))?;
    let label = kind.label();
    let name = target
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| kind.valid_name(name))
        .ok_or_else(|| bad(format!("Tên file {label} không hợp lệ")))?;
    let real = fs::canonicalize(target).map_err(|_| bad(format!("Không mở được file {label}")))?;
    let real = crate::core::text::strip_verbatim(real);
    if !is_document_file(&real, kind) {
        return Err(bad(format!("File {label} không hợp lệ")));
    }
    let id = Uuid::new_v4().to_string();
    let dir = checked_chat_dir(dir, true)?;
    fs::write(
        dir.join(format!("{id}.{}", kind.link_ext())),
        real.to_string_lossy().as_bytes(),
    )
    .map_err(internal_error)?;
    Ok((id, name.to_owned(), kind))
}

/// The PDF or Word (.docx) file a link of this chat points at, if it is still valid.
pub(super) fn linked_document(dir: &Path, id: Uuid, kind: DocKind) -> Option<PathBuf> {
    let target = PathBuf::from(fs::read_to_string(dir.join(format!("{id}.{}", kind.link_ext()))).ok()?);
    (target.is_absolute() && is_document_file(&target, kind)).then_some(target)
}

/// Native "choose PDF / Word" dialog on the machine running the app. `{"id": null}` when the user cancels.
pub(crate) async fn pick_document(
    State(state): State<AppState>,
    Json(request): Json<PickRequest>,
) -> ApiResult<Json<Value>> {
    let dir = attachment_chat_dir(&state, &request.chat_id)?;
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
    #[cfg(windows)]
    {
        let picked = tokio::task::spawn_blocking(|| {
            crate::api::folder::pick::pick_windows(crate::api::folder::pick::PickMode::Document)
        })
            .await
            .map_err(internal_error)?
            .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Không mở được hộp thoại chọn file"))?;
        let Some(path) = picked else { return Ok(Json(json!({ "id": null }))) };
        let (id, name, kind) = create_link(&dir, Path::new(&path))?;
        Ok(Json(json!({ "id": id, "name": name, "mime": kind.mime() })))
    }
    #[cfg(not(windows))]
    {
        let _ = dir;
        Err(ApiError::new(StatusCode::NOT_IMPLEMENTED, "Chỉ hỗ trợ trên Windows"))
    }
}

pub(crate) async fn pick_pdf(
    state: State<AppState>,
    request: Json<PickRequest>,
) -> ApiResult<Json<Value>> {
    pick_document(state, request).await
}

use super::{
    attachment_chat_dir, checked_chat_dir, image::ext_for_mime, link::linked_pdf, internal_error, pdf_magic,
    safe_file, valid_pdf_name, MAX_IMAGE_BYTES,
};
use crate::{
    api::{ApiError, ApiResult},
    app::AppState,
    chat::ChatAttachment,
};
use axum::http::StatusCode;
use std::{fs, io::Read};
use uuid::Uuid;

pub(crate) fn resolve_message_attachments(
    state: &AppState,
    chat_id: &str,
    attachments: &[ChatAttachment],
) -> ApiResult<Vec<ChatAttachment>> {
    if attachments.len() > 5 {
        return Err(ApiError::new(
            StatusCode::BAD_REQUEST,
            "Mỗi tin nhắn tối đa 5 file đính kèm",
        ));
    }
    let dir = attachment_chat_dir(state, chat_id)?;
    let mut resolved = Vec::new();
    for item in attachments {
        let invalid = || ApiError::new(StatusCode::BAD_REQUEST, "File đính kèm không hợp lệ");
        let id = Uuid::parse_str(&item.id)
            .map_err(|_| invalid())?;
        let pdf = item.is_pdf();
        let ext = if pdf {
            if !valid_pdf_name(&item.name) {
                return Err(invalid());
            }
            "pdf"
        } else {
            ext_for_mime(&item.mime).ok_or_else(invalid)?
        };
        let missing = || ApiError::new(StatusCode::BAD_REQUEST, "Không tìm thấy file đính kèm");
        let canonical_dir = checked_chat_dir(&dir, false).map_err(|_| missing())?;
        let path = dir.join(format!("{id}.{ext}"));
        // A PDF attached by path has no copy here: its link names the file, at any size.
        if let Some(target) = (pdf && !path.exists()).then(|| linked_pdf(&canonical_dir, id)).flatten() {
            resolved.push(ChatAttachment {
                id: id.to_string(),
                mime: item.mime.clone(),
                name: item.name.clone(),
                path: target.to_string_lossy().into_owned(),
            });
            continue;
        }
        let safe = safe_file(&path, &canonical_dir)
            .filter(|path| !pdf || path == &canonical_dir.join(format!("{id}.pdf")))
            .ok_or_else(missing)?;
        let metadata = fs::metadata(&safe).map_err(internal_error)?;
        if !pdf && metadata.len() > MAX_IMAGE_BYTES as u64 {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "Ảnh đính kèm vượt quá 10 MB"));
        }
        if pdf {
            let mut header = [0; 8];
            let mut file = fs::File::open(&safe).map_err(internal_error)?;
            if file.read_exact(&mut header).is_err() || !pdf_magic(&header) {
                return Err(invalid());
            }
        }
        resolved.push(ChatAttachment {
            id: id.to_string(),
            mime: item.mime.clone(),
            name: if pdf { item.name.clone() } else { String::new() },
            path: crate::core::text::strip_verbatim(safe).to_string_lossy().into_owned(),
        });
    }
    Ok(resolved)
}

mod image;
mod link;
mod resolve;
mod serve;
mod upload;
#[cfg(test)]
mod tests;

pub(crate) use image::{encode_base64, image_type};
pub(crate) use link::{pick_document, pick_pdf};
pub(crate) use resolve::resolve_message_attachments;
pub(crate) use serve::serve;
pub(crate) use upload::{upload, upload_document, upload_pdf};

use crate::{
    api::{ApiError, ApiResult},
    app::AppState,
};
use axum::http::StatusCode;
use std::{
    fs,
    path::{Path as FsPath, PathBuf},
};
use uuid::Uuid;

const MAX_IMAGE_BYTES: usize = 10 * 1024 * 1024;
pub(crate) const UPLOAD_BODY_LIMIT: usize = MAX_IMAGE_BYTES * 4 / 3 + 4096;
pub(crate) const DOCSIFT_DISABLED: &str = "Cần bật docsift trong Cài đặt › Tiện ích để gửi file PDF/Word.";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(super) enum DocKind {
    Pdf,
    Docx,
}

impl DocKind {
    pub(super) fn from_mime(mime: &str) -> Option<Self> {
        match mime {
            crate::chat::PDF_MIME => Some(Self::Pdf),
            crate::chat::DOCX_MIME => Some(Self::Docx),
            _ => None,
        }
    }

    pub(super) fn from_ext(ext: &str) -> Option<Self> {
        if ext.eq_ignore_ascii_case("pdf") {
            Some(Self::Pdf)
        } else if ext.eq_ignore_ascii_case("docx") {
            Some(Self::Docx)
        } else {
            None
        }
    }

    pub(super) fn mime(self) -> &'static str {
        match self {
            Self::Pdf => crate::chat::PDF_MIME,
            Self::Docx => crate::chat::DOCX_MIME,
        }
    }

    pub(super) fn ext(self) -> &'static str {
        match self {
            Self::Pdf => "pdf",
            Self::Docx => "docx",
        }
    }

    pub(super) fn link_ext(self) -> &'static str {
        match self {
            Self::Pdf => "pdflink",
            Self::Docx => "docxlink",
        }
    }

    pub(super) fn label(self) -> &'static str {
        match self {
            Self::Pdf => "PDF",
            Self::Docx => "Word (.docx)",
        }
    }

    pub(super) fn magic(self, bytes: &[u8]) -> bool {
        match self {
            Self::Pdf => pdf_magic(bytes),
            Self::Docx => docx_magic(bytes),
        }
    }

    pub(super) fn valid_name(self, name: &str) -> bool {
        name.len() <= 255
            && name.trim() == name
            && !name.chars().any(|ch| ch.is_control() || "/\\:<>|\"?*".contains(ch))
            && name.rsplit_once('.').is_some_and(|(stem, ext)| {
                !stem.trim_matches(['.', ' ']).is_empty() && ext.eq_ignore_ascii_case(self.ext())
            })
    }
}

fn pdf_magic(bytes: &[u8]) -> bool {
    matches!(bytes, [b'%', b'P', b'D', b'F', b'-', b'0'..=b'9', b'.', b'0'..=b'9', ..])
}

fn docx_magic(bytes: &[u8]) -> bool {
    bytes.starts_with(b"PK\x03\x04")
}

pub(crate) fn attachment_chat_dir(state: &AppState, chat_id: &str) -> ApiResult<PathBuf> {
    let chat_id = Uuid::parse_str(chat_id)
        .map_err(|_| ApiError::new(StatusCode::BAD_REQUEST, "chat_id không hợp lệ"))?;
    let root = crate::core::paths::data_dir(&state.config_path).map_err(internal_error)?;
    Ok(root.join("attachments").join(chat_id.to_string()))
}

fn checked_chat_dir(dir: &FsPath, create: bool) -> ApiResult<PathBuf> {
    let root = dir.parent().and_then(FsPath::parent).ok_or_else(|| internal_error("missing data dir"))?;
    let mut expected = fs::canonicalize(root).map_err(internal_error)?;
    let chat_id = dir.file_name().ok_or_else(|| internal_error("missing chat id"))?;
    for part in [std::ffi::OsStr::new("attachments"), chat_id] {
        expected.push(part);
        if create {
            match fs::create_dir(&expected) {
                Ok(()) => {}
                Err(error) if error.kind() == std::io::ErrorKind::AlreadyExists => {}
                Err(error) => return Err(internal_error(error)),
            }
        }
        if fs::canonicalize(&expected).map_err(internal_error)? != expected || !expected.is_dir() {
            return Err(ApiError::new(StatusCode::BAD_REQUEST, "Thư mục đính kèm không hợp lệ"));
        }
    }
    Ok(expected)
}

/// Delete one chat's attachment directory recursively; a missing directory is already clean.
/// Only the UUID-scoped directory returned by `attachment_chat_dir` is ever removed.
pub(crate) async fn remove_chat_attachments(state: &AppState, chat_id: &str) -> ApiResult<()> {
    let directory = attachment_chat_dir(state, chat_id)?;
    let failure = || {
        ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Không thể xoá file đính kèm của chat",
        )
    };
    tokio::task::spawn_blocking(move || match fs::remove_dir_all(&directory) {
        Ok(()) => Ok(()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(error) => Err(error),
    })
    .await
    .map_err(|_| failure())?
    .map_err(|_| failure())
}

fn safe_file(path: &FsPath, parent: &FsPath) -> Option<PathBuf> {
    let canonical_parent = fs::canonicalize(parent).ok()?;
    let canonical = fs::canonicalize(path).ok()?;
    (canonical.starts_with(&canonical_parent) && canonical.is_file()).then_some(canonical)
}

fn internal_error(_: impl std::fmt::Display) -> ApiError {
    ApiError::new(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Không thể xử lý file đính kèm",
    )
}

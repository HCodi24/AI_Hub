use crate::{
    api::{attachments::image_type, ApiError, ApiResult},
    app::AppState,
};
use axum::{
    extract::{Query, State},
    http::{header, StatusCode},
    response::{IntoResponse, Response},
};
use std::{
    io::Read,
    path::{Path, PathBuf},
};

const MAX_IMAGE_BYTES: u64 = 20 * 1024 * 1024;

#[derive(serde::Deserialize)]
pub(crate) struct ImageQuery {
    path: String,
    #[serde(default)]
    folder: String,
    #[serde(default)]
    chat: String,
}

/// A local image an AI reply points at, so the chat can show it. Relative paths start at the chat's folder.
/// shortcut: any readable local image is served (same as read_file), restrict to the chat folder if the server is ever exposed.
pub(crate) async fn read_image(
    State(state): State<AppState>,
    Query(query): Query<ImageQuery>,
) -> ApiResult<Response> {
    let missing = || ApiError::new(StatusCode::NOT_FOUND, "Không tìm thấy ảnh");
    let base = if !query.folder.trim().is_empty() {
        PathBuf::from(query.folder.trim())
    } else {
        // A chat without a project runs in its own folder under the app data.
        let chat = uuid::Uuid::parse_str(&query.chat).map_err(|_| missing())?;
        crate::core::paths::data_dir(&state.config_path)
            .map_err(|_| missing())?
            .join("plain-chats")
            .join(chat.to_string())
    };
    let path = base.join(&query.path);
    let (mime, bytes) = tokio::task::spawn_blocking(move || read_image_file(&path))
        .await
        .ok()
        .flatten()
        .ok_or_else(missing)?;
    Ok((
        [
            (header::CONTENT_TYPE, mime),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            // An SVG opened on its own must not run scripts on the app's origin.
            (header::CONTENT_SECURITY_POLICY, "sandbox; default-src 'none'; style-src 'unsafe-inline'"),
            (header::CACHE_CONTROL, "max-age=60"),
        ],
        bytes,
    )
        .into_response())
}

pub(super) fn read_image_file(path: &Path) -> Option<(&'static str, Vec<u8>)> {
    let file = std::fs::File::open(path).ok()?;
    if !file.metadata().ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(MAX_IMAGE_BYTES + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > MAX_IMAGE_BYTES {
        return None;
    }
    let svg = path.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("svg"));
    let mime = if svg { "image/svg+xml" } else { image_type(&bytes)?.0 };
    Some((mime, bytes))
}

#[cfg(test)]
mod tests {
    #[test]
    fn serves_only_images() {
        let dir = std::env::temp_dir().join(format!("ai-hub-img-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("a.jpg"), [0xff, 0xd8, 0xff, 0]).unwrap();
        std::fs::write(dir.join("b.svg"), "<svg/>").unwrap();
        std::fs::write(dir.join("c.png"), "not an image").unwrap();
        let mime = |name: &str| super::read_image_file(&dir.join(name)).map(|found| found.0);
        assert_eq!(mime("a.jpg"), Some("image/jpeg"));
        assert_eq!(mime("b.svg"), Some("image/svg+xml"));
        assert_eq!(mime("c.png"), None);
        assert_eq!(mime("missing.png"), None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

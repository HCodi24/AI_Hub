use crate::api::{ApiError, ApiResult};
use axum::{
    extract::Query,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
};
use std::{io::Read, path::Path};

const MAX_MODEL_BYTES: u64 = 200 * 1024 * 1024;
/// CAD and mesh formats the preview panel's 3D viewer can open.
pub(crate) const MODEL_EXTENSIONS: [&str; 7] = ["step", "stp", "iges", "igs", "stl", "glb", "obj"];

#[derive(serde::Deserialize)]
pub(crate) struct ModelQuery {
    path: String,
}

/// Raw bytes of a local 3D model (STEP/IGES/STL/GLB/OBJ) for the preview panel's viewer.
/// shortcut: any readable local model is served (same as read_file), restrict to the chat folder if the server is ever exposed.
pub(crate) async fn read_model(Query(query): Query<ModelQuery>) -> ApiResult<Response> {
    let path = std::path::PathBuf::from(query.path.trim());
    let bytes = tokio::task::spawn_blocking(move || read_model_file(&path))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Không đọc được mô hình"))??;
    Ok((
        [
            (header::CONTENT_TYPE, "application/octet-stream"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            (header::CACHE_CONTROL, "no-cache"),
        ],
        bytes,
    )
        .into_response())
}

pub(super) fn read_model_file(path: &Path) -> ApiResult<Vec<u8>> {
    let supported = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| MODEL_EXTENSIONS.iter().any(|known| ext.eq_ignore_ascii_case(known)));
    if !supported {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Không phải file mô hình 3D"));
    }
    let missing = || ApiError::new(StatusCode::NOT_FOUND, "Không tìm thấy mô hình");
    let file = std::fs::File::open(path).map_err(|_| missing())?;
    if !file.metadata().map_err(|_| missing())?.is_file() {
        return Err(missing());
    }
    let mut bytes = Vec::new();
    file.take(MAX_MODEL_BYTES + 1).read_to_end(&mut bytes).map_err(|_| missing())?;
    if bytes.len() as u64 > MAX_MODEL_BYTES {
        return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, "Mô hình lớn hơn 200 MB"));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    #[test]
    fn serves_only_model_files() {
        let dir = std::env::temp_dir().join(format!("ai-hub-model-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("part.STEP"), "ISO-10303-21;").unwrap();
        std::fs::write(dir.join("notes.txt"), "text").unwrap();
        let read = |name: &str| super::read_model_file(&dir.join(name)).ok();
        assert_eq!(read("part.STEP").as_deref(), Some(&b"ISO-10303-21;"[..]));
        assert_eq!(read("notes.txt"), None);
        assert_eq!(read("missing.stl"), None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

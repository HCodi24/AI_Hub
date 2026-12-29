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
    #[serde(default)]
    native: bool,
}

/// Raw bytes of a local 3D model (STEP/IGES/STL/GLB/OBJ) for the preview panel's viewer.
/// shortcut: any readable local model is served (same as read_file), restrict to the chat folder if the server is ever exposed.
pub(crate) async fn read_model(Query(query): Query<ModelQuery>) -> ApiResult<Response> {
    let path = std::path::PathBuf::from(query.path.trim());
    let preview = query.native && is_step(&path);
    let bytes = tokio::task::spawn_blocking(move || read_model_file(&path))
        .await
        .map_err(|_| ApiError::new(StatusCode::INTERNAL_SERVER_ERROR, "Không đọc được mô hình"))??;
    // Return the exact source used by OCCT for export and style recovery.
    // Streaming the two buffers avoids another assembly-sized allocation.
    if preview && bytes.len() > 32 * 1024 * 1024 && cfg!(feature = "native-step") {
        let source = axum::body::Bytes::from(bytes);
        let packet = crate::api::cad::native_step::disk_packet(source.clone()).await;
        let length = source.len();
        let chunks = [source, packet].map(Ok::<_, std::convert::Infallible>);
        return Ok(Response::builder()
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .header(header::X_CONTENT_TYPE_OPTIONS, "nosniff")
            .header(header::CACHE_CONTROL, "no-store")
            .header("x-step-source-length", length)
            .body(axum::body::Body::from_stream(futures_util::stream::iter(chunks)))
            .unwrap());
    }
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

fn is_step(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()).is_some_and(|e|
        e.eq_ignore_ascii_case("step") || e.eq_ignore_ascii_case("stp"))
}

pub(super) fn read_model_file(path: &Path) -> ApiResult<Vec<u8>> {
    let project = path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("mscad"));
    let supported = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| MODEL_EXTENSIONS.iter().any(|known| ext.eq_ignore_ascii_case(known)));
    if !project && !supported {
        return Err(ApiError::new(StatusCode::BAD_REQUEST, "Không phải file mô hình 3D"));
    }
    let missing = || ApiError::new(StatusCode::NOT_FOUND, "Không tìm thấy mô hình");
    let file = std::fs::File::open(path).map_err(|_| missing())?;
    if !file.metadata().map_err(|_| missing())?.is_file() {
        return Err(missing());
    }
    let mut bytes = Vec::new();
    let limit = if project { 64 * 1024 * 1024 } else if is_step(path) { 500 * 1024 * 1024 } else { MAX_MODEL_BYTES };
    file.take(limit + 1).read_to_end(&mut bytes).map_err(|_| missing())?;
    if bytes.len() as u64 > limit {
        return Err(ApiError::new(StatusCode::PAYLOAD_TOO_LARGE, format!("Mô hình lớn hơn {} MiB", limit / 1024 / 1024)));
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    #[test]
    #[ignore = "Set MSCAD_TEST_FILES to a list of local project paths"]
    fn read_linked_mscad_projects() {
        let paths = std::env::var_os("MSCAD_TEST_FILES").unwrap();
        for path in std::env::split_paths(&paths) {
            let bytes = super::read_model_file(&path).unwrap();
            let manifest = mutis_cad::io::read(&bytes).unwrap();
            let json: serde_json::Value = serde_json::from_slice(&manifest).unwrap();
            let parts = json["history"]["current"]["parts"].as_array().unwrap();
            println!("{}: {} parts", path.display(), parts.len());
            assert!(!parts.is_empty());
        }
    }

    #[test]
    fn serves_only_model_files() {
        let dir = std::env::temp_dir().join(format!("ai-hub-model-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("part.STEP"), "ISO-10303-21;").unwrap();
        std::fs::write(dir.join("notes.txt"), "text").unwrap();
        std::fs::write(dir.join("model.MSCAD"), b"PK\x03\x04\0").unwrap();
        let read = |name: &str| super::read_model_file(&dir.join(name)).ok();
        assert_eq!(read("part.STEP").as_deref(), Some(&b"ISO-10303-21;"[..]));
        assert_eq!(read("notes.txt"), None);
        assert_eq!(read("model.MSCAD").as_deref(), Some(&b"PK\x03\x04\0"[..]));
        assert_eq!(read("missing.stl"), None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

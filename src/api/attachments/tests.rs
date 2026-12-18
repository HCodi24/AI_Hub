use super::image::{decode_base64, ext_for_mime, image_type, mime_for_ext};
use super::*;

#[test]
fn validates_image_magic_bytes() {
    for (bytes, mime) in [
        (b"\x89PNG\r\n\x1a\nxx".as_slice(), "image/png"),
        (&[0xff, 0xd8, 0xff, 1], "image/jpeg"),
        (b"RIFFxxxxWEBP".as_slice(), "image/webp"),
        (b"GIF89a".as_slice(), "image/gif"),
    ] {
        assert_eq!(image_type(bytes).map(|v| v.0), Some(mime));
    }
    assert!(image_type(b"not a png").is_none());
}
#[test]
fn base64_roundtrip() {
    let bytes = b"image bytes";
    assert_eq!(
        decode_base64(&encode_base64(bytes), MAX_IMAGE_BYTES).as_deref(),
        Some(bytes.as_slice())
    );
}
#[test]
fn serves_only_files_inside_chat_dir() {
    let temp = std::env::temp_dir().join(format!("ai-hub-attachments-{}", Uuid::new_v4()));
    let dir = temp.join("chat");
    fs::create_dir_all(&dir).unwrap();
    let outside = temp.join("outside.png");
    fs::write(&outside, b"x").unwrap();
    let link = dir.join("link.png");
    #[cfg(unix)]
    std::os::unix::fs::symlink(&outside, &link).unwrap();
    #[cfg(windows)]
    std::os::windows::fs::symlink_file(&outside, &link).unwrap();
    assert!(safe_file(&link, &dir).is_none());
    let _ = fs::remove_dir_all(temp);
}

#[test]
fn image_mime_and_extension_mappings_are_inverses() {
    for (mime, ext) in [
        ("image/png", "png"),
        ("image/jpeg", "jpg"),
        ("image/webp", "webp"),
        ("image/gif", "gif"),
    ] {
        assert_eq!(ext_for_mime(mime), Some(ext));
        assert_eq!(mime_for_ext(ext), Some(mime));
    }
    assert_eq!(ext_for_mime("image/svg+xml"), None);
    assert_eq!(mime_for_ext("jpeg"), None);
}

#[test]
fn rejects_invalid_base64() {
    for input in ["AAA", "AA?=", "A==="] {
        assert!(decode_base64(input, MAX_IMAGE_BYTES).is_none(), "{input}");
    }
}

#[tokio::test]
async fn pdf_upload_validates_and_resolves_only_within_its_chat() {
    use axum::{extract::{Path, State}, http::header, Json};
    use serde_json::json;

    let root = std::env::temp_dir().join(format!("mutis-pdf-{}", Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    let mut config = crate::config::Config::seeded();
    config.mcp_servers.clear();
    let state = AppState::new(config, root.join("config.json"), root.join("chats"), None, 0);
    let chat_id = Uuid::new_v4().to_string();
    let send = |name: &str, bytes: &[u8]| {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(header::CONTENT_TYPE, crate::chat::PDF_MIME.parse().unwrap());
        let query = serde_json::from_value(json!({"chat_id": chat_id, "name": name})).unwrap();
        super::upload_pdf(State(state.clone()), axum::extract::Query(query), headers, axum::body::Body::from(bytes.to_vec()))
    };
    let pdf = b"%PDF-1.7\nprivate test content";
    assert_eq!(send("bao cao.pdf", pdf).await.err().unwrap().message, DOCSIFT_DISABLED);
    state.config.write().await.mcp_servers.push(crate::config::McpServerConfig {
        name: crate::config::DOCS_SERVER.into(), enabled: true, ..Default::default()
    });
    assert_eq!(send("../bao cao.pdf", pdf).await.err().unwrap().status, StatusCode::BAD_REQUEST);
    assert_eq!(send("bao cao.pdf", b"fake PDF").await.err().unwrap().status, StatusCode::BAD_REQUEST);
    let Json(uploaded) = send("Báo cáo.PDF", pdf).await.unwrap();
    let uploaded = serde_json::to_value(uploaded).unwrap();
    let input = serde_json::from_value(json!({
        "id": uploaded["id"], "mime": uploaded["mime"], "name": "Báo cáo.PDF",
        "path": "untrusted-client-path",
    })).unwrap();
    let files = resolve_message_attachments(&state, &chat_id, &[input]).unwrap();
    assert_eq!(files[0].name, "Báo cáo.PDF");
    assert!(FsPath::new(&files[0].path).is_absolute());
    assert_eq!(fs::read(&files[0].path).unwrap(), pdf);
    let prompt = crate::chat::document_prompt(&files);
    assert!(prompt.contains("docsift") && prompt.contains("Báo cáo.PDF"));
    assert!(prompt.contains(&serde_json::to_string(&files[0].path).unwrap()));
    assert!(!prompt.contains("private test content"));
    assert!(resolve_message_attachments(&state, &Uuid::new_v4().to_string(), &files).is_err());
    let response = serve(State(state), Path((chat_id, format!("{}.pdf", files[0].id)))).await.unwrap();
    assert_eq!(response.headers()[header::CONTENT_TYPE], crate::chat::PDF_MIME);
    assert_eq!(response.headers()[header::CONTENT_DISPOSITION], "attachment");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn image_size_limit_fits_in_the_upload_route() {
    assert!(MAX_IMAGE_BYTES.div_ceil(3) * 4 + 1024 < UPLOAD_BODY_LIMIT);
    assert_eq!(decode_base64("AQI=", 2), Some(vec![1, 2]));
    assert_eq!(decode_base64("AQID", 2), None);
}

#[test]
fn accepts_a_file_inside_the_chat_dir() {
    let dir = std::env::temp_dir().join(format!("ai-hub-attachments-{}", Uuid::new_v4()));
    fs::create_dir(&dir).unwrap();
    let file = dir.join("inside.png");
    fs::write(&file, b"x").unwrap();

    let expected = fs::canonicalize(&file);
    let found = safe_file(&file, &dir);
    fs::remove_file(&file).unwrap();
    fs::remove_dir(&dir).unwrap();

    assert_eq!(found, Some(expected.unwrap()));
}

#[tokio::test]
async fn docx_upload_validates_and_resolves_only_within_its_chat() {
    use axum::{extract::{Path, State}, http::header, Json};
    use serde_json::json;

    let root = std::env::temp_dir().join(format!("mutis-docx-{}", Uuid::new_v4()));
    fs::create_dir_all(&root).unwrap();
    let mut config = crate::config::Config::seeded();
    config.mcp_servers.clear();
    let state = AppState::new(config, root.join("config.json"), root.join("chats"), None, 0);
    let chat_id = Uuid::new_v4().to_string();
    let send = |name: &str, bytes: &[u8]| {
        let mut headers = axum::http::HeaderMap::new();
        headers.insert(header::CONTENT_TYPE, crate::chat::DOCX_MIME.parse().unwrap());
        let query = serde_json::from_value(json!({"chat_id": chat_id, "name": name})).unwrap();
        super::upload_document(State(state.clone()), axum::extract::Query(query), headers, axum::body::Body::from(bytes.to_vec()))
    };
    let docx = b"PK\x03\x04\x14\x00\x00\x00fake-docx-zip-bytes";
    assert_eq!(send("hop dong.docx", docx).await.err().unwrap().message, DOCSIFT_DISABLED);
    state.config.write().await.mcp_servers.push(crate::config::McpServerConfig {
        name: crate::config::DOCS_SERVER.into(), enabled: true, ..Default::default()
    });
    assert_eq!(send("../hop dong.docx", docx).await.err().unwrap().status, StatusCode::BAD_REQUEST);
    assert_eq!(send("hop dong.pdf", docx).await.err().unwrap().status, StatusCode::BAD_REQUEST);
    assert_eq!(send("hop dong.docx", b"not a zip").await.err().unwrap().status, StatusCode::BAD_REQUEST);
    let Json(uploaded) = send("Hợp đồng.DOCX", docx).await.unwrap();
    let uploaded = serde_json::to_value(uploaded).unwrap();
    let input = serde_json::from_value(json!({
        "id": uploaded["id"], "mime": uploaded["mime"], "name": "Hợp đồng.DOCX",
        "path": "untrusted-client-path",
    })).unwrap();
    let files = resolve_message_attachments(&state, &chat_id, &[input]).unwrap();
    assert_eq!(files[0].name, "Hợp đồng.DOCX");
    assert!(FsPath::new(&files[0].path).is_absolute());
    assert_eq!(fs::read(&files[0].path).unwrap(), docx);
    let prompt = crate::chat::document_prompt(&files);
    assert!(prompt.contains("docsift") && prompt.contains("Hợp đồng.DOCX"));
    assert!(prompt.contains(&serde_json::to_string(&files[0].path).unwrap()));
    assert!(resolve_message_attachments(&state, &Uuid::new_v4().to_string(), &files).is_err());
    let response = serve(State(state), Path((chat_id, format!("{}.docx", files[0].id)))).await.unwrap();
    assert_eq!(response.headers()[header::CONTENT_TYPE], crate::chat::DOCX_MIME);
    assert_eq!(response.headers()[header::CONTENT_DISPOSITION], "attachment");
    fs::remove_dir_all(root).unwrap();
}

#[test]
fn a_linked_pdf_or_docx_stays_where_it_is_and_only_valid_documents_can_be_linked() {
    let root = std::env::temp_dir().join(format!("mutis-link-{}", uuid::Uuid::new_v4()));
    std::fs::create_dir_all(&root).unwrap();
    let pdf = root.join("ban ve.pdf");
    std::fs::write(&pdf, b"%PDF-1.7\nbody").unwrap();
    let fake_pdf = root.join("gia.pdf");
    std::fs::write(&fake_pdf, b"not a pdf").unwrap();
    let docx = root.join("ho so.docx");
    std::fs::write(&docx, b"PK\x03\x04\x14\x00\x00\x00word-body").unwrap();
    let fake_docx = root.join("gia.docx");
    std::fs::write(&fake_docx, b"not a docx").unwrap();
    let chat = root.join("attachments").join(uuid::Uuid::new_v4().to_string());

    assert!(super::link::create_link(&chat, &fake_pdf).is_err());
    assert!(super::link::create_link(&chat, &fake_docx).is_err());

    let Ok((id, name, kind)) = super::link::create_link(&chat, &pdf) else { panic!("a real PDF is linked") };
    assert_eq!(name, "ban ve.pdf");
    assert_eq!(kind, DocKind::Pdf);
    let id = uuid::Uuid::parse_str(&id).unwrap();
    let target = super::link::linked_document(&chat, id, DocKind::Pdf).unwrap();
    assert_eq!(std::fs::read(target).unwrap(), std::fs::read(&pdf).unwrap());
    assert!(!chat.join(format!("{id}.pdf")).exists(), "no copy is made");
    std::fs::remove_file(&pdf).unwrap();
    assert!(super::link::linked_document(&chat, id, DocKind::Pdf).is_none(), "a moved file is reported missing");

    let Ok((doc_id, doc_name, doc_kind)) = super::link::create_link(&chat, &docx) else { panic!("a real DOCX is linked") };
    assert_eq!(doc_name, "ho so.docx");
    assert_eq!(doc_kind, DocKind::Docx);
    let doc_id = uuid::Uuid::parse_str(&doc_id).unwrap();
    let doc_target = super::link::linked_document(&chat, doc_id, DocKind::Docx).unwrap();
    assert_eq!(std::fs::read(doc_target).unwrap(), std::fs::read(&docx).unwrap());
    assert!(!chat.join(format!("{doc_id}.docx")).exists(), "no copy is made");
    std::fs::remove_file(&docx).unwrap();
    assert!(super::link::linked_document(&chat, doc_id, DocKind::Docx).is_none(), "a moved docx is reported missing");
    std::fs::remove_dir_all(root).unwrap();
}

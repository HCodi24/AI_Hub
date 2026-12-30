use super::action::events;
use axum::response::sse::Event;

#[tokio::test]
#[ignore = "requires the internal Windows bundle and the sibling SpaceSift checkout"]
async fn spacesift_package_api() {
    use crate::{app::AppState, config};
    use axum::{
        extract::{Path, State},
        Json,
    };
    use std::{fs, path::PathBuf};
    let repo = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let source = repo.parent().unwrap().join("SpaceSift");
    let dir = repo
        .join("target")
        .join(format!("spacesift-test-{}", uuid::Uuid::new_v4()));
    let mut cfg = config::Config::seeded();
    cfg.mcp_servers.clear();
    config::register_spacesift(&mut cfg.mcp_servers, &source);
    let state = AppState::new(cfg, dir.join("config.json"), dir.join("chats"), None, 0);
    let action = |id: &'static str| {
        let state = state.clone();
        async move {
            let res = super::extension_action(
                State(state),
                Path(("spacesift".into(), id.into())),
                Json(serde_json::from_str("{}").unwrap()),
            )
            .await
            .ok()
            .unwrap();
            assert_eq!(res.status(), 200);
            let body = axum::body::to_bytes(res.into_body(), 65536).await.unwrap();
            String::from_utf8(body.to_vec()).unwrap()
        }
    };
    let success = |body: String| assert!(body.contains(r#""ok":true"#), "{body}");
    success(action("migrate").await);
    let a = dir.join("tools/spacesift/a");
    let b = dir.join("tools/spacesift/b");
    assert!(a.join("DirectML.dll").symlink_metadata().unwrap().is_file());
    success(action("stop").await);
    assert!(!state.config.read().await.mcp_servers[0].enabled);
    success(action("start").await);
    {
        let mut server = state.config.read().await.mcp_servers[0].clone();
        for (i, name) in ["11794","13367","14297","14842","14919"].iter().enumerate() {
            let file = source.join(format!("eval/images/{name}.jpg"));
            assert!(file.is_file());
            server.args.extend(["--image".into(),i.to_string(),file.to_string_lossy().into_owned()]);
        }
        let mut client = crate::providers::mcp::McpClient::start(&server,dir.to_str().unwrap()).await.unwrap();
        let tools = client.list_tools().await.unwrap();
        assert!(tools.iter().any(|t| t.name=="reconstruct_views" && t.read_only));
        let raw = client.call("analyze_image",serde_json::json!({"image_id":"4"})).await.unwrap();
        assert_eq!(serde_json::from_str::<serde_json::Value>(&raw).unwrap()["image_id"],"4");
    }
    let spec = fs::read_to_string(a.join("spacesift.json")).unwrap();
    let mut previous: serde_json::Value = serde_json::from_str(&spec).unwrap();
    previous["exe"] = serde_json::json!("2ae79f875d71775a92b251b691f866a8023bb979d3d4d1317dfbfcab4b4df033");
    fs::write(a.join("spacesift.json"), previous.to_string()).unwrap();
    success(action("upgrade").await);
    let saved = fs::read(&state.config_path).unwrap();
    assert!(action("rollback").await.contains(r#""ok":false"#));
    assert_eq!(saved, fs::read(&state.config_path).unwrap());
    fs::write(a.join("spacesift.json"), spec).unwrap();
    fs::write(a.join("model.onnx"), b"partial").unwrap();
    assert!(action("rollback").await.contains(r#""ok":false"#));
    assert_eq!(saved, fs::read(&state.config_path).unwrap());
    fs::copy(b.join("model.onnx"), a.join("model.onnx")).unwrap();
    success(action("rollback").await);
    assert_eq!(
        PathBuf::from(&state.config.read().await.mcp_servers[0].command),
        a.join("spacesift.exe")
    );
    success(action("uninstall").await);
    assert!(!a.exists() && !b.exists());
    assert!(state.config.read().await.mcp_servers.is_empty());
    assert!(source.join("models/model.onnx").is_file());
    assert!(action("rollback").await.contains(r#""ok":false"#));
    let local = dir.join("tools/spacesift/model.onnx");
    fs::copy(source.join("models/model.onnx"), &local).unwrap();
    success(action("install").await);
    assert!(a.join("spacesift.exe").is_file());
    success(action("uninstall").await);
    assert!(local.is_file());
    drop(state);
    fs::remove_dir_all(dir).unwrap();
}

#[test]
fn ansi_sequences_are_removed() {
    assert_eq!(crate::core::text::strip_ansi("\x1b[31mred\x1b[0m"), "red");
}
#[test]
fn backup_timestamp_has_required_shape() {
    let stamp = super::backup::backup_timestamp();
    assert_eq!(stamp.len(), 15);
    assert_eq!(stamp.as_bytes()[8], b'-');
}

#[test]
fn backup_timestamp_formats_fixed_utc_time() {
    assert_eq!(
        super::backup::format_backup_timestamp(951_793_445),
        "20000229-030405"
    );
}

#[test]
fn maps_action_output_to_sse_events() {
    for (input, expected) in [
        (Ok("line".into()), vec![("log", r#""line""#)]),
        (Err(String::new()), vec![("done", r#"{"ok":true}"#)]),
        (
            Err("failed".into()),
            vec![
                ("error", r#"{"message":"failed"}"#),
                ("done", r#"{"ok":false}"#),
            ],
        ),
    ] {
        let expected = expected
            .into_iter()
            .map(|(name, data)| Event::default().event(name).data(data))
            .collect::<Vec<_>>();
        assert_eq!(format!("{:?}", events(input)), format!("{expected:?}"));
    }
}

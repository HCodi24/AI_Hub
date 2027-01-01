use super::batch::parse_batch;
use super::http::{command_request, resolve_base_url_from};
use super::*;

fn s(items: &[&str]) -> Vec<String> {
    items.iter().map(|v| (*v).to_string()).collect()
}

#[test]
fn parses_all_supported_desktop_commands() {
    assert_eq!(parse_args(&s(&["help"])).unwrap(), CliCommand::Help);
    assert_eq!(parse_args(&s(&["--help"])).unwrap(), CliCommand::Help);
    assert_eq!(parse_args(&s(&["status"])).unwrap(), CliCommand::Status);
    assert_eq!(parse_args(&s(&["windows"])).unwrap(), CliCommand::Windows);
    assert_eq!(parse_args(&s(&["open", "chrome"])).unwrap(), CliCommand::Open { app: "chrome".into() });
    assert!(parse_args(&s(&["open"])).is_err());
    assert!(parse_args(&s(&["open", "a", "b"])).is_err());
    assert_eq!(
        parse_args(&s(&["preview", "--app", "notepad"])).unwrap(),
        CliCommand::Preview { app: "notepad".into(), seconds: None }
    );
    assert!(parse_args(&s(&["preview"])).is_err());
    assert_eq!(parse_args(&s(&["preview", "--screen"])).unwrap(), CliCommand::PreviewScreen { seconds: None });
    assert_eq!(
        parse_args(&s(&["preview", "--screen", "--seconds", "5"])).unwrap(),
        CliCommand::PreviewScreen { seconds: Some(5) }
    );
    for bad in [&["preview", "--screen", "--seconds", "0"][..], &["preview", "--seconds", "5"], &["preview", "--screen", "--app", "x"]] {
        assert!(parse_args(&s(bad)).is_err(), "{bad:?}");
    }
    assert_eq!(parse_args(&s(&["stop"])).unwrap(), CliCommand::Stop);

    assert_eq!(
        parse_args(&s(&["snapshot"])).unwrap(),
        CliCommand::Snapshot {
            app: None,
            window: None,
            interactive: true,
            max_elements: None,
            find: None,
            role: None,
            wait: None,
        }
    );
    assert_eq!(
        parse_args(&s(&["snapshot", "--app", "chrome", "--all", "--max", "600"])).unwrap(),
        CliCommand::Snapshot {
            app: Some("chrome".into()),
            window: None,
            interactive: false,
            find: None,
            role: None,
            wait: None,
            max_elements: Some(600),
        }
    );
    assert_eq!(
        parse_args(&s(&["snapshot", "--window", "Notepad"])).unwrap(),
        CliCommand::Snapshot {
            app: None,
            window: Some("Notepad".into()),
            interactive: true,
            max_elements: None,
            find: None,
            role: None,
            wait: None,
        }
    );

    assert_eq!(
        parse_args(&s(&[
            "click",
            "e3",
            "--snapshot",
            "abc123",
            "--button",
            "right",
            "--double"
        ]))
        .unwrap(),
        CliCommand::ClickRef {
            snapshot: "abc123".into(),
            ref_id: "e3".into(),
            button: Some("right".into()),
            double: true,
        }
    );
    assert_eq!(
        parse_args(&s(&["click", "--x", "-120", "--y", "450"])).unwrap(),
        CliCommand::ClickPoint {
            x: -120,
            y: 450,
            button: None,
            double: false,
        }
    );

    assert_eq!(
        parse_args(&s(&["type", "Xin chào", "--ref", "e2", "--snapshot", "s1"])).unwrap(),
        CliCommand::Type {
            text: "Xin chào".into(),
            snapshot: Some("s1".into()),
            ref_id: Some("e2".into()),
            locate: None,
        }
    );
    assert_eq!(
        parse_args(&s(&["type", "--", "-flag-like"])).unwrap(),
        CliCommand::Type {
            text: "-flag-like".into(),
            snapshot: None,
            ref_id: None,
            locate: None,
        }
    );

    assert_eq!(
        parse_args(&s(&["press", "Ctrl+Shift+T"])).unwrap(),
        CliCommand::Press {
            key: "Ctrl+Shift+T".into(),
            snapshot: None,
            ref_id: None,
        }
    );

    assert_eq!(
        parse_args(&s(&["press", "Ctrl+N", "--ref", "e3", "--snapshot", "s1"])).unwrap(),
        CliCommand::Press {
            key: "Ctrl+N".into(),
            snapshot: Some("s1".into()),
            ref_id: Some("e3".into()),
        }
    );

    assert_eq!(
        parse_args(&s(&[
            "scroll",
            "--dx",
            "-2",
            "--dy",
            "5",
            "--ref",
            "e9",
            "--snapshot",
            "s2"
        ]))
        .unwrap(),
        CliCommand::Scroll {
            dx: Some(-2),
            dy: Some(5),
            snapshot: Some("s2".into()),
            ref_id: Some("e9".into()),
            locate: None,
        }
    );
}

#[test]
fn parses_snapshot_find_and_sends_it_to_the_server() {
    let command = parse_args(&s(&["snapshot", "--find", "Lưu tệp", "--max", "1"])).unwrap();
    assert_eq!(
        command_request(&command).2,
        Some(json!({ "interactive": true, "find": "Lưu tệp", "max_elements": 1 }))
    );
    assert!(parse_args(&s(&["snapshot", "--find"])).is_err());

    let command = parse_args(&s(&["snapshot", "--find", "search|tìm", "--role", "edit|combobox"])).unwrap();
    assert_eq!(
        command_request(&command).2,
        Some(json!({ "interactive": true, "find": "search|tìm", "role": "edit|combobox" }))
    );
}

#[test]
fn actions_accept_find_instead_of_a_ref() {
    let command = parse_args(&s(&["click", "--find", "Lưu|Save", "--role", "button", "--app", "notepad"])).unwrap();
    assert_eq!(
        command_request(&command),
        ("POST", "/api/desktop/click", Some(json!({ "find": "Lưu|Save", "role": "button", "app": "notepad" })))
    );
    let command = parse_args(&s(&["type", "xin chào", "--find", "search"])).unwrap();
    assert_eq!(command_request(&command).2, Some(json!({ "text": "xin chào", "find": "search" })));
    let command = parse_args(&s(&["scroll", "--dy", "2", "--role", "document"])).unwrap();
    assert_eq!(command_request(&command).2, Some(json!({ "dy": 2, "role": "document" })));
    for bad in [
        &["click", "e1", "--snapshot", "s1", "--find", "x"][..],
        &["type", "a", "--ref", "e1", "--snapshot", "s1", "--find", "x"],
        &["press", "Enter", "--find", "x"],
        &["scroll", "--find"],
        &["type", "a", "--app", "chrome"],
    ] {
        assert!(parse_args(&s(bad)).is_err(), "{bad:?}");
    }
    let command = parse_args(&s(&["click", "--find", "Hợp đồng", "--wait", "8"])).unwrap();
    assert_eq!(command_request(&command).2, Some(json!({ "find": "Hợp đồng", "wait": 8 })));
    let command = parse_args(&s(&["snapshot", "--find", "Tổng quan", "--wait", "5"])).unwrap();
    assert_eq!(command_request(&command).2, Some(json!({ "interactive": true, "find": "Tổng quan", "wait": 5 })));
    for bad in [&["click", "e1", "--snapshot", "s1", "--wait", "3"][..], &["snapshot", "--wait", "3"], &["click", "--find", "x", "--wait", "99"]] {
        assert!(parse_args(&s(bad)).is_err(), "{bad:?}");
    }
    // An app next to a ref is dropped, not refused.
    assert_eq!(
        parse_args(&s(&["click", "e1", "--snapshot", "s1", "--app", "msedge"])).unwrap(),
        parse_args(&s(&["click", "e1", "--snapshot", "s1"])).unwrap()
    );
}

#[test]
fn parses_batch_steps_in_order() {
    let commands =
        parse_batch(r#"[["click","e3","--snapshot","s1"],["type","hello"],["press","Enter"]]"#)
            .unwrap();
    assert_eq!(
        commands,
        vec![
            parse_args(&s(&["click", "e3", "--snapshot", "s1"])).unwrap(),
            parse_args(&s(&["type", "hello"])).unwrap(),
            parse_args(&s(&["press", "Enter"])).unwrap(),
        ]
    );
}

#[test]
fn rejects_the_entire_batch_when_a_step_is_invalid() {
    for input in [
        r#"[["windows"],["batch","-"]]"#,
        r#"[["windows"],["--help"]]"#,
        r#"[["windows"],["click","e3"]]"#,
        r#"[["windows"],["press",42]]"#,
    ] {
        let error = parse_batch(input).unwrap_err();
        assert_eq!(error["error"]["code"], "INVALID_INPUT");
        assert_eq!(error["error"]["step"], 2);
        assert_eq!(error["data"]["results"], json!([]));
    }
}

#[test]
fn rejects_batches_longer_than_twenty_steps() {
    let steps = vec![["windows"]; 21];
    let error = parse_batch(&json!(steps).to_string()).unwrap_err();
    assert_eq!(error["error"]["step"], 21);
}

#[test]
fn rejects_forbidden_and_invalid_cli_arguments() {
    for bad in [
        s(&[]),
        s(&["grant"]),
        s(&["revoke"]),
        s(&["resume"]),
        s(&["unknown"]),
        s(&["status", "extra"]),
        s(&["snapshot", "--app", "a", "--window", "b"]),
        s(&["snapshot", "--max", "0"]),
        s(&["click", "e1"]),
        s(&["click", "--x", "10"]),
        s(&["click", "e1", "--snapshot", "s1", "--x", "10", "--y", "20"]),
        s(&["click", "--x", "10", "--y", "20", "--button", "extra"]),
        s(&["type"]),
        s(&["type", "hi", "--ref", "e1"]),
        s(&["press"]),
        s(&["press", "a", "b"]),
        s(&["press", "Enter", "--ref", "e1"]),
        s(&["press", "Enter", "--app", "notepad"]),
        s(&["scroll", "--dy", "abc"]),
        s(&["scroll", "--ref", "e1"]),
    ] {
        assert!(parse_args(&bad).is_err(), "expected error for {bad:?}");
    }
}

#[test]
fn resolves_base_url_in_documented_priority_order() {
    // 1. AI_HUB_URL wins over everything.
    assert_eq!(
        resolve_base_url_from(
            Some("http://127.0.0.1:9000/"),
            Some("8111"),
            Some("http://127.0.0.1:8222")
        ),
        "http://127.0.0.1:9000"
    );

    // 2. AI_HUB_PORT wins when AI_HUB_URL is absent/empty.
    assert_eq!(
        resolve_base_url_from(Some("  "), Some("8111"), Some("http://127.0.0.1:8222")),
        "http://127.0.0.1:8111"
    );

    // 3. desktop-endpoint.txt wins when env vars are absent/invalid.
    assert_eq!(
        resolve_base_url_from(None, Some("not-a-port"), Some("http://127.0.0.1:8222/\n")),
        "http://127.0.0.1:8222"
    );

    // 4. Fallback default port 7878.
    assert_eq!(
        resolve_base_url_from(None, None, None),
        "http://127.0.0.1:7878"
    );
    assert_eq!(
        resolve_base_url_from(None, Some("0"), Some("   \n")),
        "http://127.0.0.1:7878"
    );
}

#[test]
fn request_payloads_match_api_contract() {
    let (method, path, body) = command_request(&CliCommand::ClickRef {
        snapshot: "snap1".into(),
        ref_id: "e4".into(),
        button: Some("middle".into()),
        double: true,
    });
    assert_eq!(method, "POST");
    assert_eq!(path, "/api/desktop/click");
    assert_eq!(
        body.unwrap(),
        json!({
            "snapshot": "snap1",
            "ref": "e4",
            "button": "middle",
            "double": true
        })
    );

    let err_val = error_envelope(DesktopError::InvalidInput("bad".into()));
    assert_eq!(err_val["ok"], Value::Bool(false));
    assert_eq!(err_val["error"]["code"], json!("INVALID_INPUT"));
}

use std::time::Duration;

use axum::{
    body::to_bytes,
    http::{
        header::{HeaderValue, HOST, ORIGIN},
        HeaderMap, StatusCode,
    },
    response::Response,
    Json,
};
use serde_json::{json, Value};

use super::actions::{parse_mouse_button, parse_scroll_deltas, MouseButton, DEFAULT_SCROLL_DY};
use super::locate::{
    no_match_note, parse_click_target, parse_locator, parse_pick, pick_one, ClickTarget, Locator, Pick, Query,
    MAX_WAIT_SECS,
};
use super::shared::{err_response, ok_response};
use super::snapshot::SnapshotDto;
use super::*;
use crate::api::local_host::origin_authority_matches_host;
use crate::features::desktop::{
    scope::Scope,
    set_stop,
    uia::{self, Snapshot, Target},
    DesktopError,
};


async fn read_json(resp: Response) -> (StatusCode, Value) {
    let status = resp.status();
    let bytes = to_bytes(resp.into_body(), 64 * 1024).await.unwrap();
    let json: Value = serde_json::from_slice(&bytes).unwrap();
    (status, json)
}

#[test]
fn snapshot_find_matches_name_or_value_before_limiting_and_preserves_refs() {
    let element = |reference: &str, name: &str, value: Option<&str>| uia::Element {
        ref_id: reference.into(),
        role: "edit".into(),
        name: name.into(),
        value: value.map(str::to_owned),
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        enabled: true,
        interactive: true,
        app: "notepad".into(),
        pid: 1,
        offscreen: false,
    };
    let snap = Snapshot {
        id: "s1".into(),
        app: "notepad".into(),
        window_title: "Notepad".into(),
        elements: vec![
            element("e1", "Other", None),
            element("e2", "LƯU tệp", None),
            element("e3", "Text editor", Some("đã lưu")),
        ],
    };
    let filtered = SnapshotDto::new(snap.clone(), &Query::new(Some("lưu"), None), 3, 100);
    assert_eq!(filtered.id, "s1");
    assert_eq!(filtered.count, 2);
    assert!(!filtered.truncated);
    assert_eq!(
        filtered.elements,
        [r#"e2 edit "LƯU tệp""#, r#"e3 edit "Text editor" value="đã lưu""#]
    );

    let limited = SnapshotDto::new(snap.clone(), &Query::new(Some("LƯU"), None), 1, 100);
    assert_eq!(limited.count, 1);
    assert!(limited.truncated);
    assert_eq!(limited.elements, [r#"e2 edit "LƯU tệp""#]);

    let capture_limited = SnapshotDto::new(snap.clone(), &Query::new(Some("missing"), None), 1, 3);
    assert_eq!(capture_limited.count, 0);
    assert!(capture_limited.truncated);
    assert!(capture_limited.note.unwrap().starts_with("0 trong 3 "));

    let any = SnapshotDto::new(snap, &Query::new(Some("other| tệp |"), Some("edit")), 10, 100);
    assert_eq!(any.count, 2);
    assert!(any.note.is_none());
}

#[test]
fn find_acts_only_on_exactly_one_match() {
    let element = |reference: &str, role: &str, name: &str, interactive: bool| uia::Element {
        ref_id: reference.into(),
        role: role.into(),
        name: name.into(),
        value: None,
        x: 0,
        y: 0,
        width: 10,
        height: 10,
        enabled: true,
        interactive,
        app: "chrome".into(),
        pid: 1,
        offscreen: false,
    };
    let snap = Snapshot {
        id: "s9".into(),
        app: "chrome".into(),
        window_title: "Chrome".into(),
        elements: vec![
            element("e1", "text", "Search", false),
            element("e2", "combobox", "Search Google", true),
            element("e3", "button", "Search tools", true),
            element("e4", "document", "Trang", false),
        ],
    };
    let pick = |find: &str, role: Option<&str>| pick_one(&snap, &Query::new(Some(find), role));

    // The label loses to the controls, then the role narrows them to one.
    assert_eq!(pick("search", Some("combobox|edit")).unwrap(), ("s9".into(), "e2".into()));
    // A text-only match still works when nothing interactive matches.
    assert_eq!(pick("trang", None).unwrap(), ("s9".into(), "e4".into()));
    match pick("search|tìm kiếm", None) {
        Err(DesktopError::AmbiguousTarget(msg)) => {
            assert!(msg.contains("s9") && msg.contains("e2") && msg.contains("e3"), "{msg}")
        }
        other => panic!("{other:?}"),
    }
    assert!(matches!(pick("missing", None), Err(DesktopError::NotFound(msg)) if msg.starts_with("0 trong 4 ")));
}

#[test]
fn find_and_ref_are_exclusive() {
    let s = |v: &str| Some(v.to_owned());
    assert!(matches!(parse_pick(s("s1"), s("e1"), s("save"), None, None, None), Err(DesktopError::InvalidInput(_))));
    assert!(matches!(parse_pick(None, None, None, None, s("notepad"), None), Err(DesktopError::InvalidInput(_))));
    assert!(matches!(parse_locator(s("save"), None, None, None, true), Err(DesktopError::InvalidInput(_))));
    assert_eq!(parse_pick(None, None, s(" | "), None, None, None).unwrap(), None);
    assert_eq!(
        parse_pick(None, None, s("save"), s("button"), s("notepad"), Some(99)).unwrap(),
        Some(Pick::Find(Locator {
            target: Target::App("notepad".into()),
            query: Query { terms: vec!["save".into()], roles: vec!["button".into()] },
            wait: Duration::from_secs(MAX_WAIT_SECS),
        }))
    );
    assert_eq!(parse_pick(s("s1"), s("e1"), None, None, None, None).unwrap(), Some(Pick::Ref("s1".into(), "e1".into())));
    // An app next to a ref is accepted: the ref already names the window.
    assert_eq!(
        parse_pick(s("s1"), s("e1"), None, None, s("msedge"), None).unwrap(),
        Some(Pick::Ref("s1".into(), "e1".into()))
    );
    // Waiting needs something to wait for.
    assert!(matches!(parse_pick(s("s1"), s("e1"), None, None, None, Some(3)), Err(DesktopError::InvalidInput(_))));
}

#[test]
fn offscreen_elements_are_marked_and_a_cut_short_search_says_so() {
    let mut el = uia::Element {
        ref_id: "e5".into(),
        role: "combobox".into(),
        name: "Kỹ thuật viên".into(),
        value: None,
        x: 0,
        y: 2000,
        width: 10,
        height: 10,
        enabled: true,
        interactive: true,
        app: "msedge".into(),
        pid: 1,
        offscreen: true,
    };
    assert_eq!(el.compact_line(), r#"e5 combobox "Kỹ thuật viên" offscreen"#);
    el.offscreen = false;
    assert_eq!(el.compact_line(), r#"e5 combobox "Kỹ thuật viên""#);
    assert!(no_match_note(1000, true).contains("chưa đọc"));
    assert!(!no_match_note(5, false).contains("chưa đọc"));
}

#[tokio::test]
async fn envelope_and_http_status_mapping_cover_all_error_variants() {
    let (ok_status, ok_body) = read_json(ok_response(json!({ "hello": "world" }))).await;
    assert_eq!(ok_status, StatusCode::OK);
    assert_eq!(ok_body["ok"], Value::Bool(true));
    assert_eq!(ok_body["data"]["hello"], json!("world"));

    let cases = [
        (
            DesktopError::InvalidInput("bad".into()),
            StatusCode::BAD_REQUEST,
            "INVALID_INPUT",
        ),
        (
            DesktopError::NotGranted,
            StatusCode::FORBIDDEN,
            "NOT_GRANTED",
        ),
        (
            DesktopError::OutOfScope("cmd".into()),
            StatusCode::FORBIDDEN,
            "OUT_OF_SCOPE",
        ),
        (
            DesktopError::PermDenied("uipi".into()),
            StatusCode::FORBIDDEN,
            "PERM_DENIED",
        ),
        (
            DesktopError::NotFound("missing".into()),
            StatusCode::NOT_FOUND,
            "NOT_FOUND",
        ),
        (DesktopError::StaleRef, StatusCode::CONFLICT, "STALE_REF"),
        (
            DesktopError::AmbiguousTarget("a | b".into()),
            StatusCode::CONFLICT,
            "AMBIGUOUS_TARGET",
        ),
        (DesktopError::Stopped, StatusCode::CONFLICT, "STOPPED"),
        (
            DesktopError::Internal("boom".into()),
            StatusCode::INTERNAL_SERVER_ERROR,
            "INTERNAL",
        ),
    ];

    for (err, expected_status, expected_code) in cases {
        let (status, body) = read_json(err_response(err)).await;
        assert_eq!(status, expected_status);
        assert_eq!(body["ok"], Value::Bool(false));
        assert_eq!(body["error"]["code"], json!(expected_code));
        assert!(
            body["error"]["message"]
                .as_str()
                .is_some_and(|m| !m.is_empty()),
            "error message should be non-empty for {expected_code}"
        );
    }
}

#[test]
fn origin_authority_rule_checks_exact_host_match() {
    assert!(origin_authority_matches_host(
        Some("127.0.0.1:7878"),
        Some("http://127.0.0.1:7878")
    ));
    assert!(origin_authority_matches_host(
        Some("localhost:7878"),
        Some("HTTP://LOCALHOST:7878")
    ));
    assert!(!origin_authority_matches_host(
        Some("127.0.0.1:7878"),
        None
    ));
    assert!(!origin_authority_matches_host(
        Some("127.0.0.1:7878"),
        Some("")
    ));
    assert!(!origin_authority_matches_host(
        Some("127.0.0.1:7878"),
        Some("null")
    ));
    assert!(!origin_authority_matches_host(
        Some("127.0.0.1:7878"),
        Some("http://localhost:7878")
    ));
    assert!(!origin_authority_matches_host(
        Some("127.0.0.1:7878"),
        Some("http://127.0.0.1:7878/path")
    ));
    assert!(!origin_authority_matches_host(
        Some("127.0.0.1:7878"),
        Some("http://evil@127.0.0.1:7878")
    ));
}

#[tokio::test]
async fn grant_revoke_resume_require_matching_origin_while_stop_does_not() {
    let mut no_origin = HeaderMap::new();
    no_origin.insert(HOST, HeaderValue::from_static("127.0.0.1:7878"));

    let req = GrantRequest {
        scope: ScopeRequest::Desktop,
        ttl_secs: Some(600),
    };
    let (status, body) = read_json(grant(no_origin.clone(), Ok(Json(req))).await).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    assert_eq!(body["ok"], Value::Bool(false));
    assert_eq!(body["error"]["code"], json!("NOT_GRANTED"));

    let (rev_status, rev_body) = read_json(revoke(no_origin.clone()).await).await;
    assert_eq!(rev_status, StatusCode::FORBIDDEN);
    assert_eq!(rev_body["error"]["code"], json!("NOT_GRANTED"));

    let (res_status, res_body) = read_json(resume(no_origin).await).await;
    assert_eq!(res_status, StatusCode::FORBIDDEN);
    assert_eq!(res_body["error"]["code"], json!("NOT_GRANTED"));

    let mut wrong_origin = HeaderMap::new();
    wrong_origin.insert(HOST, HeaderValue::from_static("127.0.0.1:7878"));
    wrong_origin.insert(ORIGIN, HeaderValue::from_static("http://evil.example"));
    let req2 = GrantRequest {
        scope: ScopeRequest::Desktop,
        ttl_secs: None,
    };
    let (bad_status, bad_body) = read_json(grant(wrong_origin, Ok(Json(req2))).await).await;
    assert_eq!(bad_status, StatusCode::FORBIDDEN);
    assert_eq!(bad_body["error"]["code"], json!("NOT_GRANTED"));

    // Matching Origin with invalid apps list returns 400 without activating any grant.
    let mut valid_origin = HeaderMap::new();
    valid_origin.insert(HOST, HeaderValue::from_static("127.0.0.1:7878"));
    valid_origin.insert(ORIGIN, HeaderValue::from_static("http://127.0.0.1:7878"));
    let empty_apps = GrantRequest {
        scope: ScopeRequest::Apps { apps: vec![] },
        ttl_secs: None,
    };
    let (inv_status, inv_body) = read_json(grant(valid_origin, Ok(Json(empty_apps))).await).await;
    assert_eq!(inv_status, StatusCode::BAD_REQUEST);
    assert_eq!(inv_body["error"]["code"], json!("INVALID_INPUT"));

    // Stop requires no Origin header.
    let (stop_status, stop_body) = read_json(stop().await).await;
    assert_eq!(stop_status, StatusCode::OK);
    assert_eq!(stop_body["ok"], Value::Bool(true));
    assert_eq!(stop_body["data"]["stopped"], Value::Bool(true));
    set_stop(false);
}

#[test]
fn request_validators_enforce_input_bounds() {
    assert_eq!(
        validate_grant_scope(ScopeRequest::Apps {
            apps: (0..11).map(|i| format!("app{i}")).collect()
        })
        .unwrap_err()
        .code(),
        "INVALID_INPUT"
    );
    assert_eq!(
        validate_grant_scope(ScopeRequest::Apps {
            apps: vec!["notepad".into(), "   ".into()]
        })
        .unwrap_err()
        .code(),
        "INVALID_INPUT"
    );
    assert_eq!(
        validate_grant_scope(ScopeRequest::Apps {
            apps: vec!["Notepad.EXE".into()]
        })
        .unwrap(),
        Scope::Apps(vec!["notepad".into()])
    );

    assert_eq!(parse_mouse_button(None).unwrap(), MouseButton::Left);
    assert_eq!(parse_mouse_button(Some("RIGHT")).unwrap(), MouseButton::Right);
    assert_eq!(
        parse_mouse_button(Some("side")).unwrap_err().code(),
        "INVALID_INPUT"
    );

    assert_eq!(parse_scroll_deltas(None, None).unwrap(), (0, DEFAULT_SCROLL_DY));
    assert_eq!(parse_scroll_deltas(Some(2), None).unwrap(), (2, 0));
    assert_eq!(parse_scroll_deltas(Some(-20), Some(20)).unwrap(), (-20, 20));
    assert_eq!(
        parse_scroll_deltas(Some(i32::MIN), None).unwrap_err().code(),
        "INVALID_INPUT"
    );
    assert_eq!(
        parse_scroll_deltas(Some(0), Some(0)).unwrap_err().code(),
        "INVALID_INPUT"
    );

    assert_eq!(
        parse_click_target(Some("s1".into()), Some("e1".into()), Some(1), Some(2))
            .unwrap_err()
            .code(),
        "INVALID_INPUT"
    );
    assert_eq!(
        parse_click_target(Some("s1".into()), Some("e1".into()), None, None).unwrap(),
        ClickTarget::Ref {
            snapshot: "s1".into(),
            ref_id: "e1".into(),
        }
    );
    assert_eq!(
        parse_click_target(None, None, Some(10), Some(20)).unwrap(),
        ClickTarget::Point { x: 10, y: 20 }
    );
}

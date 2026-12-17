//! Desktop endpoints that act: open an app, show the cursor, click, type, press a key and scroll.

use std::time::Duration;

use axum::{extract::rejection::JsonRejection, response::Response, Json};
use serde::Deserialize;
use serde_json::json;

use super::locate::{
    foreground_app, locate, parse_click_target, parse_locator, parse_optional_ref, parse_pick, ClickTarget, Pick,
};
use super::shared::{action_lock, action_response, err_response, extract_json, into_envelope, run_blocking};
use crate::features::desktop::{
    cursor, input, launch, scope,
    uia::{self},
    DesktopError, DesktopResult,
};

const MAX_TYPE_CHARS: usize = 2000;
pub(super) const DEFAULT_SCROLL_DY: i32 = 3;

#[derive(Deserialize)]
pub(super) struct ClickRequest {
    snapshot: Option<String>,
    #[serde(rename = "ref", alias = "ref_id")]
    ref_id: Option<String>,
    x: Option<i32>,
    y: Option<i32>,
    button: Option<String>,
    double: Option<bool>,
    find: Option<String>,
    role: Option<String>,
    app: Option<String>,
    wait: Option<u64>,
}

#[derive(Deserialize)]
pub(super) struct TypeRequest {
    text: String,
    snapshot: Option<String>,
    #[serde(rename = "ref", alias = "ref_id")]
    ref_id: Option<String>,
    find: Option<String>,
    role: Option<String>,
    app: Option<String>,
    wait: Option<u64>,
}

#[derive(Deserialize)]
pub(super) struct PressRequest {
    key: String,
    snapshot: Option<String>,
    #[serde(rename = "ref", alias = "ref_id")]
    ref_id: Option<String>,
}

#[derive(Deserialize)]
pub(super) struct ScrollRequest {
    dx: Option<i32>,
    dy: Option<i32>,
    snapshot: Option<String>,
    #[serde(rename = "ref", alias = "ref_id")]
    ref_id: Option<String>,
    find: Option<String>,
    role: Option<String>,
    app: Option<String>,
    wait: Option<u64>,
}

#[derive(Deserialize)]
pub(super) struct PreviewRequest {
    app: Option<String>,
    /// How long the cursor stays on screen, 1–30 s (default 8).
    seconds: Option<u64>,
}

pub(super) async fn preview(payload: Result<Json<PreviewRequest>, JsonRejection>) -> Response {
    let req = match extract_json(payload) {
        Ok(req) => req,
        Err(err) => return err_response(err),
    };
    let seconds = req.seconds.unwrap_or(8).clamp(1, 30);
    let hold = Duration::from_secs(seconds);
    let _guard = action_lock().lock().await;
    let Some(app) = req.app else {
        return into_envelope(run_blocking(move || {
            cursor::preview_screen(hold)?;
            Ok(json!({ "screen": "primary", "visible": true, "seconds": seconds }))
        }).await);
    };
    let app = app.trim().to_ascii_lowercase();
    let app = app.strip_suffix(".exe").unwrap_or(&app).to_owned();
    if app.is_empty() {
        return err_response(DesktopError::InvalidInput("Hãy chỉ định tên ứng dụng.".into()));
    }
    let result = run_blocking(move || {
        scope::check(&app)?;
        let window = uia::list_windows()?
            .into_iter()
            .find(|window| window.foreground && window.app == app)
            .ok_or_else(|| DesktopError::NotFound(format!("Hãy đưa {app} lên trước.")))?;
        cursor::preview(window.hwnd, &app, hold)?;
        Ok(json!({ "app": app, "visible": true, "seconds": seconds }))
    })
    .await;
    into_envelope(result)
}

#[derive(Deserialize)]
pub(super) struct OpenRequest {
    app: String,
}

pub(super) async fn open_app(payload: Result<Json<OpenRequest>, JsonRejection>) -> Response {
    let app = match extract_json(payload).and_then(|req| launch::app_name(&req.app)) {
        Ok(app) => app,
        Err(err) => return err_response(err),
    };
    let _guard = action_lock().lock().await;
    into_envelope(run_blocking(move || {
        launch::open_app(&app)?;
        Ok(json!({ "app": app, "foreground": true }))
    }).await)
}

pub(super) async fn click(payload: Result<Json<ClickRequest>, JsonRejection>) -> Response {
    let req = match extract_json(payload) {
        Ok(req) => req,
        Err(err) => return err_response(err),
    };

    let button = match parse_mouse_button(req.button.as_deref()) {
        Ok(btn) => btn,
        Err(err) => return err_response(err),
    };
    let has_target = req.snapshot.is_some() || req.ref_id.is_some() || req.x.is_some() || req.y.is_some();
    let target = match parse_locator(req.find, req.role, req.app, req.wait, has_target) {
        Ok(Some(locator)) => Ok(ClickTarget::Find(locator)),
        Ok(None) => parse_click_target(req.snapshot, req.ref_id, req.x, req.y),
        Err(err) => Err(err),
    };
    let target = match target {
        Ok(target) => target,
        Err(err) => return err_response(err),
    };
    let double = req.double.unwrap_or(false);

    if let Err(err) = scope::check_granted() {
        return err_response(err);
    }

    let _guard = action_lock().lock().await;
    let result = run_blocking(move || {
        scope::check_granted()?;
        if button != MouseButton::Left || double {
            return Err(DesktopError::InvalidInput(
                "Con trỏ AI hỗ trợ bấm trái một lần qua UI Automation.".into(),
            ));
        }
        let (snapshot, ref_id) = match target {
            ClickTarget::Ref { snapshot, ref_id } => (snapshot, ref_id),
            ClickTarget::Find(locator) => locate(&locator)?,
            ClickTarget::Point { x, y } => {
                return Err(DesktopError::InvalidInput(format!(
                    "Để bấm ở ({x}, {y}), hãy dùng find hoặc lấy ref của phần tử từ snapshot."
                )))
            }
        };
        let el = uia::act(snapshot, ref_id, uia::Action::Invoke)?;
        let (cx, cy) = el.center();
        Ok(json!({ "x": cx, "y": cy, "app": el.app }))
    })
    .await;

    action_response(result).await
}

pub(super) async fn type_text(payload: Result<Json<TypeRequest>, JsonRejection>) -> Response {
    let req = match extract_json(payload) {
        Ok(req) => req,
        Err(err) => return err_response(err),
    };

    let char_count = req.text.chars().count();
    if char_count > MAX_TYPE_CHARS {
        return err_response(DesktopError::InvalidInput(format!(
            "Văn bản vượt quá giới hạn tối đa {MAX_TYPE_CHARS} ký tự."
        )));
    }
    let pick = match parse_pick(req.snapshot, req.ref_id, req.find, req.role, req.app, req.wait) {
        Ok(pick) => pick,
        Err(err) => return err_response(err),
    };

    if let Err(err) = scope::check_granted() {
        return err_response(err);
    }

    let text = req.text;
    let _guard = action_lock().lock().await;
    let result = run_blocking(move || {
        scope::check_granted()?;
        let target_ref = pick.map(Pick::resolve).transpose()?;
        let app = if let Some((snapshot, ref_id)) = target_ref {
            let el = uia::act(snapshot, ref_id, uia::Action::Focus)?;
            if foreground_app()? != el.app {
                return Err(DesktopError::StaleRef);
            }
            scope::check(&el.app)?;
            input::type_text(&text)?;
            el.app
        } else {
            let fg_app = foreground_app()?;
            scope::check(&fg_app)?;
            approach_focus(&fg_app)?;
            input::type_text(&text)?;
            fg_app
        };
        Ok(json!({ "typed": char_count, "app": app }))
    })
    .await;

    action_response(result).await
}

pub(super) async fn press(payload: Result<Json<PressRequest>, JsonRejection>) -> Response {
    let req = match extract_json(payload) {
        Ok(req) => req,
        Err(err) => return err_response(err),
    };

    let key = req.key.trim().to_string();
    if key.is_empty() {
        return err_response(DesktopError::InvalidInput(
            "Tên phím không được để trống.".into(),
        ));
    }
    // A refused key (e.g. Win) must fail before the AI cursor moves to the target.
    if let Err(err) = input::validate_key(&key) {
        return err_response(err);
    }

    if let Err(err) = scope::check_granted() {
        return err_response(err);
    }

    let target_ref = match parse_optional_ref(req.snapshot, req.ref_id) {
        Ok(target_ref) => target_ref,
        Err(err) => return err_response(err),
    };

    let _guard = action_lock().lock().await;
    let key_for_resp = key.clone();
    let result = run_blocking(move || {
        scope::check_granted()?;
        let app = if let Some((snapshot, ref_id)) = target_ref {
            let el = uia::act(snapshot, ref_id, uia::Action::Focus)?;
            if foreground_app()? != el.app {
                return Err(DesktopError::StaleRef);
            }
            scope::check(&el.app)?;
            el.app
        } else {
            let fg_app = foreground_app()?;
            scope::check(&fg_app)?;
            approach_focus(&fg_app)?;
            fg_app
        };
        input::press_key(&key)?;
        Ok(json!({ "key": key_for_resp, "app": app }))
    })
    .await;

    action_response(result).await
}

pub(super) async fn scroll(payload: Result<Json<ScrollRequest>, JsonRejection>) -> Response {
    let req = match extract_json(payload) {
        Ok(req) => req,
        Err(err) => return err_response(err),
    };

    let (dx, dy) = match parse_scroll_deltas(req.dx, req.dy) {
        Ok(deltas) => deltas,
        Err(err) => return err_response(err),
    };
    let pick = match parse_pick(req.snapshot, req.ref_id, req.find, req.role, req.app, req.wait) {
        Ok(pick) => pick,
        Err(err) => return err_response(err),
    };

    if let Err(err) = scope::check_granted() {
        return err_response(err);
    }

    let _guard = action_lock().lock().await;
    let result = run_blocking(move || {
        scope::check_granted()?;
        let (snapshot, ref_id) = pick
            .ok_or_else(|| {
                DesktopError::InvalidInput("Hãy chỉ định find, hoặc ref và snapshot, để cuộn bằng con trỏ AI.".into())
            })?
            .resolve()?;
        let el = uia::act(snapshot, ref_id, uia::Action::Scroll { dx, dy })?;
        Ok(json!({ "dx": dx, "dy": dy, "app": el.app }))
    })
    .await;

    action_response(result).await
}

/// Moves the AI cursor onto the focused control before keys go out without a ref, so the user sees where they land.
/// Only a stop or a lost grant aborts; the keys still go to the focused control when the cursor cannot be drawn.
fn approach_focus(app: &str) -> DesktopResult<()> {
    let Some((hwnd, x, y)) = uia::focused_target()? else {
        return Ok(());
    };
    match cursor::approach(hwnd, x, y, app) {
        Err(err @ (DesktopError::Stopped | DesktopError::NotGranted | DesktopError::OutOfScope(_))) => Err(err),
        _ => Ok(()),
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum MouseButton {
    Left,
    Right,
    Middle,
}

pub(super) fn parse_mouse_button(raw: Option<&str>) -> DesktopResult<MouseButton> {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        None | Some("left") => Ok(MouseButton::Left),
        Some("right") => Ok(MouseButton::Right),
        Some("middle") => Ok(MouseButton::Middle),
        Some(other) => Err(DesktopError::InvalidInput(format!(
            "Nút chuột không hợp lệ: '{other}' (chỉ hỗ trợ left, right, middle)."
        ))),
    }
}

pub(super) fn parse_scroll_deltas(dx: Option<i32>, dy: Option<i32>) -> DesktopResult<(i32, i32)> {
    let (dx, dy) = match (dx, dy) {
        (None, None) => (0, DEFAULT_SCROLL_DY),
        (Some(dx), None) => (dx, 0),
        (None, Some(dy)) => (0, dy),
        (Some(dx), Some(dy)) => (dx, dy),
    };
    if dx.unsigned_abs().max(dy.unsigned_abs()) > 20 {
        return Err(DesktopError::InvalidInput("Mỗi lần cuộn tối đa 20 nấc.".into()));
    }
    if dx == 0 && dy == 0 {
        return Err(DesktopError::InvalidInput(
            "Cần truyền ít nhất một giá trị cuộn dx hoặc dy khác 0.".into(),
        ));
    }
    Ok((dx, dy))
}

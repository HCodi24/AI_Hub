//! HTTP API routes for native Windows desktop control (`/api/desktop/*`).

mod usage;

use std::sync::OnceLock;
use std::time::Duration;

use axum::{
    extract::rejection::JsonRejection,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::api::local_host::origin_matches_host;
use crate::app::AppState;
use crate::features::desktop::{
    cursor, input, launch,
    scope::{self, Scope},
    stop_requested,
    uia::{self, Snapshot, Target, WindowInfo},
    DesktopError, DesktopResult,
};

const DEFAULT_GRANT_TTL_SECS: u64 = 1800;
const MAX_GRANT_APPS: usize = 10;
const DEFAULT_SNAPSHOT_MAX_ELEMENTS: usize = 100;
const MAX_SNAPSHOT_ELEMENTS: usize = 1500;
const MAX_TYPE_CHARS: usize = 2000;
const DEFAULT_SCROLL_DY: i32 = 3;
const ACTION_SETTLE_DELAY: Duration = Duration::from_millis(150);

/// Mounts all Windows-only `/api/desktop/*` routes onto the application router.
pub(crate) fn mount(router: Router<AppState>) -> Router<AppState> {
    let desktop = Router::new()
        .route("/api/desktop/status", get(status))
        .route("/api/desktop/grant", post(grant))
        .route("/api/desktop/revoke", post(revoke))
        .route("/api/desktop/resume", post(resume))
        .route("/api/desktop/stop", post(stop))
        .route("/api/desktop/windows", get(windows))
        .route("/api/desktop/snapshot", post(snapshot))
        .route("/api/desktop/preview", post(preview))
        .route("/api/desktop/open", post(open_app))
        .route("/api/desktop/click", post(click))
        .route("/api/desktop/type", post(type_text))
        .route("/api/desktop/press", post(press))
        .route("/api/desktop/scroll", post(scroll))
        .layer(axum::middleware::from_fn(usage::count));
    router.merge(desktop)
}

fn action_lock() -> &'static tokio::sync::Mutex<()> {
    static LOCK: OnceLock<tokio::sync::Mutex<()>> = OnceLock::new();
    LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
}

async fn run_blocking<T, F>(f: F) -> DesktopResult<T>
where
    T: Send + 'static,
    F: FnOnce() -> DesktopResult<T> + Send + 'static,
{
    tokio::task::spawn_blocking(f).await.map_err(|err| {
        DesktopError::Internal(format!("Tác vụ điều khiển màn hình bị gián đoạn: {err}"))
    })?
}

fn error_status(err: &DesktopError) -> StatusCode {
    match err {
        DesktopError::InvalidInput(_) => StatusCode::BAD_REQUEST,
        DesktopError::NotGranted
        | DesktopError::OutOfScope(_)
        | DesktopError::PermDenied(_) => StatusCode::FORBIDDEN,
        DesktopError::NotFound(_) => StatusCode::NOT_FOUND,
        DesktopError::StaleRef
        | DesktopError::AmbiguousTarget(_)
        | DesktopError::Stopped => StatusCode::CONFLICT,
        DesktopError::Internal(_) => StatusCode::INTERNAL_SERVER_ERROR,
    }
}

fn ok_response<T: Serialize>(data: T) -> Response {
    (StatusCode::OK, Json(json!({ "ok": true, "data": data }))).into_response()
}

fn err_response(err: DesktopError) -> Response {
    let status = error_status(&err);
    let body = json!({
        "ok": false,
        "error": {
            "code": err.code(),
            "message": err.to_string(),
        }
    });
    (status, Json(body)).into_response()
}

fn into_envelope<T: Serialize>(result: DesktopResult<T>) -> Response {
    match result {
        Ok(data) => ok_response(data),
        Err(err) => err_response(err),
    }
}

fn browser_origin_denied_response() -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({
            "ok": false,
            "error": {
                "code": DesktopError::NotGranted.code(),
                "message": "Chỉ người dùng thao tác trực tiếp từ giao diện ứng dụng mới có thể cấp, thu hồi hoặc tiếp tục quyền điều khiển màn hình.",
            }
        })),
    )
        .into_response()
}

fn extract_json<T>(payload: Result<Json<T>, JsonRejection>) -> DesktopResult<T> {
    payload
        .map(|Json(value)| value)
        .map_err(|err| DesktopError::InvalidInput(format!("Dữ liệu JSON không hợp lệ: {}", err.body_text())))
}

#[derive(Deserialize)]
struct GrantRequest {
    scope: ScopeRequest,
    ttl_secs: Option<u64>,
}

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum ScopeRequest {
    Apps { apps: Vec<String> },
    Desktop,
}

#[derive(Deserialize)]
struct SnapshotRequest {
    app: Option<String>,
    window: Option<String>,
    interactive: Option<bool>,
    find: Option<String>,
    role: Option<String>,
    max_elements: Option<usize>,
    /// Seconds to keep looking until `find`/`role` matches (a page still loading).
    wait: Option<u64>,
}

#[derive(Deserialize)]
struct ClickRequest {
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
struct TypeRequest {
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
struct PressRequest {
    key: String,
    snapshot: Option<String>,
    #[serde(rename = "ref", alias = "ref_id")]
    ref_id: Option<String>,
}

#[derive(Deserialize)]
struct ScrollRequest {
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

#[derive(Serialize)]
struct WindowDto {
    hwnd: isize,
    title: String,
    app: String,
    pid: u32,
    foreground: bool,
}

impl From<WindowInfo> for WindowDto {
    fn from(win: WindowInfo) -> Self {
        Self {
            hwnd: win.hwnd,
            title: win.title,
            app: win.app,
            pid: win.pid,
            foreground: win.foreground,
        }
    }
}

#[derive(Serialize)]
struct SnapshotDto {
    id: String,
    app: String,
    window_title: String,
    count: usize,
    truncated: bool,
    elements: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

impl SnapshotDto {
    fn new(snap: Snapshot, query: &Query, max_elements: usize, capture_max: usize) -> Self {
        let capture_limit_hit = snap.elements.len() >= capture_max;
        let elements: Vec<_> = snap
            .elements
            .iter()
            .filter(|el| query.matches(el))
            .take(max_elements)
            .map(|el| el.compact_line())
            .collect();
        let note = (elements.is_empty() && !query.is_empty())
            .then(|| no_match_note(snap.elements.len(), capture_limit_hit));
        Self {
            id: snap.id,
            app: snap.app,
            window_title: snap.window_title,
            count: elements.len(),
            truncated: capture_limit_hit || elements.len() >= max_elements,
            elements,
            note,
        }
    }
}

fn no_match_note(total: usize, capture_limit_hit: bool) -> String {
    if capture_limit_hit {
        return format!(
            "0 trong {total} phần tử đầu tiên khớp, nhưng cửa sổ còn nhiều phần tử chưa đọc; tăng max hoặc dùng --window cho cửa sổ nhỏ hơn."
        );
    }
    format!(
        "0 trong {total} phần tử khớp (gồm cả phần ngoài màn hình); thử từ khác (ghép nhiều từ bằng '|', ví dụ \"search|tìm kiếm\"), bỏ role, hoặc chụp snapshot all."
    )
}

/// Search terms (`a|b`: any of them inside the name or value, ignoring case) plus an optional role filter (`edit|combobox`).
#[derive(Debug, Default, PartialEq, Eq)]
struct Query {
    terms: Vec<String>,
    roles: Vec<String>,
}

impl Query {
    fn new(find: Option<&str>, role: Option<&str>) -> Self {
        let split = |raw: Option<&str>| {
            raw.unwrap_or_default()
                .split('|')
                .map(|part| part.trim().to_lowercase())
                .filter(|part| !part.is_empty())
                .collect()
        };
        Self { terms: split(find), roles: split(role) }
    }

    fn is_empty(&self) -> bool {
        self.terms.is_empty() && self.roles.is_empty()
    }

    fn matches(&self, el: &uia::Element) -> bool {
        let has_term = |text: &str| {
            let text = text.to_lowercase();
            self.terms.iter().any(|term| text.contains(term.as_str()))
        };
        (self.terms.is_empty() || has_term(&el.name) || el.value.as_deref().is_some_and(has_term))
            && (self.roles.is_empty() || self.roles.contains(&el.role.to_lowercase()))
    }
}

/// An element named by a query instead of a snapshot ref; resolved on the server right before acting.
#[derive(Debug, PartialEq, Eq)]
struct Locator {
    target: Target,
    query: Query,
    /// How long to keep looking while nothing matches yet.
    wait: Duration,
}

/// What an action points at: a ref from an earlier snapshot, or a query that must match exactly one element.
#[derive(Debug, PartialEq, Eq)]
enum Pick {
    Ref(String, String),
    Find(Locator),
}

impl Pick {
    fn resolve(self) -> DesktopResult<(String, String)> {
        match self {
            Pick::Ref(snapshot, ref_id) => Ok((snapshot, ref_id)),
            Pick::Find(locator) => locate(&locator),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
enum ClickTarget {
    Ref { snapshot: String, ref_id: String },
    Point { x: i32, y: i32 },
    Find(Locator),
}

async fn status() -> Response {
    ok_response(json!({
        "platform": "windows",
        "grant": scope::current(),
        "stopped": stop_requested(),
        "usage": usage::current(),
    }))
}

async fn grant(
    headers: HeaderMap,
    payload: Result<Json<GrantRequest>, JsonRejection>,
) -> Response {
    if !origin_matches_host(&headers) {
        return browser_origin_denied_response();
    }

    let req = match extract_json(payload) {
        Ok(req) => req,
        Err(err) => return err_response(err),
    };

    let scope = match validate_grant_scope(req.scope) {
        Ok(scope) => scope,
        Err(err) => return err_response(err),
    };

    let ttl = req.ttl_secs.unwrap_or(DEFAULT_GRANT_TTL_SECS);
    let granted = scope::grant(scope, ttl);
    usage::reset();
    ok_response(granted)
}

async fn revoke(headers: HeaderMap) -> Response {
    if !origin_matches_host(&headers) {
        return browser_origin_denied_response();
    }
    scope::revoke();
    ok_response(json!({ "revoked": true }))
}

async fn resume(headers: HeaderMap) -> Response {
    if !origin_matches_host(&headers) {
        return browser_origin_denied_response();
    }
    scope::resume();
    ok_response(json!({ "stopped": stop_requested() }))
}

async fn stop() -> Response {
    scope::request_stop();
    ok_response(json!({ "stopped": true }))
}

async fn windows() -> Response {
    let grant = match scope::check_granted() {
        Ok(grant) => grant,
        Err(err) => return err_response(err),
    };

    let result = run_blocking(move || {
        let all = uia::list_windows()?;
        let filtered: Vec<WindowDto> = all
            .into_iter()
            .filter(|win| grant.scope.allows(&win.app))
            .map(WindowDto::from)
            .collect();
        Ok(filtered)
    })
    .await;

    into_envelope(result)
}

async fn snapshot(payload: Result<Json<SnapshotRequest>, JsonRejection>) -> Response {
    let req = match extract_json(payload) {
        Ok(req) => req,
        Err(err) => return err_response(err),
    };

    let target = match parse_snapshot_target(req.app, req.window) {
        Ok(target) => target,
        Err(err) => return err_response(err),
    };
    let interactive = req.interactive.unwrap_or(true);
    let max_elements = req
        .max_elements
        .unwrap_or(DEFAULT_SNAPSHOT_MAX_ELEMENTS)
        .clamp(1, MAX_SNAPSHOT_ELEMENTS);

    if let Err(err) = scope::check_granted() {
        return err_response(err);
    }
    if req.wait.is_some() && req.find.is_none() && req.role.is_none() {
        return err_response(wait_without_query());
    }
    let wait = wait_duration(req.wait);

    // A query searches the same budget as find actions, whatever the result limit: in a browser the page content
    // only starts after the tabs, toolbars and side panels.
    let query = Query::new(req.find.as_deref(), req.role.as_deref());
    let capture_max = if !query.is_empty() {
        max_elements.max(FIND_CAPTURE_MAX)
    } else {
        max_elements
    };
    let _guard = action_lock().lock().await;
    let result = run_blocking(move || {
        scope::check_granted()?;
        let deadline = std::time::Instant::now() + wait;
        loop {
            let target_app = resolve_snapshot_target_app(&target)?;
            scope::check(&target_app)?;
            let mut snap = uia::snapshot(&target, interactive, capture_max, false)?;
            scope::check(&snap.app)?;
            // Nothing visible matches: look below the fold too (the action scrolls the element into view).
            let found = |snap: &Snapshot| query.is_empty() || snap.elements.iter().any(|el| query.matches(el));
            if !found(&snap) {
                snap = uia::snapshot(&target, interactive, capture_max, true)?;
                scope::check(&snap.app)?;
            }
            if found(&snap) || std::time::Instant::now() >= deadline {
                return Ok(SnapshotDto::new(snap, &query, max_elements, capture_max));
            }
            pause_before_retry()?;
        }
    })
    .await;

    into_envelope(result)
}

#[derive(Deserialize)]
struct PreviewRequest {
    app: Option<String>,
    /// How long the cursor stays on screen, 1–30 s (default 8).
    seconds: Option<u64>,
}

async fn preview(payload: Result<Json<PreviewRequest>, JsonRejection>) -> Response {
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
struct OpenRequest {
    app: String,
}

async fn open_app(payload: Result<Json<OpenRequest>, JsonRejection>) -> Response {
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

async fn click(payload: Result<Json<ClickRequest>, JsonRejection>) -> Response {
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

async fn type_text(payload: Result<Json<TypeRequest>, JsonRejection>) -> Response {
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

async fn press(payload: Result<Json<PressRequest>, JsonRejection>) -> Response {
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

async fn scroll(payload: Result<Json<ScrollRequest>, JsonRejection>) -> Response {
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

async fn action_response(result: DesktopResult<Value>) -> Response {
    let mut data = match result {
        Ok(data) => data,
        Err(err) => return err_response(err),
    };
    tokio::time::sleep(ACTION_SETTLE_DELAY).await;
    let (window, focused) = run_blocking(uia::action_observation).await.unwrap_or_default();
    data["window"] = json!(window);
    data["focused"] = json!(focused);
    ok_response(data)
}

fn validate_grant_scope(req: ScopeRequest) -> DesktopResult<Scope> {
    match req {
        ScopeRequest::Desktop => Ok(Scope::Desktop),
        ScopeRequest::Apps { apps } => {
            if apps.is_empty() || apps.len() > MAX_GRANT_APPS {
                return Err(DesktopError::InvalidInput(format!(
                    "Danh sách ứng dụng phải chứa từ 1 đến {MAX_GRANT_APPS} mục."
                )));
            }
            if apps.iter().any(|name| name.trim().is_empty()) {
                return Err(DesktopError::InvalidInput(
                    "Tên ứng dụng trong danh sách không được để trống.".into(),
                ));
            }
            let scope = Scope::apps(apps);
            if matches!(&scope, Scope::Apps(list) if list.is_empty()) {
                return Err(DesktopError::InvalidInput(
                    "Danh sách ứng dụng không chứa tên tiến trình hợp lệ.".into(),
                ));
            }
            Ok(scope)
        }
    }
}

fn parse_snapshot_target(app: Option<String>, window: Option<String>) -> DesktopResult<Target> {
    let app = app.map(|s| s.trim().to_string());
    let window = window.map(|s| s.trim().to_string());

    if app.is_some() && window.is_some() {
        return Err(DesktopError::InvalidInput(
            "Chỉ chọn một trong hai tham số 'app' hoặc 'window'.".into(),
        ));
    }
    if let Some(app_name) = app {
        if app_name.is_empty() {
            return Err(DesktopError::InvalidInput(
                "Tên ứng dụng không được để trống.".into(),
            ));
        }
        return Ok(Target::App(app_name));
    }
    if let Some(title) = window {
        if title.is_empty() {
            return Err(DesktopError::InvalidInput(
                "Tiêu đề cửa sổ không được để trống.".into(),
            ));
        }
        return Ok(Target::Window(title));
    }
    Ok(Target::Foreground)
}

fn resolve_snapshot_target_app(target: &Target) -> DesktopResult<String> {
    match target {
        Target::App(app) => Ok(app.clone()),
        Target::Foreground => foreground_app(),
        Target::Window(query) => {
            let needle = query.trim().to_lowercase();
            let windows = uia::list_windows()?;
            let matches: Vec<WindowInfo> = windows
                .into_iter()
                .filter(|w| w.title.to_lowercase().contains(&needle))
                .collect();
            match matches.len() {
                0 => Err(DesktopError::NotFound(format!(
                    "Không tìm thấy cửa sổ nào khớp tiêu đề '{query}'."
                ))),
                1 => Ok(matches[0].app.clone()),
                _ => {
                    let titles: Vec<&str> = matches.iter().map(|w| w.title.as_str()).collect();
                    Err(DesktopError::AmbiguousTarget(format!(
                        "Có {} cửa sổ khớp '{}': {}",
                        matches.len(),
                        query,
                        titles.join(" | ")
                    )))
                }
            }
        }
    }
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

fn foreground_app() -> DesktopResult<String> {
    let windows = uia::list_windows()?;
    let fg = windows.into_iter().find(|w| w.foreground).ok_or_else(|| {
        DesktopError::NotFound("Không tìm thấy cửa sổ đang hiển thị ở tiền cảnh.".into())
    })?;
    Ok(fg.app)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum MouseButton {
    Left,
    Right,
    Middle,
}

fn parse_mouse_button(raw: Option<&str>) -> DesktopResult<MouseButton> {
    match raw.map(|s| s.trim().to_ascii_lowercase()).as_deref() {
        None | Some("left") => Ok(MouseButton::Left),
        Some("right") => Ok(MouseButton::Right),
        Some("middle") => Ok(MouseButton::Middle),
        Some(other) => Err(DesktopError::InvalidInput(format!(
            "Nút chuột không hợp lệ: '{other}' (chỉ hỗ trợ left, right, middle)."
        ))),
    }
}

fn parse_optional_ref(
    snapshot: Option<String>,
    ref_id: Option<String>,
) -> DesktopResult<Option<(String, String)>> {
    match (snapshot, ref_id) {
        (None, None) => Ok(None),
        (Some(snap), Some(rf)) => {
            let snap = snap.trim().to_string();
            let rf = rf.trim().to_string();
            if snap.is_empty() || rf.is_empty() {
                return Err(DesktopError::InvalidInput(
                    "Tham số 'snapshot' và 'ref' không được để trống.".into(),
                ));
            }
            Ok(Some((snap, rf)))
        }
        _ => Err(DesktopError::InvalidInput(
            "Cần cung cấp đồng thời cả 'snapshot' và 'ref'.".into(),
        )),
    }
}

/// A query locator from `find`/`role` (+ `app`), or `None` when the action names its target another way.
fn parse_locator(
    find: Option<String>,
    role: Option<String>,
    app: Option<String>,
    wait: Option<u64>,
    has_target: bool,
) -> DesktopResult<Option<Locator>> {
    let query = Query::new(find.as_deref(), role.as_deref());
    if query.is_empty() {
        if wait.is_some() {
            return Err(wait_without_query());
        }
        // With a ref the window is already known, so a leftover app is harmless.
        if app.is_some() && !has_target {
            return Err(DesktopError::InvalidInput("Tham số 'app' chỉ dùng kèm 'find' hoặc 'role'.".into()));
        }
        return Ok(None);
    }
    if has_target {
        return Err(DesktopError::InvalidInput(
            "Chỉ chọn một cách: 'find'/'role' hoặc (snapshot, ref).".into(),
        ));
    }
    Ok(Some(Locator { target: parse_snapshot_target(app, None)?, query, wait: wait_duration(wait) }))
}

fn parse_pick(
    snapshot: Option<String>,
    ref_id: Option<String>,
    find: Option<String>,
    role: Option<String>,
    app: Option<String>,
    wait: Option<u64>,
) -> DesktopResult<Option<Pick>> {
    if let Some(locator) = parse_locator(find, role, app, wait, snapshot.is_some() || ref_id.is_some())? {
        return Ok(Some(Pick::Find(locator)));
    }
    Ok(parse_optional_ref(snapshot, ref_id)?.map(|(snapshot, ref_id)| Pick::Ref(snapshot, ref_id)))
}

/// Elements a locator reads before choosing; a larger window is refused rather than searched partially.
const FIND_CAPTURE_MAX: usize = 1000;
const MAX_CANDIDATES: usize = 10;

const MAX_WAIT_SECS: u64 = 15;
const WAIT_POLL: Duration = Duration::from_millis(300);

fn wait_duration(wait: Option<u64>) -> Duration {
    Duration::from_secs(wait.unwrap_or(0).min(MAX_WAIT_SECS))
}

fn wait_without_query() -> DesktopError {
    DesktopError::InvalidInput("Tham số 'wait' chỉ dùng kèm 'find' hoặc 'role' (chờ tới khi chữ đó xuất hiện).".into())
}

/// Sleeps between polls of a page that is still loading; a stop or a lost grant ends the wait at once.
fn pause_before_retry() -> DesktopResult<()> {
    std::thread::sleep(WAIT_POLL);
    if stop_requested() {
        return Err(DesktopError::Stopped);
    }
    scope::check_granted().map(|_| ())
}

/// Finds the one element a locator names, never guessing: no match or several matches act on nothing.
/// With `wait`, a missing element is looked for again until it appears or the time is up.
fn locate(locator: &Locator) -> DesktopResult<(String, String)> {
    let deadline = std::time::Instant::now() + locator.wait;
    loop {
        match locate_once(locator) {
            Err(DesktopError::NotFound(_)) if std::time::Instant::now() < deadline => pause_before_retry()?,
            result => return result,
        }
    }
}

fn locate_once(locator: &Locator) -> DesktopResult<(String, String)> {
    // After the user answers a question card the chat window is in front; bring the named app back instead of failing.
    if let Target::App(app) = &locator.target {
        let app = launch::app_name(app)?;
        if foreground_app()? != app {
            launch::open_app(&app)?;
        }
    }
    let app = resolve_snapshot_target_app(&locator.target)?;
    scope::check(&app)?;
    let snap = uia::snapshot(&locator.target, false, FIND_CAPTURE_MAX, false)?;
    scope::check(&snap.app)?;
    match pick_one(&snap, &locator.query) {
        // Not visible: search below the fold too; the action then scrolls the element into view.
        Err(DesktopError::NotFound(_)) => {
            let snap = uia::snapshot(&locator.target, false, FIND_CAPTURE_MAX, true)?;
            scope::check(&snap.app)?;
            pick_one(&snap, &locator.query)
        }
        picked => picked,
    }
}

fn pick_one(snap: &Snapshot, query: &Query) -> DesktopResult<(String, String)> {
    if snap.elements.len() >= FIND_CAPTURE_MAX {
        return Err(DesktopError::AmbiguousTarget(format!(
            "Cửa sổ có từ {FIND_CAPTURE_MAX} phần tử trở lên nên không chắc đã tìm hết; hãy dùng snapshot với find rồi thao tác bằng ref."
        )));
    }
    let matches: Vec<&uia::Element> = snap.elements.iter().filter(|el| query.matches(el)).collect();
    // A label beside a field often shares its name: prefer controls, but keep text-only matches (e.g. a document).
    let interactive: Vec<&uia::Element> = matches.iter().copied().filter(|el| el.interactive).collect();
    let matches = if interactive.is_empty() { matches } else { interactive };
    match matches.as_slice() {
        [] => Err(DesktopError::NotFound(no_match_note(snap.elements.len(), false))),
        [el] => Ok((snap.id.clone(), el.ref_id.clone())),
        many => {
            let lines: Vec<String> = many.iter().take(MAX_CANDIDATES).map(|el| el.compact_line()).collect();
            Err(DesktopError::AmbiguousTarget(format!(
                "{} phần tử khớp nên chưa thao tác. Chọn một ref trong snapshot {}: {}",
                many.len(),
                snap.id,
                lines.join(" | ")
            )))
        }
    }
}

fn parse_click_target(
    snapshot: Option<String>,
    ref_id: Option<String>,
    x: Option<i32>,
    y: Option<i32>,
) -> DesktopResult<ClickTarget> {
    let has_ref = snapshot.is_some() || ref_id.is_some();
    let has_point = x.is_some() || y.is_some();

    if has_ref && has_point {
        return Err(DesktopError::InvalidInput(
            "Chỉ chọn một trong hai cách: (snapshot, ref) hoặc tọa độ (x, y).".into(),
        ));
    }
    if has_ref {
        let Some((snapshot, ref_id)) = parse_optional_ref(snapshot, ref_id)? else {
            return Err(DesktopError::InvalidInput(
                "Cần cung cấp đồng thời cả 'snapshot' và 'ref'.".into(),
            ));
        };
        return Ok(ClickTarget::Ref { snapshot, ref_id });
    }
    if let (Some(x), Some(y)) = (x, y) {
        return Ok(ClickTarget::Point { x, y });
    }
    Err(DesktopError::InvalidInput(
        "Cần cung cấp cặp (snapshot, ref) hoặc cặp tọa độ (x, y).".into(),
    ))
}

fn parse_scroll_deltas(dx: Option<i32>, dy: Option<i32>) -> DesktopResult<(i32, i32)> {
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::local_host::origin_authority_matches_host;
    use crate::features::desktop::set_stop;
    use axum::body::to_bytes;
    use axum::http::header::{HeaderValue, HOST, ORIGIN};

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
}

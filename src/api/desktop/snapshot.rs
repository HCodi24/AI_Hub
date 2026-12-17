//! Read-only desktop endpoints: the window list and the element snapshot.

use axum::{extract::rejection::JsonRejection, response::Response, Json};
use serde::{Deserialize, Serialize};

use super::locate::{
    no_match_note, parse_snapshot_target, pause_before_retry, resolve_snapshot_target_app, wait_duration,
    wait_without_query, Query, FIND_CAPTURE_MAX,
};
use super::shared::{action_lock, err_response, extract_json, into_envelope, run_blocking};
use crate::features::desktop::{
    scope,
    uia::{self, Snapshot, WindowInfo},
};

const DEFAULT_SNAPSHOT_MAX_ELEMENTS: usize = 100;
const MAX_SNAPSHOT_ELEMENTS: usize = 1500;

#[derive(Deserialize)]
pub(super) struct SnapshotRequest {
    app: Option<String>,
    window: Option<String>,
    interactive: Option<bool>,
    find: Option<String>,
    role: Option<String>,
    max_elements: Option<usize>,
    /// Seconds to keep looking until `find`/`role` matches (a page still loading).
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
pub(super) struct SnapshotDto {
    pub(super) id: String,
    pub(super) app: String,
    pub(super) window_title: String,
    pub(super) count: usize,
    pub(super) truncated: bool,
    pub(super) elements: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) note: Option<String>,
}

impl SnapshotDto {
    pub(super) fn new(snap: Snapshot, query: &Query, max_elements: usize, capture_max: usize) -> Self {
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

pub(super) async fn windows() -> Response {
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

pub(super) async fn snapshot(payload: Result<Json<SnapshotRequest>, JsonRejection>) -> Response {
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

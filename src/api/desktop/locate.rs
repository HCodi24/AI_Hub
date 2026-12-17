//! Finding what an action points at: search queries, snapshot refs, and the target window.

use std::time::Duration;

use crate::features::desktop::{
    launch, scope, stop_requested,
    uia::{self, Snapshot, Target, WindowInfo},
    DesktopError, DesktopResult,
};

pub(super) fn no_match_note(total: usize, capture_limit_hit: bool) -> String {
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
pub(super) struct Query {
    pub(super) terms: Vec<String>,
    pub(super) roles: Vec<String>,
}

impl Query {
    pub(super) fn new(find: Option<&str>, role: Option<&str>) -> Self {
        let split = |raw: Option<&str>| {
            raw.unwrap_or_default()
                .split('|')
                .map(|part| part.trim().to_lowercase())
                .filter(|part| !part.is_empty())
                .collect()
        };
        Self { terms: split(find), roles: split(role) }
    }

    pub(super) fn is_empty(&self) -> bool {
        self.terms.is_empty() && self.roles.is_empty()
    }

    pub(super) fn matches(&self, el: &uia::Element) -> bool {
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
pub(super) struct Locator {
    pub(super) target: Target,
    pub(super) query: Query,
    /// How long to keep looking while nothing matches yet.
    pub(super) wait: Duration,
}

/// What an action points at: a ref from an earlier snapshot, or a query that must match exactly one element.
#[derive(Debug, PartialEq, Eq)]
pub(super) enum Pick {
    Ref(String, String),
    Find(Locator),
}

impl Pick {
    pub(super) fn resolve(self) -> DesktopResult<(String, String)> {
        match self {
            Pick::Ref(snapshot, ref_id) => Ok((snapshot, ref_id)),
            Pick::Find(locator) => locate(&locator),
        }
    }
}

#[derive(Debug, PartialEq, Eq)]
pub(super) enum ClickTarget {
    Ref { snapshot: String, ref_id: String },
    Point { x: i32, y: i32 },
    Find(Locator),
}

pub(super) fn parse_snapshot_target(app: Option<String>, window: Option<String>) -> DesktopResult<Target> {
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

pub(super) fn resolve_snapshot_target_app(target: &Target) -> DesktopResult<String> {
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

pub(super) fn foreground_app() -> DesktopResult<String> {
    let windows = uia::list_windows()?;
    let fg = windows.into_iter().find(|w| w.foreground).ok_or_else(|| {
        DesktopError::NotFound("Không tìm thấy cửa sổ đang hiển thị ở tiền cảnh.".into())
    })?;
    Ok(fg.app)
}

pub(super) fn parse_optional_ref(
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
pub(super) fn parse_locator(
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

pub(super) fn parse_pick(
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
pub(super) const FIND_CAPTURE_MAX: usize = 1000;
const MAX_CANDIDATES: usize = 10;

pub(super) const MAX_WAIT_SECS: u64 = 15;
const WAIT_POLL: Duration = Duration::from_millis(300);

pub(super) fn wait_duration(wait: Option<u64>) -> Duration {
    Duration::from_secs(wait.unwrap_or(0).min(MAX_WAIT_SECS))
}

pub(super) fn wait_without_query() -> DesktopError {
    DesktopError::InvalidInput("Tham số 'wait' chỉ dùng kèm 'find' hoặc 'role' (chờ tới khi chữ đó xuất hiện).".into())
}

/// Sleeps between polls of a page that is still loading; a stop or a lost grant ends the wait at once.
pub(super) fn pause_before_retry() -> DesktopResult<()> {
    std::thread::sleep(WAIT_POLL);
    if stop_requested() {
        return Err(DesktopError::Stopped);
    }
    scope::check_granted().map(|_| ())
}

/// Finds the one element a locator names, never guessing: no match or several matches act on nothing.
/// With `wait`, a missing element is looked for again until it appears or the time is up.
pub(super) fn locate(locator: &Locator) -> DesktopResult<(String, String)> {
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

pub(super) fn pick_one(snap: &Snapshot, query: &Query) -> DesktopResult<(String, String)> {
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

pub(super) fn parse_click_target(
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

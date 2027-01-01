//! Windows UI Automation (UIA) tree inspection and snapshot/ref resolution.
//!
//! # COM Threading Model
//! All UI Automation COM calls run on a single dedicated background worker thread
//! initialized once with `CoInitializeEx(None, COINIT_MULTITHREADED)` (MTA).
//! Public synchronous functions communicate with the worker over bounded reply
//! channels, avoiding apartment conflicts with caller threads and keeping a
//! single `IUIAutomation` instance alive for fast repeated snapshots.

mod actions;
mod capture;
#[cfg(test)]
mod tests;
mod win32;
mod worker;

use std::collections::HashMap;

use windows::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowThreadProcessId};

use super::{cursor, scope};
use crate::core::text::truncate_chars;
use crate::features::desktop::{stop_requested, DesktopError, DesktopResult};

pub use win32::list_windows;

/// Metadata for a visible top-level desktop window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct WindowInfo {
    pub hwnd: isize,
    pub title: String,
    /// Process executable name without `.exe`, lower-case.
    pub app: String,
    pub pid: u32,
    pub foreground: bool,
}

/// Target selector for capturing a UI Automation snapshot.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Target {
    /// Match windows by lower-case executable name (with or without `.exe`).
    App(String),
    /// Match windows by case-insensitive title substring.
    Window(String),
    /// Capture the current foreground window.
    Foreground,
}

/// Snapshot representation of a single UI Automation element.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Element {
    /// Short element reference bound to its snapshot (`"e1"`, `"e2"`, ...).
    pub ref_id: String,
    pub role: String,
    pub name: String,
    pub value: Option<String>,
    pub x: i32,
    pub y: i32,
    pub width: i32,
    pub height: i32,
    pub enabled: bool,
    pub interactive: bool,
    pub app: String,
    pub pid: u32,
    /// Outside the visible area (e.g. below the fold); it is scrolled into view before an action.
    pub offscreen: bool,
}

impl Element {
    pub(crate) fn compact_line(&self) -> String {
        let mut line = compact_element_line(
            Some(&self.ref_id),
            &self.role,
            &self.name,
            self.value.as_deref(),
            self.enabled,
            self.interactive,
        );
        if self.offscreen {
            line.push_str(" offscreen");
        }
        line
    }

    /// Returns the screen pixel coordinates of the element's center point.
    pub fn center(&self) -> (i32, i32) {
        (self.x + self.width / 2, self.y + self.height / 2)
    }
}

pub(self) fn compact_element_line(
    reference: Option<&str>,
    role: &str,
    name: &str,
    value: Option<&str>,
    enabled: bool,
    interactive: bool,
) -> String {
    let quote = |text| serde_json::json!(truncate_chars(text, 80));
    let mut line = String::new();
    if let Some(reference) = reference {
        line.push_str(reference);
        line.push(' ');
    }
    line.push_str(&format!("{role} {}", quote(name)));
    if let Some(value) = value.filter(|value| !value.is_empty()) {
        line.push_str(&format!(" value={}", quote(value)));
    }
    if !enabled {
        line.push_str(" disabled");
    }
    if !interactive {
        line.push_str(" static");
    }
    line
}

/// A point-in-time accessibility tree snapshot of a window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Snapshot {
    /// Short random snapshot identifier.
    pub id: String,
    pub app: String,
    pub window_title: String,
    pub elements: Vec<Element>,
}

/// Captures a UI Automation snapshot of the targeted window and caches it for ref resolution.
/// `include_offscreen` also lists controls outside the visible area, such as a form below the fold.
pub fn snapshot(
    target: &Target,
    interactive_only: bool,
    max_elements: usize,
    include_offscreen: bool,
) -> DesktopResult<Snapshot> {
    if stop_requested() {
        return Err(DesktopError::Stopped);
    }

    let windows = list_windows()?;
    let win = win32::select_target_window(&windows, target)?;

    worker::run_on_worker(move |ctx| {
        let mut handles = HashMap::new();
        let elements = capture::capture_window_elements(
            ctx,
            win.hwnd,
            &win.app,
            win.pid,
            interactive_only,
            max_elements,
            include_offscreen,
            &mut handles,
        )?;
        let snapshot = Snapshot {
            id: worker::generate_snapshot_id(),
            app: win.app,
            window_title: win.title,
            elements,
        };
        let mut store = ctx.snapshots.borrow_mut();
        store.insert(snapshot.clone(), win.hwnd, handles);
        Ok(snapshot)
    })
}

pub(crate) enum Action {
    Invoke,
    Focus,
    Scroll { dx: i32, dy: i32 },
}

pub(crate) fn act(snapshot: String, reference: String, action: Action) -> DesktopResult<Element> {
    let (target, hwnd) = {
        let snapshot = snapshot.clone();
        let reference = reference.clone();
        worker::run_on_worker(move |ctx| {
            {
                let snapshots = ctx.snapshots.borrow();
                let (stored, hwnd, _) = snapshots.target(&snapshot, &reference)?;
                scope::check(&stored.app)?;
                if !win32::is_foreground(hwnd) {
                    return Err(DesktopError::InvalidInput(
                        "Cửa sổ đích không ở trước: gọi open APP, hoặc dùng find kèm app (tự đưa cửa sổ lên), rồi thử lại.".into(),
                    ));
                }
            }
            actions::bring_into_view(ctx, &snapshot, &reference)?;
            let snapshots = ctx.snapshots.borrow();
            let (stored, hwnd, handle) = snapshots.target(&snapshot, &reference)?;
            actions::verify_target(ctx, stored, handle)?;
            Ok((stored.clone(), hwnd))
        })?
    };
    let (x, y) = target.center();
    cursor::approach(hwnd, x, y, &target.app)?;
    worker::run_on_worker(move |ctx| {
        let snapshots = ctx.snapshots.borrow();
        let (stored, hwnd, handle) = snapshots.target(&snapshot, &reference)?;
        scope::check(&stored.app)?;
        actions::verify_target(ctx, stored, handle)?;
        if !win32::is_foreground(hwnd) {
            return Err(DesktopError::StaleRef);
        }
        scope::check(&stored.app)?;
        match action {
            Action::Invoke => actions::invoke(handle)?,
            Action::Focus => {
                unsafe { handle.SetFocus() }.map_err(actions::map_com_error)?;
                let focused =
                    unsafe { ctx.automation.GetFocusedElement() }.map_err(actions::map_com_error)?;
                let matches = unsafe { ctx.automation.CompareElements(handle, &focused) }
                    .map_err(actions::map_com_error)?;
                if !matches.as_bool() || !win32::is_foreground(hwnd) {
                    return Err(DesktopError::StaleRef);
                }
            }
            Action::Scroll { dx, dy } => actions::scroll(ctx, handle, stored, dx, dy)?,
        }
        Ok(stored.clone())
    })
}

/// Reads the settled foreground state without exposing windows outside the current grant.
pub(crate) fn action_observation() -> DesktopResult<(Option<String>, Option<String>)> {
    worker::run_on_worker(|ctx| {
        let hwnd = unsafe { GetForegroundWindow() };
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        let app = win32::process_app_name(pid)?;
        scope::check(&app)?;

        let title = win32::window_title(hwnd);
        let focused = capture::focused_line(ctx, pid);
        if !win32::is_foreground(hwnd.0 as isize) {
            return Ok((None, None));
        }
        scope::check(&app)?;
        Ok((Some(title), focused))
    })
}

/// The foreground window and the center of its focused control, when that control belongs to the foreground
/// process and has a visible size.
pub(crate) fn focused_target() -> DesktopResult<Option<(isize, i32, i32)>> {
    worker::run_on_worker(|ctx| {
        let hwnd = unsafe { GetForegroundWindow() };
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        let Ok(element) = (unsafe { ctx.automation.GetFocusedElement() }) else {
            return Ok(None);
        };
        if unsafe { element.CurrentProcessId() }.ok().map(|id| id as u32) != Some(pid) {
            return Ok(None);
        }
        let Ok(rect) = (unsafe { element.CurrentBoundingRectangle() }) else {
            return Ok(None);
        };
        if rect.right <= rect.left || rect.bottom <= rect.top {
            return Ok(None);
        }
        Ok(Some((
            hwnd.0 as isize,
            (rect.left + rect.right) / 2,
            (rect.top + rect.bottom) / 2,
        )))
    })
}

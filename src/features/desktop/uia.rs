//! Windows UI Automation (UIA) tree inspection and snapshot/ref resolution.
//!
//! # COM Threading Model
//! All UI Automation COM calls run on a single dedicated background worker thread
//! initialized once with `CoInitializeEx(None, COINIT_MULTITHREADED)` (MTA).
//! Public synchronous functions communicate with the worker over bounded reply
//! channels, avoiding apartment conflicts with caller threads and keeping a
//! single `IUIAutomation` instance alive for fast repeated snapshots.

use std::cell::RefCell;
use std::collections::{HashMap, VecDeque};
use std::ffi::c_void;
use std::sync::mpsc::{self, Sender};
use std::sync::Mutex;

use windows::core::{Interface, BOOL, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED,
};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::Accessibility::{
    CUIAutomation, IUIAutomation, IUIAutomationCacheRequest, IUIAutomationElement,
    IUIAutomationTreeWalker, IUIAutomationValuePattern, TreeScope, TreeScope_Children, TreeScope_Element,
    UIA_AppBarControlTypeId, UIA_BoundingRectanglePropertyId, UIA_ButtonControlTypeId,
    UIA_CalendarControlTypeId, UIA_CheckBoxControlTypeId, UIA_ComboBoxControlTypeId,
    UIA_ControlTypePropertyId, UIA_CustomControlTypeId, UIA_DataGridControlTypeId,
    UIA_DataItemControlTypeId, UIA_DocumentControlTypeId, UIA_EditControlTypeId,
    UIA_GroupControlTypeId, UIA_HeaderControlTypeId, UIA_HeaderItemControlTypeId,
    UIA_HyperlinkControlTypeId, UIA_ImageControlTypeId, UIA_IsEnabledPropertyId,
    UIA_IsOffscreenPropertyId, UIA_ListControlTypeId, UIA_ListItemControlTypeId,
    UIA_MenuBarControlTypeId, UIA_MenuControlTypeId, UIA_MenuItemControlTypeId,
    UIA_NamePropertyId, UIA_PaneControlTypeId, UIA_ProcessIdPropertyId,
    UIA_ProgressBarControlTypeId, UIA_RadioButtonControlTypeId, UIA_ScrollBarControlTypeId,
    UIA_SemanticZoomControlTypeId, UIA_SeparatorControlTypeId, UIA_SliderControlTypeId,
    UIA_SpinnerControlTypeId, UIA_SplitButtonControlTypeId, UIA_StatusBarControlTypeId,
    UIA_TabControlTypeId, UIA_TabItemControlTypeId, UIA_TableControlTypeId,
    UIA_TextControlTypeId, UIA_ThumbControlTypeId, UIA_TitleBarControlTypeId,
    UIA_ToolBarControlTypeId, UIA_ToolTipControlTypeId, UIA_TreeControlTypeId,
    UIA_TreeItemControlTypeId, UIA_ValuePatternId, UIA_ValueValuePropertyId,
    UIA_WindowControlTypeId, UIA_CONTROLTYPE_ID,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetForegroundWindow, GetWindowLongW, GetWindowRect,
    GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible,
    GWL_EXSTYLE, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
};

use super::{cursor::{self, CursorDpiContext}, scope};
use crate::core::text::truncate_chars;
use crate::features::desktop::{stop_requested, DesktopError, DesktopResult};
use windows::Win32::UI::Accessibility as patterns;

const MAX_STORED_SNAPSHOTS: usize = 5;
const MIN_VISITED_BUDGET: usize = 2000;
const VISITED_MULTIPLIER: usize = 10;
const RECT_MATCH_TOLERANCE_PX: i32 = 8;
const E_ACCESSDENIED_CODE: i32 = 0x8007_0005_u32 as i32;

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

fn compact_element_line(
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

/// Lists visible, titled top-level windows, skipping cloaked and zero-size/tool windows.
pub fn list_windows() -> DesktopResult<Vec<WindowInfo>> {
    struct EnumState {
        foreground: HWND,
        windows: Vec<WindowInfo>,
    }

    unsafe extern "system" fn enum_proc(hwnd: HWND, lparam: LPARAM) -> BOOL {
        if lparam.0 == 0 {
            return BOOL(1);
        }
        let state = unsafe { &mut *(lparam.0 as *mut EnumState) };

        if !unsafe { IsWindowVisible(hwnd) }.as_bool() {
            return BOOL(1);
        }
        if is_window_cloaked(hwnd) {
            return BOOL(1);
        }

        let ex_style = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
        if (ex_style & WS_EX_TOOLWINDOW.0) != 0 && (ex_style & WS_EX_APPWINDOW.0) == 0 {
            return BOOL(1);
        }

        let mut rect = RECT::default();
        if unsafe { GetWindowRect(hwnd, &mut rect) }.is_err() {
            return BOOL(1);
        }
        if (rect.right - rect.left) <= 0 || (rect.bottom - rect.top) <= 0 {
            return BOOL(1);
        }

        let title = window_title(hwnd);
        if title.trim().is_empty() {
            return BOOL(1);
        }

        let mut pid: u32 = 0;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        let app = process_app_name(pid).unwrap_or_default();

        state.windows.push(WindowInfo {
            hwnd: hwnd.0 as isize,
            title,
            app,
            pid,
            foreground: hwnd == state.foreground,
        });

        BOOL(1)
    }

    let mut state = EnumState {
        foreground: unsafe { GetForegroundWindow() },
        windows: Vec::new(),
    };

    unsafe {
        EnumWindows(
            Some(enum_proc),
            LPARAM(&mut state as *mut EnumState as isize),
        )
    }
    .map_err(map_com_error)?;

    Ok(state.windows)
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
    let win = select_target_window(&windows, target)?;

    run_on_worker(move |ctx| {
        let mut handles = HashMap::new();
        let elements = capture_window_elements(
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
            id: generate_snapshot_id(),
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
        run_on_worker(move |ctx| {
            {
                let snapshots = ctx.snapshots.borrow();
                let (stored, hwnd, _) = snapshots.target(&snapshot, &reference)?;
                scope::check(&stored.app)?;
                if !is_foreground(hwnd) {
                    return Err(DesktopError::InvalidInput(
                        "Cửa sổ đích không ở trước: gọi open APP, hoặc dùng find kèm app (tự đưa cửa sổ lên), rồi thử lại.".into(),
                    ));
                }
            }
            bring_into_view(ctx, &snapshot, &reference)?;
            let snapshots = ctx.snapshots.borrow();
            let (stored, hwnd, handle) = snapshots.target(&snapshot, &reference)?;
            verify_target(ctx, stored, handle)?;
            Ok((stored.clone(), hwnd))
        })?
    };
    let (x, y) = target.center();
    cursor::approach(hwnd, x, y, &target.app)?;
    run_on_worker(move |ctx| {
        let snapshots = ctx.snapshots.borrow();
        let (stored, hwnd, handle) = snapshots.target(&snapshot, &reference)?;
        scope::check(&stored.app)?;
        verify_target(ctx, stored, handle)?;
        if !is_foreground(hwnd) {
            return Err(DesktopError::StaleRef);
        }
        scope::check(&stored.app)?;
        match action {
            Action::Invoke => invoke(handle)?,
            Action::Focus => {
                unsafe { handle.SetFocus() }.map_err(map_com_error)?;
                let focused = unsafe { ctx.automation.GetFocusedElement() }.map_err(map_com_error)?;
                let matches = unsafe { ctx.automation.CompareElements(handle, &focused) }
                    .map_err(map_com_error)?;
                if !matches.as_bool() || !is_foreground(hwnd) {
                    return Err(DesktopError::StaleRef);
                }
            }
            Action::Scroll { dx, dy } => scroll(ctx, handle, stored, dx, dy)?,
        }
        Ok(stored.clone())
    })
}

/// Reads the settled foreground state without exposing windows outside the current grant.
pub(crate) fn action_observation() -> DesktopResult<(Option<String>, Option<String>)> {
    run_on_worker(|ctx| {
        let hwnd = unsafe { GetForegroundWindow() };
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(hwnd, Some(&mut pid)) };
        let app = process_app_name(pid)?;
        scope::check(&app)?;

        let title = window_title(hwnd);
        let focused = focused_line(ctx, pid);
        if !is_foreground(hwnd.0 as isize) {
            return Ok((None, None));
        }
        scope::check(&app)?;
        Ok((Some(title), focused))
    })
}

/// The foreground window and the center of its focused control, when that control belongs to the foreground
/// process and has a visible size.
pub(crate) fn focused_target() -> DesktopResult<Option<(isize, i32, i32)>> {
    run_on_worker(|ctx| {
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
        Ok(Some((hwnd.0 as isize, (rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2)))
    })
}

fn focused_line(ctx: &UiaWorkerContext, foreground_pid: u32) -> Option<String> {
    let element = unsafe { ctx.automation.GetFocusedElement() }.ok()?;
    let pid = unsafe { element.CurrentProcessId() }.ok()? as u32;
    if pid != foreground_pid {
        scope::check(&process_app_name(pid).ok()?).ok()?;
    }
    let control_type = unsafe { element.CurrentControlType() }.ok()?;
    let (role, interactive) = map_control_type(control_type);
    let name = unsafe { element.CurrentName() }.ok()?.to_string();
    let enabled = unsafe { element.CurrentIsEnabled() }.ok()?.as_bool();
    let value = if unsafe { element.CurrentIsPassword() }.ok()?.as_bool() {
        None
    } else {
        unsafe { element.GetCurrentPattern(UIA_ValuePatternId) }
            .ok()
            .and_then(|pattern| pattern.cast::<IUIAutomationValuePattern>().ok())
            .and_then(|pattern| unsafe { pattern.CurrentValue() }.ok())
            .map(|value| value.to_string())
    };
    Some(compact_element_line(
        None,
        role,
        &name,
        value.as_deref(),
        enabled,
        interactive,
    ))
}

fn is_foreground(hwnd: isize) -> bool {
    unsafe { GetForegroundWindow().0 as isize == hwnd }
}

struct HandleGuard(HANDLE);

impl Drop for HandleGuard {
    fn drop(&mut self) {
        if !self.0.0.is_null() {
            let _ = unsafe { CloseHandle(self.0) };
        }
    }
}

fn is_window_cloaked(hwnd: HWND) -> bool {
    let mut cloaked: u32 = 0;
    let res = unsafe {
        DwmGetWindowAttribute(
            hwnd,
            DWMWA_CLOAKED,
            &mut cloaked as *mut u32 as *mut c_void,
            std::mem::size_of::<u32>() as u32,
        )
    };
    res.is_ok() && cloaked != 0
}

fn window_title(hwnd: HWND) -> String {
    let len = unsafe { GetWindowTextLengthW(hwnd) };
    if len <= 0 {
        return String::new();
    }
    let mut buf = vec![0u16; (len as usize) + 1];
    let copied = unsafe { GetWindowTextW(hwnd, &mut buf) };
    if copied <= 0 {
        return String::new();
    }
    String::from_utf16_lossy(&buf[..copied as usize])
}

fn process_app_name(pid: u32) -> DesktopResult<String> {
    if pid == 0 {
        return Ok(String::new());
    }
    let handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) }
        .map_err(map_com_error)?;
    let _guard = HandleGuard(handle);

    let mut buf = vec![0u16; 1024];
    let mut len = buf.len() as u32;
    unsafe {
        QueryFullProcessImageNameW(
            handle,
            PROCESS_NAME_WIN32,
            PWSTR(buf.as_mut_ptr()),
            &mut len,
        )
    }
    .map_err(map_com_error)?;

    let full_path = String::from_utf16_lossy(&buf[..len as usize]);
    Ok(exe_path_to_app_name(&full_path))
}

struct UiaWorkerContext {
    automation: IUIAutomation,
    control_walker: IUIAutomationTreeWalker,
    tree_cache_request: IUIAutomationCacheRequest,
    verify_cache_request: IUIAutomationCacheRequest,
    snapshots: RefCell<SnapshotStore>,
}

type WorkerJob = Box<dyn FnOnce(&UiaWorkerContext) + Send + 'static>;

static WORKER_TX: Mutex<Option<Sender<WorkerJob>>> = Mutex::new(None);

fn run_on_worker<T, F>(f: F) -> DesktopResult<T>
where
    T: Send + 'static,
    F: FnOnce(&UiaWorkerContext) -> DesktopResult<T> + Send + 'static,
{
    let tx = get_or_spawn_worker()?;
    let (reply_tx, reply_rx) = mpsc::sync_channel::<DesktopResult<T>>(1);
    let job: WorkerJob = Box::new(move |ctx| {
        let _ = reply_tx.send(f(ctx));
    });

    tx.send(job).map_err(|_| {
        DesktopError::Internal("Luồng nền Windows UI Automation không còn phản hồi.".into())
    })?;

    reply_rx.recv().map_err(|_| {
        DesktopError::Internal("Không nhận được kết quả từ luồng nền Windows UI Automation.".into())
    })?
}

fn get_or_spawn_worker() -> DesktopResult<Sender<WorkerJob>> {
    let mut guard = WORKER_TX
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    if let Some(tx) = guard.as_ref() {
        return Ok(tx.clone());
    }

    let (job_tx, job_rx) = mpsc::channel::<WorkerJob>();
    let (init_tx, init_rx) = mpsc::sync_channel::<DesktopResult<()>>(1);

    std::thread::Builder::new()
        .name("desktop-uia".into())
        .spawn(move || {
            let _dpi = match CursorDpiContext::enter() {
                Ok(context) => context,
                Err(err) => {
                    let _ = init_tx.send(Err(err));
                    return;
                }
            };
            let hr = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) };
            if hr.is_err() {
                let _ = init_tx.send(Err(DesktopError::Internal(format!(
                    "Không thể khởi tạo COM MTA cho UI Automation (0x{:08X}).",
                    hr.0 as u32
                ))));
                return;
            }

            let ctx = match init_worker_context() {
                Ok(ctx) => {
                    let _ = init_tx.send(Ok(()));
                    ctx
                }
                Err(err) => {
                    let _ = init_tx.send(Err(err));
                    return;
                }
            };

            while let Ok(job) = job_rx.recv() {
                job(&ctx);
            }
        })
        .map_err(|err| {
            DesktopError::Internal(format!(
                "Không thể tạo luồng nền Windows UI Automation: {err}"
            ))
        })?;

    let init_res = init_rx.recv().map_err(|_| {
        DesktopError::Internal("Luồng nền Windows UI Automation dừng đột ngột khi khởi tạo.".into())
    })?;
    init_res?;

    *guard = Some(job_tx.clone());
    Ok(job_tx)
}

fn init_worker_context() -> DesktopResult<UiaWorkerContext> {
    let automation: IUIAutomation =
        unsafe { CoCreateInstance(&CUIAutomation, None, CLSCTX_INPROC_SERVER) }
            .map_err(map_com_error)?;

    let control_condition = unsafe { automation.ControlViewCondition() }.map_err(map_com_error)?;
    let control_walker = unsafe { automation.ControlViewWalker() }.map_err(map_com_error)?;

    let tree_cache_request = unsafe { automation.CreateCacheRequest() }.map_err(map_com_error)?;
    unsafe {
        tree_cache_request
            .AddProperty(UIA_NamePropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddProperty(UIA_ControlTypePropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddProperty(UIA_BoundingRectanglePropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddProperty(UIA_IsEnabledPropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddProperty(UIA_IsOffscreenPropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddProperty(UIA_ProcessIdPropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddProperty(UIA_ValueValuePropertyId)
            .map_err(map_com_error)?;
        tree_cache_request
            .AddPattern(UIA_ValuePatternId)
            .map_err(map_com_error)?;
        tree_cache_request
            .SetTreeFilter(&control_condition)
            .map_err(map_com_error)?;
        tree_cache_request
            .SetTreeScope(TreeScope(TreeScope_Element.0 | TreeScope_Children.0))
            .map_err(map_com_error)?;
    }

    let verify_cache_request = unsafe { automation.CreateCacheRequest() }.map_err(map_com_error)?;
    unsafe {
        verify_cache_request
            .AddProperty(UIA_NamePropertyId)
            .map_err(map_com_error)?;
        verify_cache_request
            .AddProperty(UIA_ControlTypePropertyId)
            .map_err(map_com_error)?;
        verify_cache_request
            .AddProperty(UIA_BoundingRectanglePropertyId)
            .map_err(map_com_error)?;
        verify_cache_request
            .AddProperty(UIA_IsOffscreenPropertyId)
            .map_err(map_com_error)?;
        verify_cache_request
            .AddProperty(UIA_ProcessIdPropertyId)
            .map_err(map_com_error)?;
        verify_cache_request
            .AddProperty(UIA_IsEnabledPropertyId)
            .map_err(map_com_error)?;
        verify_cache_request
            .SetTreeScope(TreeScope_Element)
            .map_err(map_com_error)?;
    }

    Ok(UiaWorkerContext {
        automation,
        control_walker,
        tree_cache_request,
        verify_cache_request,
        snapshots: RefCell::new(SnapshotStore::new()),
    })
}

#[allow(clippy::too_many_arguments)]
fn capture_window_elements(
    ctx: &UiaWorkerContext,
    hwnd_raw: isize,
    app: &str,
    fallback_pid: u32,
    interactive_only: bool,
    max_elements: usize,
    include_offscreen: bool,
    handles: &mut ElementHandles,
) -> DesktopResult<Vec<Element>> {
    if max_elements == 0 {
        return Ok(Vec::new());
    }

    let hwnd = HWND(hwnd_raw as *mut c_void);
    let root = unsafe {
        ctx.automation
            .ElementFromHandleBuildCache(hwnd, &ctx.tree_cache_request)
    }
    .map_err(map_com_error)?;

    let visit_budget = max_elements
        .saturating_mul(VISITED_MULTIPLIER)
        .max(MIN_VISITED_BUDGET);
    let mut elements = Vec::with_capacity(max_elements.min(512));
    let mut queue: VecDeque<(IUIAutomationElement, bool)> = VecDeque::new();
    queue.push_back((root, true));
    let mut visited = 0usize;

    while elements.len() < max_elements && visited < visit_budget {
        if stop_requested() {
            return Err(DesktopError::Stopped);
        }
        let Some((elem, has_cached_children)) = queue.pop_front() else {
            break;
        };
        visited += 1;

        let is_offscreen = unsafe { elem.CachedIsOffscreen() }
            .map(|b| b.as_bool())
            .unwrap_or(false);

        if !is_offscreen || include_offscreen {
            if let Ok(rect) = unsafe { elem.CachedBoundingRectangle() } {
                let width = rect.right - rect.left;
                let height = rect.bottom - rect.top;
                if width > 0 && height > 0 {
                    let control_type = unsafe { elem.CachedControlType() }
                        .unwrap_or(UIA_CustomControlTypeId);
                    let (role, interactive) = map_control_type(control_type);

                    if !interactive_only || interactive {
                        let name = unsafe { elem.CachedName() }
                            .map(|b| b.to_string())
                            .unwrap_or_default();
                        let enabled = unsafe { elem.CachedIsEnabled() }
                            .map(|b| b.as_bool())
                            .unwrap_or(true);
                        let pid = unsafe { elem.CachedProcessId() }
                            .ok()
                            .filter(|&p| p > 0)
                            .map(|p| p as u32)
                            .unwrap_or(fallback_pid);
                        let value = read_cached_value(&elem);
                        let ref_id = format_ref_id(elements.len() + 1);
                        handles.insert(ref_id.clone(), elem.clone());

                        elements.push(Element {
                            ref_id,
                            role: role.to_string(),
                            name,
                            value,
                            x: rect.left,
                            y: rect.top,
                            width,
                            height,
                            enabled,
                            interactive,
                            app: app.to_string(),
                            pid,
                            offscreen: is_offscreen,
                        });
                    }
                }
            }
        }

        if elements.len() >= max_elements || visited >= visit_budget || (is_offscreen && !include_offscreen) {
            continue;
        }

        let children_res = if has_cached_children {
            unsafe { elem.GetCachedChildren() }
        } else {
            unsafe { elem.BuildUpdatedCache(&ctx.tree_cache_request) }
                .and_then(|updated| unsafe { updated.GetCachedChildren() })
        };

        if let Ok(children) = children_res {
            let count = unsafe { children.Length() }.unwrap_or(0).max(0);
            for idx in 0..count {
                if let Ok(child) = unsafe { children.GetElement(idx) } {
                    queue.push_back((child, false));
                }
            }
        }
    }

    Ok(elements)
}

/// Scrolls an offscreen target into view and records where it settled, so the cursor and the identity check use
/// its new position.
fn bring_into_view(ctx: &UiaWorkerContext, snapshot_id: &str, reference: &str) -> DesktopResult<()> {
    use patterns::*;
    let mut snapshots = ctx.snapshots.borrow_mut();
    let (snapshot, _, handles) = snapshots
        .entries
        .iter_mut()
        .rev()
        .find(|(snap, _, _)| snap.id == snapshot_id)
        .ok_or(DesktopError::StaleRef)?;
    let element = snapshot
        .elements
        .iter_mut()
        .find(|element| element.ref_id == reference)
        .ok_or(DesktopError::StaleRef)?;
    let handle = handles.get(reference).ok_or(DesktopError::StaleRef)?;
    let read = || unsafe { handle.BuildUpdatedCache(&ctx.verify_cache_request) }.map_err(|_| DesktopError::StaleRef);
    let offscreen = |live: &IUIAutomationElement| unsafe { live.CachedIsOffscreen() }.map(|b| b.as_bool()).unwrap_or(false);
    if !offscreen(&read()?) {
        return Ok(());
    }
    scope::check(&element.app)?;
    let pattern = unsafe { handle.GetCurrentPattern(UIA_ScrollItemPatternId) }
        .and_then(|pattern| pattern.cast::<IUIAutomationScrollItemPattern>())
        .map_err(|_| {
            DesktopError::InvalidInput(
                "Phần tử nằm ngoài màn hình và không tự cuộn tới được; hãy scroll tới nó rồi thử lại.".into(),
            )
        })?;
    unsafe { pattern.ScrollIntoView() }.map_err(map_com_error)?;
    // Browsers scroll smoothly: wait until the element is inside the viewport and has stopped moving.
    let mut last = None;
    for _ in 0..12 {
        std::thread::sleep(std::time::Duration::from_millis(60));
        let live = read()?;
        let rect = unsafe { live.CachedBoundingRectangle() }.map_err(map_com_error)?;
        if offscreen(&live) || rect.right <= rect.left || rect.bottom <= rect.top {
            continue;
        }
        let settled = last == Some((rect.left, rect.top));
        last = Some((rect.left, rect.top));
        (element.x, element.y) = (rect.left, rect.top);
        (element.width, element.height) = (rect.right - rect.left, rect.bottom - rect.top);
        element.offscreen = false;
        if settled {
            break;
        }
    }
    if element.offscreen {
        return Err(DesktopError::InvalidInput("Đã cuộn nhưng phần tử vẫn nằm ngoài màn hình.".into()));
    }
    Ok(())
}

fn verify_target(
    ctx: &UiaWorkerContext,
    stored: &Element,
    handle: &IUIAutomationElement,
) -> DesktopResult<()> {
    let live = unsafe { handle.BuildUpdatedCache(&ctx.verify_cache_request) }
        .map_err(|err| if is_access_denied(&err) { map_com_error(err) } else { DesktopError::StaleRef })?;
    let valid = || {
        if unsafe { live.CachedIsOffscreen() }.ok()?.as_bool()
            || !unsafe { live.CachedIsEnabled() }.ok()?.as_bool()
            || unsafe { live.CachedProcessId() }.ok()? as u32 != stored.pid
        {
            return Some(false);
        }
        let rect = unsafe { live.CachedBoundingRectangle() }.ok()?;
        let control_type = unsafe { live.CachedControlType() }.ok()?;
        let name = unsafe { live.CachedName() }.ok()?.to_string();
        Some(live_element_matches(
            stored,
            map_control_type(control_type).0,
            &name,
            (rect.left, rect.top, rect.right - rect.left, rect.bottom - rect.top),
            stored.center(),
        ))
    };
    if valid() != Some(true) {
        return Err(DesktopError::StaleRef);
    }
    Ok(())
}

fn invoke(element: &IUIAutomationElement) -> DesktopResult<()> {
    use patterns::*;
    unsafe {
        if let Ok(pattern) = element.GetCurrentPattern(UIA_InvokePatternId)
            .and_then(|pattern| pattern.cast::<IUIAutomationInvokePattern>())
        {
            return pattern.Invoke().map_err(map_com_error);
        }
        if let Ok(pattern) = element.GetCurrentPattern(UIA_SelectionItemPatternId)
            .and_then(|pattern| pattern.cast::<IUIAutomationSelectionItemPattern>())
        {
            return pattern.Select().map_err(map_com_error);
        }
        if let Ok(pattern) = element.GetCurrentPattern(UIA_TogglePatternId)
            .and_then(|pattern| pattern.cast::<IUIAutomationTogglePattern>())
        {
            return pattern.Toggle().map_err(map_com_error);
        }
        if let Ok(pattern) = element.GetCurrentPattern(UIA_LegacyIAccessiblePatternId)
            .and_then(|pattern| pattern.cast::<IUIAutomationLegacyIAccessiblePattern>())
        {
            if !pattern.CurrentDefaultAction().map_err(map_com_error)?.is_empty() {
                return pattern.DoDefaultAction().map_err(map_com_error);
            }
        }
    }
    Err(DesktopError::InvalidInput(
        "Phần tử này không hỗ trợ bấm qua Windows UI Automation.".into(),
    ))
}

fn scroll(
    ctx: &UiaWorkerContext,
    element: &IUIAutomationElement,
    target: &Element,
    dx: i32,
    dy: i32,
) -> DesktopResult<()> {
    use patterns::*;
    let mut element = element.clone();
    for _ in 0..=8 {
        if unsafe { element.CurrentProcessId() }.map_err(map_com_error)? as u32 != target.pid {
            break;
        }
        if let Ok(pattern) = unsafe { element.GetCurrentPattern(UIA_ScrollPatternId) }
            .and_then(|pattern| pattern.cast::<IUIAutomationScrollPattern>())
        {
            for step in 0..dx.unsigned_abs().max(dy.unsigned_abs()) {
                scope::check(&target.app)?;
                let amount = |delta: i32| match delta {
                    _ if step >= delta.unsigned_abs() => ScrollAmount_NoAmount,
                    ..=-1 => ScrollAmount_SmallDecrement,
                    _ => ScrollAmount_SmallIncrement,
                };
                unsafe { pattern.Scroll(amount(dx), amount(dy)) }.map_err(map_com_error)?;
            }
            return Ok(());
        }
        match unsafe { ctx.control_walker.GetParentElement(&element) } {
            Ok(parent) => element = parent,
            Err(_) => break,
        }
    }
    Err(DesktopError::InvalidInput(
        "Phần tử này không hỗ trợ cuộn qua Windows UI Automation.".into(),
    ))
}

fn read_cached_value(elem: &IUIAutomationElement) -> Option<String> {
    let unk = unsafe { elem.GetCachedPattern(UIA_ValuePatternId) }.ok()?;
    let pattern: IUIAutomationValuePattern = unk.cast().ok()?;
    let value = unsafe { pattern.CachedValue() }.ok()?;
    Some(value.to_string())
}

fn is_access_denied(err: &windows::core::Error) -> bool {
    err.code().0 == E_ACCESSDENIED_CODE
}

fn map_com_error(err: windows::core::Error) -> DesktopError {
    if is_access_denied(&err) {
        DesktopError::PermDenied(format!(
            "Hệ điều hành từ chối quyền truy cập UI Automation (0x{:08X}).",
            err.code().0 as u32
        ))
    } else {
        DesktopError::Internal(format!(
            "Lỗi Windows UI Automation (0x{:08X}): {err}",
            err.code().0 as u32
        ))
    }
}

type ElementHandles = HashMap<String, IUIAutomationElement>;

/// The COM worker owns the live handles for the most recent snapshots.
struct SnapshotStore {
    entries: VecDeque<(Snapshot, isize, ElementHandles)>,
}

impl SnapshotStore {
    fn new() -> Self {
        Self {
            entries: VecDeque::with_capacity(MAX_STORED_SNAPSHOTS),
        }
    }

    fn insert(&mut self, snapshot: Snapshot, hwnd: isize, handles: ElementHandles) {
        if self.entries.len() == MAX_STORED_SNAPSHOTS {
            self.entries.pop_front();
        }
        self.entries.push_back((snapshot, hwnd, handles));
    }

    fn find(&self, snapshot_id: &str) -> Option<&(Snapshot, isize, ElementHandles)> {
        self.entries.iter().rev().find(|(snap, _, _)| snap.id == snapshot_id)
    }

    fn target(
        &self,
        snapshot_id: &str,
        reference: &str,
    ) -> DesktopResult<(&Element, isize, &IUIAutomationElement)> {
        let (snapshot, hwnd, handles) = self.find(snapshot_id).ok_or(DesktopError::StaleRef)?;
        let element = snapshot.elements.iter()
            .find(|element| element.ref_id == reference)
            .ok_or(DesktopError::StaleRef)?;
        let handle = handles.get(reference).ok_or(DesktopError::StaleRef)?;
        Ok((element, *hwnd, handle))
    }
}

fn generate_snapshot_id() -> String {
    let full = uuid::Uuid::new_v4().simple().to_string();
    full[..8].to_string()
}

/// Formats 1-based sequential element references (`"e1"`, `"e2"`, ...).
fn format_ref_id(index: usize) -> String {
    format!("e{index}")
}

/// Extracts a lower-case process app name (without `.exe`) from a full path.
fn exe_path_to_app_name(path: &str) -> String {
    let file_name = path
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or(path)
        .trim()
        .to_ascii_lowercase();
    file_name
        .strip_suffix(".exe")
        .unwrap_or(&file_name)
        .to_string()
}

/// Normalises a user-supplied app name query (`"Notepad.exe"` -> `"notepad"`).
fn normalize_app_query(query: &str) -> String {
    let lower = query.trim().to_ascii_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_string()
}

/// Selects a single target window from the enumerated window list.
fn select_target_window(windows: &[WindowInfo], target: &Target) -> DesktopResult<WindowInfo> {
    match target {
        Target::Foreground => windows
            .iter()
            .find(|w| w.foreground)
            .cloned()
            .ok_or_else(|| {
                DesktopError::NotFound("Không tìm thấy cửa sổ đang hiển thị ở tiền cảnh.".into())
            }),
        Target::App(app_query) => {
            let needle = normalize_app_query(app_query);
            if needle.is_empty() {
                return Err(DesktopError::InvalidInput(
                    "Tên ứng dụng không được để trống.".into(),
                ));
            }
            let matches: Vec<&WindowInfo> =
                windows.iter().filter(|w| w.app == needle).collect();
            if matches.is_empty() {
                return Err(DesktopError::NotFound(format!(
                    "Không tìm thấy cửa sổ nào thuộc ứng dụng '{app_query}'."
                )));
            }
            if let Some(fg) = matches.iter().find(|w| w.foreground) {
                return Ok((*fg).clone());
            }
            Ok(matches[0].clone())
        }
        Target::Window(title_query) => {
            let needle = title_query.trim().to_lowercase();
            if needle.is_empty() {
                return Err(DesktopError::InvalidInput(
                    "Tiêu đề cửa sổ cần tìm không được để trống.".into(),
                ));
            }
            let matches: Vec<&WindowInfo> = windows
                .iter()
                .filter(|w| w.title.to_lowercase().contains(&needle))
                .collect();
            match matches.len() {
                0 => Err(DesktopError::NotFound(format!(
                    "Không tìm thấy cửa sổ nào khớp tiêu đề '{title_query}'."
                ))),
                1 => Ok(matches[0].clone()),
                _ => {
                    let titles: Vec<&str> = matches.iter().map(|w| w.title.as_str()).collect();
                    Err(DesktopError::AmbiguousTarget(format!(
                        "Có {} cửa sổ khớp '{}': {}",
                        matches.len(),
                        title_query,
                        titles.join(" | ")
                    )))
                }
            }
        }
    }
}

/// Checks whether a live UIA candidate still matches the stored snapshot element.
fn live_element_matches(
    stored: &Element,
    live_role: &str,
    live_name: &str,
    live_rect: (i32, i32, i32, i32),
    point: (i32, i32),
) -> bool {
    let (lx, ly, lw, lh) = live_rect;
    if lw <= 0 || lh <= 0 {
        return false;
    }
    if stored.role != live_role || stored.name != live_name {
        return false;
    }
    let (px, py) = point;
    let min_x = lx.saturating_sub(RECT_MATCH_TOLERANCE_PX);
    let min_y = ly.saturating_sub(RECT_MATCH_TOLERANCE_PX);
    let max_x = lx.saturating_add(lw).saturating_add(RECT_MATCH_TOLERANCE_PX);
    let max_y = ly.saturating_add(lh).saturating_add(RECT_MATCH_TOLERANCE_PX);
    px >= min_x && px <= max_x && py >= min_y && py <= max_y
}

/// Maps a Win32 UI Automation control type ID to `(role_name, is_interactive)`.
// Tên các hằng số UIA do crate `windows` định nghĩa.
#[allow(non_upper_case_globals)]
fn map_control_type(control_type: UIA_CONTROLTYPE_ID) -> (&'static str, bool) {
    match control_type {
        UIA_ButtonControlTypeId => ("button", true),
        UIA_EditControlTypeId => ("edit", true),
        UIA_CheckBoxControlTypeId => ("checkbox", true),
        UIA_RadioButtonControlTypeId => ("radio", true),
        UIA_ComboBoxControlTypeId => ("combobox", true),
        UIA_ListItemControlTypeId => ("list_item", true),
        UIA_MenuItemControlTypeId => ("menu_item", true),
        UIA_TabItemControlTypeId => ("tab_item", true),
        UIA_HyperlinkControlTypeId => ("hyperlink", true),
        UIA_SliderControlTypeId => ("slider", true),
        UIA_SpinnerControlTypeId => ("spinner", true),
        UIA_SplitButtonControlTypeId => ("split_button", true),
        UIA_TreeItemControlTypeId => ("tree_item", true),
        UIA_DataItemControlTypeId => ("data_item", true),
        UIA_CalendarControlTypeId => ("calendar", true),
        UIA_ThumbControlTypeId => ("thumb", true),
        UIA_TextControlTypeId => ("text", false),
        UIA_ImageControlTypeId => ("image", false),
        UIA_DocumentControlTypeId => ("document", false),
        UIA_WindowControlTypeId => ("window", false),
        UIA_PaneControlTypeId => ("pane", false),
        UIA_GroupControlTypeId => ("group", false),
        UIA_ListControlTypeId => ("list", false),
        UIA_MenuControlTypeId => ("menu", false),
        UIA_MenuBarControlTypeId => ("menu_bar", false),
        UIA_ProgressBarControlTypeId => ("progress_bar", false),
        UIA_ScrollBarControlTypeId => ("scroll_bar", false),
        UIA_StatusBarControlTypeId => ("status_bar", false),
        UIA_TabControlTypeId => ("tab", false),
        UIA_ToolBarControlTypeId => ("toolbar", false),
        UIA_ToolTipControlTypeId => ("tooltip", false),
        UIA_TreeControlTypeId => ("tree", false),
        UIA_CustomControlTypeId => ("custom", false),
        UIA_DataGridControlTypeId => ("data_grid", false),
        UIA_TableControlTypeId => ("table", false),
        UIA_HeaderControlTypeId => ("header", false),
        UIA_HeaderItemControlTypeId => ("header_item", false),
        UIA_TitleBarControlTypeId => ("title_bar", false),
        UIA_SeparatorControlTypeId => ("separator", false),
        UIA_SemanticZoomControlTypeId => ("semantic_zoom", false),
        UIA_AppBarControlTypeId => ("app_bar", false),
        _ => ("unknown", false),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_element(ref_id: &str, role: &str, name: &str) -> Element {
        Element {
            ref_id: ref_id.to_string(),
            role: role.to_string(),
            name: name.to_string(),
            value: None,
            x: 100,
            y: 200,
            width: 80,
            height: 40,
            enabled: true,
            interactive: true,
            app: "notepad".to_string(),
            pid: 4242,
            offscreen: false,
        }
    }

    fn sample_window(hwnd: isize, title: &str, app: &str, foreground: bool) -> WindowInfo {
        WindowInfo {
            hwnd,
            title: title.to_string(),
            app: app.to_string(),
            pid: hwnd as u32,
            foreground,
        }
    }

    #[test]
    fn compact_line_escapes_truncates_and_marks_state() {
        let long = "ệ".repeat(80);
        let name = format!("Lưu \"tệp\"\r\n{long}");
        let value = format!("{long}!");
        assert_eq!(
            compact_element_line(Some("e12"), "text", &name, Some(&value), false, false),
            format!(
                r#"e12 text "Lưu \"tệp\"\r\n{}…" value="{long}…" disabled static"#,
                "ệ".repeat(69)
            )
        );
        assert_eq!(
            compact_element_line(None, "edit", "Text editor", Some("hello"), true, true),
            r#"edit "Text editor" value="hello""#
        );
        assert_eq!(
            compact_element_line(Some("e3"), "button", "Lưu", Some(""), true, true),
            r#"e3 button "Lưu""#
        );
    }

    #[test]
    fn role_mapping_identifies_interactive_and_static_controls() {
        assert_eq!(map_control_type(UIA_ButtonControlTypeId), ("button", true));
        assert_eq!(map_control_type(UIA_EditControlTypeId), ("edit", true));
        assert_eq!(
            map_control_type(UIA_CheckBoxControlTypeId),
            ("checkbox", true)
        );
        assert_eq!(
            map_control_type(UIA_RadioButtonControlTypeId),
            ("radio", true)
        );
        assert_eq!(
            map_control_type(UIA_ComboBoxControlTypeId),
            ("combobox", true)
        );
        assert_eq!(
            map_control_type(UIA_ListItemControlTypeId),
            ("list_item", true)
        );
        assert_eq!(
            map_control_type(UIA_MenuItemControlTypeId),
            ("menu_item", true)
        );
        assert_eq!(
            map_control_type(UIA_TabItemControlTypeId),
            ("tab_item", true)
        );
        assert_eq!(
            map_control_type(UIA_HyperlinkControlTypeId),
            ("hyperlink", true)
        );
        assert_eq!(map_control_type(UIA_SliderControlTypeId), ("slider", true));

        assert_eq!(map_control_type(UIA_TextControlTypeId), ("text", false));
        assert_eq!(map_control_type(UIA_PaneControlTypeId), ("pane", false));
        assert_eq!(map_control_type(UIA_WindowControlTypeId), ("window", false));
        assert_eq!(map_control_type(UIA_CONTROLTYPE_ID(99999)), ("unknown", false));
    }

    #[test]
    fn ref_numbering_and_element_center() {
        assert_eq!(format_ref_id(1), "e1");
        assert_eq!(format_ref_id(2), "e2");
        assert_eq!(format_ref_id(400), "e400");

        let el = sample_element("e1", "button", "Save");
        assert_eq!(el.center(), (140, 220));
    }

    #[test]
    fn snapshot_store_retains_last_five_and_evicts_oldest() {
        let mut store = SnapshotStore::new();
        for i in 1..=7 {
            store.insert(
                Snapshot {
                    id: format!("snap{i}"),
                    app: "notepad".to_string(),
                    window_title: format!("Doc {i}"),
                    elements: vec![sample_element("e1", "button", &format!("Btn {i}"))],
                },
                0,
                HashMap::new(),
            );
        }

        assert_eq!(store.entries.len(), 5);
        assert!(store.find("snap1").is_none());
        assert!(store.find("snap2").is_none());
        assert!(matches!(store.target("snap7", "e1"), Err(DesktopError::StaleRef)));

        for i in 3..=7 {
            let found = store
                .find(&format!("snap{i}"))
                .map(|(snap, _, _)| &snap.elements[0])
                .expect("recent snapshot must exist");
            assert_eq!(found.name, format!("Btn {i}"));
        }
    }

    #[test]
    fn target_matching_handles_foreground_app_window_and_ambiguity() {
        let windows = vec![
            sample_window(1, "Untitled - Notepad", "notepad", false),
            sample_window(2, "Notes - Notepad", "notepad", true),
            sample_window(3, "AI Hub - Google Chrome", "chrome", false),
        ];

        let fg = select_target_window(&windows, &Target::Foreground).unwrap();
        assert_eq!(fg.hwnd, 2);

        // App match prefers foreground window of that app.
        let app = select_target_window(&windows, &Target::App("Notepad.EXE".into())).unwrap();
        assert_eq!(app.hwnd, 2);

        // Unique case-insensitive window title match.
        let unique = select_target_window(&windows, &Target::Window("google chrome".into())).unwrap();
        assert_eq!(unique.hwnd, 3);

        // Multiple matching window titles yield AmbiguousTarget listing both titles.
        let err = select_target_window(&windows, &Target::Window("notepad".into())).unwrap_err();
        assert_eq!(err.code(), "AMBIGUOUS_TARGET");
        let msg = err.to_string();
        assert!(msg.contains("Untitled - Notepad"));
        assert!(msg.contains("Notes - Notepad"));

        // Missing window yields NotFound.
        let missing = select_target_window(&windows, &Target::Window("Firefox".into())).unwrap_err();
        assert_eq!(missing.code(), "NOT_FOUND");
    }

    #[test]
    fn exe_path_normalisation_and_live_element_matching() {
        assert_eq!(
            exe_path_to_app_name(r"C:\Program Files\Google\Chrome\Application\Chrome.EXE"),
            "chrome"
        );
        assert_eq!(exe_path_to_app_name("notepad.exe"), "notepad");
        assert_eq!(normalize_app_query("  Code.EXE "), "code");

        let el = sample_element("e1", "button", "Save");
        let center = el.center();
        assert!(live_element_matches(
            &el,
            "button",
            "Save",
            (102, 198, 80, 40),
            center
        ));
        assert!(!live_element_matches(
            &el,
            "button",
            "Cancel",
            (100, 200, 80, 40),
            center
        ));
        assert!(!live_element_matches(
            &el,
            "text",
            "Save",
            (100, 200, 80, 40),
            center
        ));
        assert!(!live_element_matches(
            &el,
            "button",
            "Save",
            (500, 500, 80, 40),
            center
        ));
        assert!(!live_element_matches(
            &el,
            "button",
            "Save",
            (100, 200, 0, 40),
            center
        ));
    }
}

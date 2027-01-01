use std::ffi::c_void;

use windows::core::{BOOL, PWSTR};
use windows::Win32::Foundation::{CloseHandle, HANDLE, HWND, LPARAM, RECT};
use windows::Win32::Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_CLOAKED};
use windows::Win32::System::Threading::{
    OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows::Win32::UI::WindowsAndMessaging::{
    EnumWindows, GetForegroundWindow, GetWindowLongW, GetWindowRect, GetWindowTextLengthW,
    GetWindowTextW, GetWindowThreadProcessId, IsWindowVisible, GWL_EXSTYLE, WS_EX_APPWINDOW,
    WS_EX_TOOLWINDOW,
};

use super::actions::map_com_error;
use super::{Target, WindowInfo};
use crate::features::desktop::{DesktopError, DesktopResult};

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

pub(super) fn is_foreground(hwnd: isize) -> bool {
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

pub(super) fn window_title(hwnd: HWND) -> String {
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

pub(super) fn process_app_name(pid: u32) -> DesktopResult<String> {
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

/// Extracts a lower-case process app name (without `.exe`) from a full path.
pub(super) fn exe_path_to_app_name(path: &str) -> String {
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
pub(super) fn normalize_app_query(query: &str) -> String {
    let lower = query.trim().to_ascii_lowercase();
    lower.strip_suffix(".exe").unwrap_or(&lower).to_string()
}

/// Selects a single target window from the enumerated window list.
pub(super) fn select_target_window(
    windows: &[WindowInfo],
    target: &Target,
) -> DesktopResult<WindowInfo> {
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

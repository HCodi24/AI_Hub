//! SolidCraft on the left 60%, the chat on the right 40%, through Windows Snap so the two share a divider.
//! Windows has no API for Snap: the keys are typed (Win+Z, layout, zone), only while the right window is in front,
//! and a window Snap did not move is placed directly.

/// `(left, top, right, bottom)` to give `SetWindowPos` so that the *visible* frame lands on `target`: Windows draws an
/// invisible resize border around `window` outside its `frame`.
fn outset(target: (i32, i32, i32, i32), window: (i32, i32, i32, i32), frame: (i32, i32, i32, i32)) -> (i32, i32, i32, i32) {
    (target.0 - (frame.0 - window.0), target.1 - (frame.1 - window.1), target.2 + (window.2 - frame.2), target.3 + (window.3 - frame.3))
}

/// The number of the "wide left, narrow right" (60/40) layout in the Win+Z picker.
// shortcut: Windows numbers the layouts per screen and version; make this a setting if another machine picks a different one.
const LAYOUT: u8 = b'4';

/// `(left, top, right, bottom)` of SolidCraft and of the chat inside a work area.
fn split((left, top, right, bottom): (i32, i32, i32, i32)) -> [(i32, i32, i32, i32); 2] {
    let edge = left + (right - left) * 3 / 5;
    [(left, top, edge, bottom), (edge, top, right, bottom)]
}

/// The window the user is in right now: the one the button was clicked in.
#[cfg(windows)]
pub(super) fn front_window() -> usize {
    // SAFETY: no arguments; a null result is handled by `beside`.
    unsafe { windows_sys::Win32::UI::WindowsAndMessaging::GetForegroundWindow() as usize }
}

/// Waits for SolidCraft's window, then places `chat` and it side by side. `owner` is asked again each round:
/// SolidCraft may restart itself, so the process first started need not be the one with the window.
#[cfg(windows)]
pub(super) fn beside(chat: usize, owner: impl Fn() -> Option<u32>) {
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM, RECT},
        Graphics::Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTOPRIMARY},
        UI::Input::KeyboardAndMouse::VK_ESCAPE,
        UI::HiDpi::{SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2},
        UI::WindowsAndMessaging::{
            EnumWindows, GetWindow, GetWindowRect, GetWindowThreadProcessId, IsIconic, IsWindowVisible, GW_OWNER,
        },
    };

    unsafe extern "system" fn find(window: HWND, data: LPARAM) -> i32 {
        // SAFETY: `data` is the `(pid, found)` pair below, alive for the whole enumeration.
        unsafe {
            let wanted = &mut *(data as *mut (u32, usize));
            let mut owner = 0;
            GetWindowThreadProcessId(window, &mut owner);
            // SolidCraft also has tiny helper windows: only a window of real size is the one to place.
            let mut size = RECT::default();
            GetWindowRect(window, &mut size);
            if owner == wanted.0 && (IsIconic(window) != 0 || size.right - size.left > 200) && IsWindowVisible(window) != 0 && GetWindow(window, GW_OWNER).is_null() {
                wanted.1 = window as usize;
                return 0;
            }
            1
        }
    }

    let mut wanted = (0u32, 0usize);
    for _ in 0..80 {
        if let Some(pid) = owner() {
            wanted.0 = pid;
            // SAFETY: the callback only uses the pointer during this call.
            unsafe { EnumWindows(Some(find), std::ptr::addr_of_mut!(wanted) as LPARAM) };
        }
        if wanted.1 != 0 {
            break;
        }
        std::thread::sleep(std::time::Duration::from_millis(250));
    }
    if wanted.1 == 0 {
        return;
    }
    // SAFETY: window handles are only passed back to the system, which rejects stale ones; out-pointers are locals.
    unsafe {
        // Frame bounds are physical pixels: this thread must see the monitor and the windows in the same unit.
        SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let mut monitor = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
        if GetMonitorInfoW(MonitorFromWindow(chat as HWND, MONITOR_DEFAULTTOPRIMARY), &mut monitor) == 0 {
            return;
        }
        let area = monitor.rcWork;
        let [model_at, chat_at] = split((area.left, area.top, area.right, area.bottom));
        let model = wanted.1 as HWND;
        // Snap acts on a window that has finished drawing its first frame.
        std::thread::sleep(std::time::Duration::from_millis(1500));
        if !(snap(model, b'1') && covers(model, model_at)) {
            place(model, model_at);
        }
        if chat == 0 || chat == wanted.1 {
            return;
        }
        // Snap Assist is now offering windows for the empty zone: close it before typing for the chat.
        tap(&[VK_ESCAPE]);
        let chat = chat as HWND;
        if !(snap(chat, b'2') && covers(chat, chat_at)) {
            place(chat, chat_at);
        }
    }
}

/// Win+Z: the Snap Layouts picker for the window in front.
pub(super) fn show_layouts() {
    #[cfg(windows)]
    // SAFETY: `tap` only sends key events.
    unsafe {
        use windows_sys::Win32::UI::Input::KeyboardAndMouse::VK_LWIN;
        tap(&[VK_LWIN, u16::from(b'Z')]);
    }
}

/// Presses the keys in order and releases them in reverse.
#[cfg(windows)]
unsafe fn tap(keys: &[u16]) {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, KEYBDINPUT, KEYEVENTF_KEYUP};
    let key = |code, flags| INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 { ki: KEYBDINPUT { wVk: code, wScan: 0, dwFlags: flags, time: 0, dwExtraInfo: 0 } },
    };
    let inputs: Vec<INPUT> = keys.iter().map(|&code| key(code, 0))
        .chain(keys.iter().rev().map(|&code| key(code, KEYEVENTF_KEYUP))).collect();
    // SAFETY: the array and its element size are passed as they are.
    unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), std::mem::size_of::<INPUT>() as i32) };
    std::thread::sleep(std::time::Duration::from_millis(100));
}

/// Types `window` into `zone` of the layout; false, with nothing typed, when it cannot be brought to the front.
#[cfg(windows)]
unsafe fn snap(window: windows_sys::Win32::Foundation::HWND, zone: u8) -> bool {
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{VK_LWIN, VK_MENU};
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, SetForegroundWindow, ShowWindow, SW_RESTORE};
    let wait = |millis| std::thread::sleep(std::time::Duration::from_millis(millis));
    // SAFETY: as in `beside`.
    unsafe {
        ShowWindow(window, SW_RESTORE);
        // Windows lets a background process move the focus only right after input of its own.
        tap(&[VK_MENU]);
        SetForegroundWindow(window);
        wait(300);
        if GetForegroundWindow() != window {
            return false;
        }
        tap(&[VK_LWIN, u16::from(b'Z')]);
        wait(900);
        tap(&[u16::from(LAYOUT)]);
        wait(400);
        tap(&[u16::from(zone)]);
        wait(700);
    }
    true
}

/// Whether what is visible of `window` sits on `target`, a few pixels of divider aside.
#[cfg(windows)]
unsafe fn covers(window: windows_sys::Win32::Foundation::HWND, target: (i32, i32, i32, i32)) -> bool {
    // SAFETY: as in `beside`.
    unsafe { measure(window) }.is_some_and(|(_, frame)| near(frame, target))
}

fn near(frame: (i32, i32, i32, i32), target: (i32, i32, i32, i32)) -> bool {
    // A browser has a minimum width, so Snap may give it more than its share: only the outer edges are certain.
    let off = |a: i32, b: i32| (a - b).abs() > 40;
    let outer_x = if target.0 < frame.2 && !off(frame.0, target.0) { true } else { !off(frame.2, target.2) };
    outer_x && !off(frame.1, target.1) && !off(frame.3, target.3)
}

/// The window's rectangle and, inside it, what is visible of it.
#[cfg(windows)]
unsafe fn measure(window: windows_sys::Win32::Foundation::HWND) -> Option<((i32, i32, i32, i32), (i32, i32, i32, i32))> {
    use windows_sys::Win32::{
        Foundation::RECT,
        Graphics::Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS},
        UI::WindowsAndMessaging::GetWindowRect,
    };
    let (mut outer, mut frame) = (RECT::default(), RECT::default());
    let size = std::mem::size_of::<RECT>() as u32;
    // SAFETY: both out-pointers are locals of the size passed.
    let found = unsafe {
        GetWindowRect(window, &mut outer) != 0
            && DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS as u32, std::ptr::addr_of_mut!(frame).cast(), size) == 0
    };
    found.then(|| ((outer.left, outer.top, outer.right, outer.bottom), (frame.left, frame.top, frame.right, frame.bottom)))
}

/// Moves `window` so that what is visible of it fills `target`.
#[cfg(windows)]
unsafe fn place(window: windows_sys::Win32::Foundation::HWND, target: (i32, i32, i32, i32)) {
    use windows_sys::Win32::UI::WindowsAndMessaging::{SetWindowPos, ShowWindow, SWP_NOACTIVATE, SWP_NOZORDER, SW_RESTORE};
    let pause = || std::thread::sleep(std::time::Duration::from_millis(200));
    // SAFETY: as in `beside`.
    unsafe {
        let set = |to: (i32, i32, i32, i32)| {
            SetWindowPos(window, std::ptr::null_mut(), to.0, to.1, to.2 - to.0, to.3 - to.1, SWP_NOZORDER | SWP_NOACTIVATE)
        };
        ShowWindow(window, SW_RESTORE);
        pause();
        set(target);
        pause();
        if let Some((outer, frame)) = measure(window) {
            set(outset(target, outer, frame));
        }
    }
}

#[cfg(not(windows))]
pub(super) fn front_window() -> usize {
    0
}

#[cfg(not(windows))]
pub(super) fn beside(_chat: usize, _owner: impl Fn() -> Option<u32>) {}

#[cfg(test)]
mod tests {
    #[test]
    fn the_invisible_border_is_added_outside_the_target() {
        assert_eq!(super::outset((0, 0, 640, 1040), (100, 100, 516, 408), (108, 100, 508, 400)), (-8, 0, 648, 1048));
    }

    #[test]
    fn sixty_percent_for_the_model_and_the_rest_for_the_chat() {
        assert_eq!(super::split((0, 0, 1920, 1040)), [(0, 0, 1152, 1040), (1152, 0, 1920, 1040)]);
        assert!(super::near((0, 0, 1154, 1040), (0, 0, 1152, 1040)));
        // A browser wider than its third still counts; a window left where it was does not.
        assert!(super::near((1080, 0, 1920, 1040), (1152, 0, 1920, 1040)));
        assert!(!super::near((300, 100, 900, 700), (1152, 0, 1920, 1040)));
    }

    /// Manual check: `cargo test tiles_real_windows -- --ignored --nocapture`. Types into the desktop; leaves SolidCraft open.
    /// `TILE_CHAT=<window title>` uses that open window (the desktop app is `MutiS`) instead of a throwaway console.
    #[cfg(windows)]
    #[test]
    #[ignore]
    fn tiles_real_windows() {
        use std::process::Command;
        use windows_sys::Win32::{
            Foundation::RECT,
            Graphics::{Dwm::{DwmGetWindowAttribute, DWMWA_EXTENDED_FRAME_BOUNDS}, Gdi::{GetMonitorInfoW, MonitorFromWindow, MONITORINFO, MONITOR_DEFAULTTOPRIMARY}},
            UI::WindowsAndMessaging::{FindWindowExW, FindWindowW, GetWindowThreadProcessId, IsWindowVisible},
        };
        let wide = |text: &str| text.encode_utf16().chain([0]).collect::<Vec<_>>();
        use std::os::windows::process::CommandExt;
        const CREATE_NEW_CONSOLE: u32 = 0x10;
        let mut chat = Command::new("conhost").args(["cmd", "/k", "title mutis-tile-probe"])
            .creation_flags(CREATE_NEW_CONSOLE).spawn().unwrap();
        std::thread::sleep(std::time::Duration::from_secs(5));
        let title = std::env::var("TILE_CHAT").unwrap_or_else(|_| "mutis-tile-probe".into());
        // SAFETY: both strings are NUL-terminated or null.
        let stand_in = unsafe { FindWindowW(std::ptr::null(), wide(&title).as_ptr()) } as usize;
        if !crate::config::solidcraft_window_open() {
            super::super::launch(
                std::path::Path::new(r"C:\Program Files\SolidCraft\solidcraft.exe"),
                &["--control", &crate::config::SOLIDCRAFT_PORT.to_string()],
            ).unwrap();
        }
        super::beside(stand_in, || crate::config::solidcraft_window_open().then(super::super::running_pid).flatten());
        std::thread::sleep(std::time::Duration::from_secs(3));
        // SAFETY: the handles come from the system; `rect` is writable.
        unsafe {
            windows_sys::Win32::UI::HiDpi::SetThreadDpiAwarenessContext(windows_sys::Win32::UI::HiDpi::DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
            let pid = super::super::running_pid().unwrap_or(0);
            let mut window = std::ptr::null_mut();
            loop {
                window = FindWindowExW(std::ptr::null_mut(), window, std::ptr::null(), std::ptr::null());
                if window.is_null() {
                    break;
                }
                let mut owner = 0;
                GetWindowThreadProcessId(window, &mut owner);
                let ours = window as usize == stand_in || (owner == pid && IsWindowVisible(window) != 0);
                let mut rect = RECT::default();
                let size = std::mem::size_of::<RECT>() as u32;
                if ours && DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS as u32, std::ptr::addr_of_mut!(rect).cast(), size) == 0 && (window as usize == stand_in || rect.right - rect.left > 200) {
                    println!("frame {} {} {} {} {}", if window as usize == stand_in { "chat" } else { "model" }, rect.left, rect.top, rect.right, rect.bottom);
                }
            }
            let mut monitor = MONITORINFO { cbSize: std::mem::size_of::<MONITORINFO>() as u32, ..Default::default() };
            GetMonitorInfoW(MonitorFromWindow(stand_in as _, MONITOR_DEFAULTTOPRIMARY), &mut monitor);
            println!("frame work {} {} {} {}", monitor.rcWork.left, monitor.rcWork.top, monitor.rcWork.right, monitor.rcWork.bottom);
        }
        let _ = chat.kill();
    }
}

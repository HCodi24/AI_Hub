use std::ptr::null_mut;
use std::sync::OnceLock;

use windows_sys::Win32::Foundation::{HWND, POINT, RECT, SIZE as BitmapSize};
use windows_sys::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject,
    GetDC, GetPixel, ReleaseDC, SelectObject, AC_SRC_ALPHA, AC_SRC_OVER, BITMAPINFO,
    BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, CAPTUREBLT, DIB_RGB_COLORS, SRCCOPY,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetWindow, GetWindowRect,
    IsWindowVisible, PeekMessageW, RegisterClassW, SetWindowPos, UpdateLayeredWindow, GW_HWNDPREV,
    HWND_TOPMOST, MSG, PM_REMOVE, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, ULW_ALPHA, WNDCLASSW,
    WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

use super::super::{DesktopError, DesktopResult};
use super::render::{gradient_at, pixel_center, render_cursor, COLOR_SAMPLE, HOTSPOT, SIZE};

static REGISTERED: OnceLock<bool> = OnceLock::new();

/// The overlay window. It lives on the overlay thread only, so it can stay on screen between actions.
pub(super) struct Cursor {
    hwnd: HWND,
}

impl Cursor {
    pub(super) fn create(tip: POINT) -> DesktopResult<Self> {
        let origin = cursor_origin(tip);
        let module = unsafe { GetModuleHandleW(std::ptr::null()) };
        let class: Vec<u16> = "AIHubCursor".encode_utf16().chain([0]).collect();
        if !*REGISTERED.get_or_init(|| unsafe {
            RegisterClassW(&WNDCLASSW {
                lpfnWndProc: Some(DefWindowProcW),
                hInstance: module,
                lpszClassName: class.as_ptr(),
                ..Default::default()
            }) != 0
        }) {
            return Err(window_error());
        }
        let hwnd = unsafe {
            CreateWindowExW(
                WS_EX_LAYERED
                    | WS_EX_TRANSPARENT
                    | WS_EX_NOACTIVATE
                    | WS_EX_TOOLWINDOW
                    | WS_EX_TOPMOST,
                class.as_ptr(),
                std::ptr::null(),
                WS_POPUP,
                origin.x,
                origin.y,
                SIZE,
                SIZE,
                null_mut(),
                null_mut(),
                module,
                std::ptr::null(),
            )
        };
        if hwnd.is_null() {
            return Err(window_error());
        }
        let cursor = Self { hwnd };
        upload_cursor(hwnd, tip)?;
        Ok(cursor)
    }

    pub(super) fn hwnd(&self) -> HWND {
        self.hwnd
    }

    pub(super) fn show_at(&self, tip: POINT) -> DesktopResult<()> {
        let origin = cursor_origin(tip);
        unsafe {
            if SetWindowPos(
                self.hwnd,
                HWND_TOPMOST,
                origin.x,
                origin.y,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            ) == 0
            {
                return Err(window_error());
            }
        }
        Ok(())
    }

    pub(super) fn dispatch_messages(&self) {
        let mut message = MSG::default();
        unsafe {
            while PeekMessageW(&mut message, self.hwnd, 0, 0, PM_REMOVE) != 0 {
                DispatchMessageW(&message);
            }
        }
    }
}

impl Drop for Cursor {
    fn drop(&mut self) {
        unsafe { DestroyWindow(self.hwnd) };
    }
}

pub(super) fn window_center(area: RECT, target: POINT) -> DesktopResult<POINT> {
    if !(area.left..area.right).contains(&target.x) || !(area.top..area.bottom).contains(&target.y) {
        return Err(DesktopError::StaleRef);
    }
    Ok(midpoint(area))
}

pub(super) fn midpoint(area: RECT) -> POINT {
    POINT {
        x: area.left + (area.right - area.left) / 2,
        y: area.top + (area.bottom - area.top) / 2,
    }
}

fn cursor_origin(tip: POINT) -> POINT {
    POINT {
        x: tip.x - HOTSPOT.x,
        y: tip.y - HOTSPOT.y,
    }
}

fn upload_cursor(hwnd: HWND, tip: POINT) -> DesktopResult<()> {
    let position = cursor_origin(tip);
    let info = BITMAPINFO {
        bmiHeader: BITMAPINFOHEADER {
            biSize: size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: SIZE,
            biHeight: -SIZE,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB,
            ..Default::default()
        },
        ..Default::default()
    };
    let mut bits = null_mut();
    let size = BitmapSize { cx: SIZE, cy: SIZE };
    let origin = POINT { x: 0, y: 0 };
    let blend = BLENDFUNCTION {
        BlendOp: AC_SRC_OVER as u8,
        BlendFlags: 0,
        SourceConstantAlpha: 255,
        AlphaFormat: AC_SRC_ALPHA as u8,
    };
    unsafe {
        let dc = CreateCompatibleDC(null_mut());
        if dc.is_null() {
            return Err(window_error());
        }
        let bitmap = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, null_mut(), 0);
        if bitmap.is_null() || bits.is_null() {
            let err = window_error();
            if !bitmap.is_null() {
                DeleteObject(bitmap);
            }
            DeleteDC(dc);
            return Err(err);
        }
        let pixels = std::slice::from_raw_parts_mut(bits.cast::<u32>(), (SIZE * SIZE) as usize);
        render_cursor(pixels);
        let previous = SelectObject(dc, bitmap);
        let result = if !previous.is_null()
            && UpdateLayeredWindow(
                hwnd,
                null_mut(),
                &position,
                &size,
                dc,
                &origin,
                0,
                &blend,
                ULW_ALPHA,
            ) != 0
        {
            Ok(())
        } else {
            Err(window_error())
        };
        if !previous.is_null() {
            SelectObject(dc, previous);
        }
        DeleteDC(dc);
        DeleteObject(bitmap);
        result
    }
}

pub(super) fn verify_cursor_on_screen(hwnd: HWND, tip: POINT) -> DesktopResult<()> {
    let position = cursor_origin(tip);
    unsafe { windows::Win32::Graphics::Dwm::DwmFlush() }.map_err(|err| {
        DesktopError::Internal(format!("Không thể đồng bộ lớp phủ con trỏ AI: {err}"))
    })?;
    let mut actual = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut actual) } == 0 {
        return Err(window_error());
    }
    if unsafe { IsWindowVisible(hwnd) } == 0
        || (
            actual.left,
            actual.top,
            actual.right - actual.left,
            actual.bottom - actual.top,
        ) != (position.x, position.y, SIZE, SIZE)
    {
        return Err(DesktopError::Internal(format!(
            "Lớp phủ con trỏ sai vị trí hoặc đang ẩn: vùng ({}, {})–({}, {}), cần ({}, {}) kích thước {SIZE}×{SIZE}.",
            actual.left, actual.top, actual.right, actual.bottom, position.x, position.y
        )));
    }
    let color = unsafe {
        let screen = GetDC(null_mut());
        if screen.is_null() {
            return Err(window_error());
        }
        let sample = CreateCompatibleDC(screen);
        let bitmap = if sample.is_null() {
            null_mut()
        } else {
            CreateCompatibleBitmap(screen, 1, 1)
        };
        let mut color = u32::MAX;
        if !bitmap.is_null() {
            let previous = SelectObject(sample, bitmap);
            if !previous.is_null() {
                if BitBlt(
                    sample,
                    0,
                    0,
                    1,
                    1,
                    screen,
                    position.x + COLOR_SAMPLE.x,
                    position.y + COLOR_SAMPLE.y,
                    SRCCOPY | CAPTUREBLT,
                ) != 0
                {
                    color = GetPixel(sample, 0, 0);
                }
                SelectObject(sample, previous);
            }
            DeleteObject(bitmap);
        }
        if !sample.is_null() {
            DeleteDC(sample);
        }
        ReleaseDC(null_mut(), screen);
        color
    };
    let [r, g, b] = gradient_at(pixel_center(COLOR_SAMPLE.x, COLOR_SAMPLE.y));
    let expected = u32::from(r) | (u32::from(g) << 8) | (u32::from(b) << 16);
    if color != u32::MAX
        && [0, 8, 16]
            .into_iter()
            .all(|shift| ((color >> shift) & 0xff).abs_diff((expected >> shift) & 0xff) <= 12)
    {
        Ok(())
    } else {
        let at_top = unsafe { GetWindow(hwnd, GW_HWNDPREV) }.is_null();
        Err(DesktopError::Internal(format!(
            "Lớp phủ con trỏ đúng vị trí (đứng đầu thứ tự cửa sổ: {at_top}), nhưng điểm {},{} đọc được màu 0x{color:08x}, cần màu chuyển sắc của con trỏ 0x{expected:08x}; thao tác chưa được thực hiện.",
            position.x + COLOR_SAMPLE.x,
            position.y + COLOR_SAMPLE.y,
        )))
    }
}

pub(super) fn window_error() -> DesktopError {
    DesktopError::Internal(format!(
        "Không thể hiển thị con trỏ AI: {}",
        std::io::Error::last_os_error()
    ))
}

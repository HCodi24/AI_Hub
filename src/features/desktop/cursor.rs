//! A temporary, click-through cursor drawn independently of the Windows pointer.

use std::ptr::null_mut;
use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{HWND, POINT, RECT, SIZE as BitmapSize};
use windows_sys::Win32::Graphics::Gdi::{
    BitBlt, CreateCompatibleBitmap, CreateCompatibleDC, CreateDIBSection, DeleteDC, DeleteObject,
    GetDC, GetMonitorInfoW, GetPixel, MonitorFromPoint, ReleaseDC, SelectObject, AC_SRC_ALPHA,
    AC_SRC_OVER, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, BLENDFUNCTION, CAPTUREBLT, DIB_RGB_COLORS,
    MONITORINFO, MONITOR_DEFAULTTOPRIMARY, SRCCOPY,
};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::HiDpi::{
    SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetForegroundWindow,
    GetWindow, GetWindowRect, IsWindowVisible, PeekMessageW,
    RegisterClassW, SetWindowPos, UpdateLayeredWindow, HWND_TOPMOST, MSG,
    GW_HWNDPREV, PM_REMOVE, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW, ULW_ALPHA, WNDCLASSW,
    WS_EX_LAYERED, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

use super::{scope, DesktopError, DesktopResult};

const SCALE: i32 = 2;
const SIZE: i32 = 28 * SCALE;
const HOTSPOT: POINT = POINT { x: 9, y: 7 };
const PREVIEW: Duration = Duration::from_secs(2);
const ARRIVAL: Duration = Duration::from_millis(300);
const COLOR_SAMPLE: POINT = POINT { x: 23, y: 27 };
const STROKE_RADIUS: f64 = 1.0;
static REGISTERED: OnceLock<bool> = OnceLock::new();

/// How long the cursor stays where it stopped, waiting for the next action in the same window.
const LINGER: Duration = Duration::from_secs(20);
const VERIFY_GRACE: Duration = Duration::from_millis(500);

/// The overlay window. It lives on the overlay thread only, so it can stay on screen between actions.
struct Cursor {
    hwnd: HWND,
}

pub(super) struct CursorDpiContext(DPI_AWARENESS_CONTEXT);

impl CursorDpiContext {
    pub(super) fn enter() -> DesktopResult<Self> {
        let previous =
            unsafe { SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2) };
        if previous.is_null() {
            return Err(window_error());
        }
        Ok(Self(previous))
    }
}

impl Drop for CursorDpiContext {
    fn drop(&mut self) {
        unsafe { SetThreadDpiAwarenessContext(self.0) };
    }
}

/// One request to the overlay thread; the caller blocks on `reply`.
struct Job {
    window: Option<(isize, String)>,
    destination: Option<POINT>,
    hold: Duration,
    reply: mpsc::Sender<DesktopResult<()>>,
}

/// The cursor left visible after an action, so the next one in the same window glides on from here.
struct Rest {
    cursor: Cursor,
    window: isize,
    at: POINT,
    since: Instant,
}

static OVERLAY: OnceLock<Mutex<mpsc::Sender<Job>>> = OnceLock::new();

/// Shows the cursor and glides it to the control at (x, y). The first action in a window holds it at the window
/// center first; later ones start from where the previous action left it.
pub(crate) fn approach(target_hwnd: isize, x: i32, y: i32, app: &str) -> DesktopResult<()> {
    run(Some((target_hwnd, app)), Some(POINT { x, y }), PREVIEW)
}

/// Puts the cursor at the window center right away and leaves it there for the next action.
pub(crate) fn rest(target_hwnd: isize, app: &str) -> DesktopResult<()> {
    let mut area = RECT::default();
    if unsafe { GetWindowRect(target_hwnd as HWND, &mut area) } == 0 {
        return Err(DesktopError::StaleRef);
    }
    run(Some((target_hwnd, app)), Some(midpoint(area)), Duration::ZERO)
}

pub(crate) fn preview(target_hwnd: isize, app: &str, hold: Duration) -> DesktopResult<()> {
    run(Some((target_hwnd, app)), None, hold)
}

pub(crate) fn preview_screen(hold: Duration) -> DesktopResult<()> {
    run(None, None, hold)
}

fn run(window: Option<(isize, &str)>, destination: Option<POINT>, hold: Duration) -> DesktopResult<()> {
    let lost = || DesktopError::Internal("Luồng vẽ con trỏ AI đã dừng.".into());
    let (reply, answer) = mpsc::channel();
    let job = Job { window: window.map(|(hwnd, app)| (hwnd, app.to_owned())), destination, hold, reply };
    let overlay = OVERLAY.get_or_init(|| {
        let (sender, jobs) = mpsc::channel();
        std::thread::spawn(move || overlay_thread(jobs));
        Mutex::new(sender)
    });
    overlay.lock().map_err(|_| lost())?.send(job).map_err(|_| lost())?;
    answer.recv().map_err(|_| lost())?
}

fn overlay_thread(jobs: mpsc::Receiver<Job>) {
    let dpi = CursorDpiContext::enter();
    let mut rest: Option<Rest> = None;
    loop {
        match jobs.recv_timeout(Duration::from_millis(33)) {
            Ok(job) => {
                let result = match &dpi {
                    Ok(_) => show(&mut rest, &job),
                    Err(_) => Err(DesktopError::Internal("Không bật được chế độ DPI cho con trỏ AI.".into())),
                };
                if result.is_err() {
                    rest = None;
                }
                let _ = job.reply.send(result);
            }
            Err(mpsc::RecvTimeoutError::Timeout) => {}
            Err(mpsc::RecvTimeoutError::Disconnected) => return,
        }
        if let Some(resting) = &rest {
            resting.cursor.dispatch_messages();
            let gone = resting.since.elapsed() >= LINGER
                || super::stop_requested()
                || scope::current().is_none()
                || unsafe { GetForegroundWindow() } as isize != resting.window;
            if gone || resting.cursor.show_at(idle_position(resting.at, resting.since.elapsed())).is_err() {
                rest = None;
            }
        }
    }
}

/// While the AI plans its next step the resting cursor bobs a few pixels, so it reads as waiting rather than frozen.
fn idle_position(at: POINT, rested: Duration) -> POINT {
    const SETTLE: Duration = Duration::from_millis(600);
    const PERIOD_SECS: f64 = 1.6;
    if rested < SETTLE {
        return at;
    }
    let phase = (rested - SETTLE).as_secs_f64() / PERIOD_SECS * std::f64::consts::TAU;
    POINT { x: at.x, y: at.y + (3.0 * phase.sin()).round() as i32 }
}

/// Runs one job on the overlay thread: hold (first time in a window), verify, glide, and leave the cursor resting.
fn show(rest: &mut Option<Rest>, job: &Job) -> DesktopResult<()> {
    let window = job.window.as_ref().map(|(hwnd, app)| (*hwnd, app.as_str()));
    let check_scope = || match window {
        Some((_, app)) => scope::check(app).map(|_| ()),
        None if matches!(scope::check_granted()?.scope, scope::Scope::Desktop) => Ok(()),
        None => Err(DesktopError::OutOfScope("Cần quyền toàn màn hình Windows.".into())),
    };
    check_scope()?;
    let mut area = RECT::default();
    if let Some((target, _)) = window {
        let target = target as HWND;
        if unsafe { GetForegroundWindow() != target || GetWindowRect(target, &mut area) == 0 } {
            return Err(DesktopError::StaleRef);
        }
    } else {
        let monitor = unsafe { MonitorFromPoint(POINT { x: 0, y: 0 }, MONITOR_DEFAULTTOPRIMARY) };
        let mut info = MONITORINFO { cbSize: size_of::<MONITORINFO>() as u32, ..Default::default() };
        if monitor.is_null() || unsafe { GetMonitorInfoW(monitor, &mut info) } == 0 {
            return Err(window_error());
        }
        area = info.rcMonitor;
    }
    let preview_only = job.destination.is_none();
    let destination = job.destination.unwrap_or_else(|| midpoint(area));
    let center = window_center(area, destination)?;
    // Taking the resting cursor out hides it unless this job continues from it in the same window.
    let resumed = match (rest.take(), window) {
        (Some(resting), Some((target, _))) if !preview_only && resting.window == target => Some(resting),
        _ => None,
    };
    let verified = resumed.is_some();
    let (cursor, from, hold) = match resumed {
        Some(resting) => (resting.cursor, resting.at, Duration::ZERO),
        None => {
            let cursor = Cursor::create(center)?;
            cursor.show_at(center)?;
            (cursor, center, job.hold)
        }
    };
    let travel = travel_time(from, destination);
    let start = Instant::now();
    let mut verified = verified;
    let mut moving = start;
    loop {
        check_scope()?;
        if let Some((target, _)) = window {
            let target = target as HWND;
            let mut current = RECT::default();
            if unsafe { GetForegroundWindow() != target || GetWindowRect(target, &mut current) == 0 }
                || (current.left, current.top, current.right, current.bottom)
                    != (area.left, area.top, area.right, area.bottom)
            {
                return Err(DesktopError::StaleRef);
            }
        }
        let elapsed = start.elapsed();
        if elapsed >= hold {
            if !verified {
                match verify_cursor_on_screen(cursor.hwnd, from) {
                    Ok(()) => {}
                    // A cursor shown without a hold may not be composed yet: give the compositor a few frames.
                    Err(_) if elapsed < hold + VERIFY_GRACE => {
                        cursor.dispatch_messages();
                        std::thread::sleep(Duration::from_millis(16));
                        continue;
                    }
                    Err(error) => return Err(error),
                }
                if preview_only {
                    return Ok(());
                }
                verified = true;
                moving = Instant::now();
            }
            let progress = (moving.elapsed().as_secs_f64() / travel.as_secs_f64()).min(1.0);
            cursor.show_at(glide(from, destination, progress))?;
        }
        cursor.dispatch_messages();
        if verified && moving.elapsed() >= travel + ARRIVAL {
            break;
        }
        std::thread::sleep(Duration::from_millis(16));
    }
    if let Some((target, _)) = window {
        *rest = Some(Rest { cursor, window: target, at: destination, since: Instant::now() });
    }
    Ok(())
}

/// Longer moves take longer, from 0.25 s to 0.7 s.
fn travel_time(from: POINT, to: POINT) -> Duration {
    let distance = f64::from(to.x - from.x).hypot(f64::from(to.y - from.y));
    Duration::from_millis((250.0 + distance * 0.5).min(700.0) as u64)
}

/// Eased position along a slight arc (bent 10% of the distance to one side) from `from` to `to`.
fn glide(from: POINT, to: POINT, progress: f64) -> POINT {
    let t = progress * progress * (3.0 - 2.0 * progress);
    let (fx, fy, tx, ty) = (f64::from(from.x), f64::from(from.y), f64::from(to.x), f64::from(to.y));
    let (cx, cy) = (fx + (tx - fx) / 2.0 - (ty - fy) * 0.1, fy + (ty - fy) / 2.0 + (tx - fx) * 0.1);
    let u = 1.0 - t;
    let curve = |start: f64, control: f64, end: f64| (u * u * start + 2.0 * u * t * control + t * t * end).round() as i32;
    POINT { x: curve(fx, cx, tx), y: curve(fy, cy, ty) }
}

impl Cursor {
    fn create(tip: POINT) -> DesktopResult<Self> {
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
                WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW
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

    fn show_at(&self, tip: POINT) -> DesktopResult<()> {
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

    fn dispatch_messages(&self) {
        let mut message = MSG::default();
        unsafe {
            while PeekMessageW(&mut message, self.hwnd, 0, 0, PM_REMOVE) != 0 {
                DispatchMessageW(&message);
            }
        }
    }
}

fn window_center(area: RECT, target: POINT) -> DesktopResult<POINT> {
    if !(area.left..area.right).contains(&target.x) || !(area.top..area.bottom).contains(&target.y) {
        return Err(DesktopError::StaleRef);
    }
    Ok(midpoint(area))
}

fn midpoint(area: RECT) -> POINT {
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_stays_in_the_target_window() {
        let area = RECT { left: 1200, top: 40, right: 2000, bottom: 720 };
        let center = window_center(area, POINT { x: 1730, y: 60 }).unwrap();
        assert_eq!((center.x, center.y), (1600, 380));
        assert!(matches!(
            window_center(area, POINT { x: 1199, y: 60 }),
            Err(DesktopError::StaleRef)
        ));
    }

    #[test]
    fn glide_ends_on_target_and_bends_slightly() {
        let (from, to) = (POINT { x: 100, y: 100 }, POINT { x: 500, y: 100 });
        let (start, end, middle) = (glide(from, to, 0.0), glide(from, to, 1.0), glide(from, to, 0.5));
        assert_eq!((start.x, start.y, end.x, end.y), (100, 100, 500, 100));
        assert_eq!(middle.x, 300);
        assert!((115..=125).contains(&middle.y), "bend {}", middle.y);
        assert_eq!(travel_time(from, from), Duration::from_millis(250));
        assert_eq!(travel_time(from, to), Duration::from_millis(450));
        assert_eq!(travel_time(from, POINT { x: 3000, y: 100 }), Duration::from_millis(700));
    }

    #[test]
    fn idle_bob_settles_first_and_stays_within_three_pixels() {
        let at = POINT { x: 50, y: 50 };
        let still = idle_position(at, Duration::from_millis(500));
        assert_eq!((still.x, still.y), (50, 50));
        let peak = idle_position(at, Duration::from_millis(600 + 400));
        assert_eq!((peak.x, peak.y), (50, 53));
        for ms in (600..5000).step_by(37) {
            assert!((idle_position(at, Duration::from_millis(ms)).y - 50).abs() <= 3);
        }
    }

    #[test]
    fn screen_sample_is_clear_of_the_stroke() {
        let outline = arrow_outline();
        for (dx, dy) in [(0, 0), (1, 0), (-1, 0), (0, 1), (0, -1)] {
            let point = pixel_center(COLOR_SAMPLE.x + dx, COLOR_SAMPLE.y + dy);
            let (inside, distance_squared) = arrow_geometry(&outline, point);
            assert!(inside && distance_squared >= (STROKE_RADIUS + 3.0).powi(2));
        }
    }

    #[test]
    fn gradient_matches_the_svg_stops() {
        assert_eq!(gradient_color(0.0), [0x8c, 0xe0, 0xfa]);
        assert_eq!(gradient_color(0.55), [0x6e, 0x7b, 0xf2]);
        assert_eq!(gradient_color(1.0), [0x55, 0x62, 0xe6]);
    }

    #[test]
    fn rendered_arrow_has_an_opaque_fill_and_a_transparent_corner() {
        let mut pixels = vec![0; (SIZE * SIZE) as usize];
        render_cursor(&mut pixels);
        assert_eq!(
            pixels[(COLOR_SAMPLE.y * SIZE + COLOR_SAMPLE.x) as usize] >> 24,
            255
        );
        assert_eq!(pixels[((SIZE - 1) * SIZE) as usize] >> 24, 0);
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

type SvgPoint = (f64, f64);

fn arrow_outline() -> Vec<SvgPoint> {
    let tip = (
        f64::from(HOTSPOT.x) / f64::from(SCALE),
        f64::from(HOTSPOT.y) / f64::from(SCALE),
    );
    let mut outline = vec![tip, (21.5, 14.2)];
    let append_cubic = |outline: &mut Vec<SvgPoint>, c1: SvgPoint, c2: SvgPoint, end: SvgPoint| {
        let start = outline[outline.len() - 1];
        for step in 1..=16 {
            let t = f64::from(step) / 16.0;
            let u = 1.0 - t;
            let cubic = |a: f64, b: f64, c: f64, d: f64| {
                u * u * u * a + 3.0 * u * u * t * b + 3.0 * u * t * t * c + t * t * t * d
            };
            outline.push((
                cubic(start.0, c1.0, c2.0, end.0),
                cubic(start.1, c1.1, c2.1, end.1),
            ));
        }
    };
    append_cubic(&mut outline, (22.4, 14.8), (22.1, 16.2), (21.0, 16.4));
    outline.extend([(14.4, 17.6), (10.6, 23.2)]);
    append_cubic(&mut outline, (10.0, 24.1), (8.6, 23.8), (8.4, 22.7));
    outline.push(tip);
    outline
}

fn arrow_geometry(outline: &[SvgPoint], (x, y): SvgPoint) -> (bool, f64) {
    let mut inside = false;
    let mut distance_squared = f64::INFINITY;
    for (&(ax, ay), &(bx, by)) in outline.iter().zip(&outline[1..]) {
        let (dx, dy) = (bx - ax, by - ay);
        let (px, py) = (x - ax, y - ay);
        if (ay > y) != (by > y) && px < dx * py / dy {
            inside = !inside;
        }
        let t = ((px * dx + py * dy) / (dx * dx + dy * dy)).clamp(0.0, 1.0);
        distance_squared = distance_squared.min((px - dx * t).powi(2) + (py - dy * t).powi(2));
    }
    (inside, distance_squared)
}

fn pixel_center(x: i32, y: i32) -> SvgPoint {
    (
        (f64::from(x) + 0.5) / f64::from(SCALE),
        (f64::from(y) + 0.5) / f64::from(SCALE),
    )
}

fn gradient_color(t: f64) -> [u8; 3] {
    let t = t.clamp(0.0, 1.0);
    let middle = [0x6e_u8, 0x7b, 0xf2];
    let (start, end, fraction) = if t <= 0.55 {
        ([0x8c, 0xe0, 0xfa], middle, t / 0.55)
    } else {
        (middle, [0x55, 0x62, 0xe6], (t - 0.55) / (1.0 - 0.55))
    };
    std::array::from_fn(|i| {
        let a = f64::from(start[i]);
        (a + (f64::from(end[i]) - a) * fraction).round() as u8
    })
}

fn gradient_at((x, y): SvgPoint) -> [u8; 3] {
    gradient_color(((x - 4.0) * 17.0 + (y - 3.0) * 20.0) / (17.0 * 17.0 + 20.0 * 20.0))
}

fn render_cursor(pixels: &mut [u32]) {
    const SAMPLES: i32 = 4;
    let outline = arrow_outline();
    let mut coverage = vec![(0.0, 0.0); pixels.len()];
    let mut silhouette = vec![0.0; pixels.len()];
    for (i, (fill, stroke)) in coverage.iter_mut().enumerate() {
        let (x, y) = (i as i32 % SIZE, i as i32 / SIZE);
        for sy in 0..SAMPLES {
            for sx in 0..SAMPLES {
                let svg_coord = |pixel, sample| {
                    (f64::from(pixel) + (f64::from(sample) + 0.5) / f64::from(SAMPLES))
                        / f64::from(SCALE)
                };
                let point = (svg_coord(x, sx), svg_coord(y, sy));
                let (inside, distance_squared) = arrow_geometry(&outline, point);
                // Nét viền trắng phủ lên phần tô tại từng mẫu.
                if distance_squared <= STROKE_RADIUS * STROKE_RADIUS {
                    *stroke += 1.0;
                } else if inside {
                    *fill += 1.0;
                }
            }
        }
        *fill /= f64::from(SAMPLES * SAMPLES);
        *stroke /= f64::from(SAMPLES * SAMPLES);
        silhouette[i] = *fill + *stroke;
    }

    let sigma = 1.2 * f64::from(SCALE);
    let radius = (3.0 * sigma).ceil() as i32;
    let mut kernel: Vec<_> = (-radius..=radius)
        .map(|offset| (-0.5 * (f64::from(offset) / sigma).powi(2)).exp())
        .collect();
    let weight_sum: f64 = kernel.iter().sum();
    for weight in &mut kernel {
        *weight /= weight_sum;
    }
    let offsets = || (-radius..=radius).zip(&kernel);
    let shift = (1.5 * f64::from(SCALE)) as i32;
    let mut horizontal = vec![0.0_f64; pixels.len()];
    for (i, blurred) in horizontal.iter_mut().enumerate() {
        let (x, y) = (i as i32 % SIZE, i as i32 / SIZE);
        *blurred = offsets()
            .filter(|&(dx, _)| (0..SIZE).contains(&(x + dx)))
            .map(|(dx, weight)| silhouette[(y * SIZE + x + dx) as usize] * weight)
            .sum();
    }
    for (i, pixel) in pixels.iter_mut().enumerate() {
        let (x, y) = (i as i32 % SIZE, i as i32 / SIZE);
        let (fill, stroke) = coverage[i];
        let shadow: f64 = offsets()
            .map(|(dy, weight)| (y - shift + dy, weight))
            .filter(|&(row, _)| (0..SIZE).contains(&row))
            .map(|(row, weight)| horizontal[(row * SIZE + x) as usize] * weight)
            .sum();
        let shadow_alpha = shadow * 0.28 * (1.0 - silhouette[i]);
        let [r, g, b] = gradient_at(pixel_center(x, y));
        let channel = |fill_color, shadow_color| {
            (fill * f64::from(fill_color) + stroke * 255.0
                + shadow_alpha * f64::from(shadow_color))
                .round() as u32
        };
        let alpha = ((silhouette[i] + shadow_alpha) * 255.0).round() as u32;
        *pixel = (alpha << 24)
            | (channel(r, 0x0f) << 16)
            | (channel(g, 0x17) << 8)
            | channel(b, 0x2a);
    }
}

fn verify_cursor_on_screen(hwnd: HWND, tip: POINT) -> DesktopResult<()> {
    let position = cursor_origin(tip);
    unsafe { windows::Win32::Graphics::Dwm::DwmFlush() }.map_err(|err| {
        DesktopError::Internal(format!("Không thể đồng bộ lớp phủ con trỏ AI: {err}"))
    })?;
    let mut actual = RECT::default();
    if unsafe { GetWindowRect(hwnd, &mut actual) } == 0 {
        return Err(window_error());
    }
    if unsafe { IsWindowVisible(hwnd) } == 0
        || (actual.left, actual.top, actual.right - actual.left, actual.bottom - actual.top)
            != (position.x, position.y, SIZE, SIZE)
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
        let bitmap = if sample.is_null() { null_mut() } else { CreateCompatibleBitmap(screen, 1, 1) };
        let mut color = u32::MAX;
        if !bitmap.is_null() {
            let previous = SelectObject(sample, bitmap);
            if !previous.is_null() {
                if BitBlt(
                    sample, 0, 0, 1, 1, screen,
                    position.x + COLOR_SAMPLE.x, position.y + COLOR_SAMPLE.y,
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
        && [0, 8, 16].into_iter().all(|shift| {
            ((color >> shift) & 0xff).abs_diff((expected >> shift) & 0xff) <= 12
        })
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

impl Drop for Cursor {
    fn drop(&mut self) {
        unsafe { DestroyWindow(self.hwnd) };
    }
}

fn window_error() -> DesktopError {
    DesktopError::Internal(format!(
        "Không thể hiển thị con trỏ AI: {}",
        std::io::Error::last_os_error()
    ))
}


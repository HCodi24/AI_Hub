//! A temporary, click-through cursor drawn independently of the Windows pointer.

mod render;
#[cfg(test)]
mod tests;
mod window;

use std::sync::{mpsc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{HWND, POINT, RECT};
use windows_sys::Win32::Graphics::Gdi::{
    GetMonitorInfoW, MonitorFromPoint, MONITORINFO, MONITOR_DEFAULTTOPRIMARY,
};
use windows_sys::Win32::UI::HiDpi::{
    SetThreadDpiAwarenessContext, DPI_AWARENESS_CONTEXT, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2,
};
use windows_sys::Win32::UI::WindowsAndMessaging::{GetForegroundWindow, GetWindowRect};

use super::{scope, DesktopError, DesktopResult};
use window::{midpoint, verify_cursor_on_screen, window_center, window_error, Cursor};

const PREVIEW: Duration = Duration::from_secs(2);
const ARRIVAL: Duration = Duration::from_millis(300);
/// How long the cursor stays where it stopped, waiting for the next action in the same window.
const LINGER: Duration = Duration::from_secs(20);
const VERIFY_GRACE: Duration = Duration::from_millis(500);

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

fn run(
    window: Option<(isize, &str)>,
    destination: Option<POINT>,
    hold: Duration,
) -> DesktopResult<()> {
    let lost = || DesktopError::Internal("Luồng vẽ con trỏ AI đã dừng.".into());
    let (reply, answer) = mpsc::channel();
    let job = Job {
        window: window.map(|(hwnd, app)| (hwnd, app.to_owned())),
        destination,
        hold,
        reply,
    };
    let overlay = OVERLAY.get_or_init(|| {
        let (sender, jobs) = mpsc::channel();
        std::thread::spawn(move || overlay_thread(jobs));
        Mutex::new(sender)
    });
    overlay
        .lock()
        .map_err(|_| lost())?
        .send(job)
        .map_err(|_| lost())?;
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
                    Err(_) => Err(DesktopError::Internal(
                        "Không bật được chế độ DPI cho con trỏ AI.".into(),
                    )),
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
            if gone
                || resting
                    .cursor
                    .show_at(idle_position(resting.at, resting.since.elapsed()))
                    .is_err()
            {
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
    POINT {
        x: at.x,
        y: at.y + (3.0 * phase.sin()).round() as i32,
    }
}

/// Runs one job on the overlay thread: hold (first time in a window), verify, glide, and leave the cursor resting.
fn show(rest: &mut Option<Rest>, job: &Job) -> DesktopResult<()> {
    let window = job.window.as_ref().map(|(hwnd, app)| (*hwnd, app.as_str()));
    let check_scope = || match window {
        Some((_, app)) => scope::check(app).map(|_| ()),
        None if matches!(scope::check_granted()?.scope, scope::Scope::Desktop) => Ok(()),
        None => Err(DesktopError::OutOfScope(
            "Cần quyền toàn màn hình Windows.".into(),
        )),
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
        let mut info = MONITORINFO {
            cbSize: size_of::<MONITORINFO>() as u32,
            ..Default::default()
        };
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
        (Some(resting), Some((target, _))) if !preview_only && resting.window == target => {
            Some(resting)
        }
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
                match verify_cursor_on_screen(cursor.hwnd(), from) {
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
        *rest = Some(Rest {
            cursor,
            window: target,
            at: destination,
            since: Instant::now(),
        });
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
    let (fx, fy, tx, ty) = (
        f64::from(from.x),
        f64::from(from.y),
        f64::from(to.x),
        f64::from(to.y),
    );
    let (cx, cy) = (
        fx + (tx - fx) / 2.0 - (ty - fy) * 0.1,
        fy + (ty - fy) / 2.0 + (tx - fx) * 0.1,
    );
    let u = 1.0 - t;
    let curve = |start: f64, control: f64, end: f64| {
        (u * u * start + 2.0 * u * t * control + t * t * end).round() as i32
    };
    POINT {
        x: curve(fx, cx, tx),
        y: curve(fy, cy, ty),
    }
}

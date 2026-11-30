//! Native Windows desktop-control feature scaffolding and shared contracts.

use std::fmt;
use std::sync::atomic::{AtomicBool, Ordering};

pub(crate) mod cli;
pub(crate) mod cursor;
pub(crate) mod input;
pub(crate) mod launch;
pub(crate) mod mcp;
pub(crate) mod scope;
pub(crate) mod uia;

/// Errors returned by native Windows desktop-control operations.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum DesktopError {
    /// Desktop control permission has not been granted.
    NotGranted,
    /// Target window or element is outside the authorized scope.
    OutOfScope(String),
    /// Referenced UI element is no longer valid and must be re-queried.
    StaleRef,
    /// Multiple targets matched the requested selector.
    AmbiguousTarget(String),
    /// Requested window or UI element could not be found.
    NotFound(String),
    /// Operating system denied permission (e.g., UIPI or elevated target).
    PermDenied(String),
    /// Operation was aborted because an emergency stop was requested.
    Stopped,
    /// Caller supplied invalid parameters or coordinates.
    InvalidInput(String),
    /// Unexpected internal or Win32/COM error.
    Internal(String),
}

impl DesktopError {
    /// Returns a stable upper-snake-case error code suitable for protocol responses.
    pub fn code(&self) -> &'static str {
        match self {
            Self::NotGranted => "NOT_GRANTED",
            Self::OutOfScope(_) => "OUT_OF_SCOPE",
            Self::StaleRef => "STALE_REF",
            Self::AmbiguousTarget(_) => "AMBIGUOUS_TARGET",
            Self::NotFound(_) => "NOT_FOUND",
            Self::PermDenied(_) => "PERM_DENIED",
            Self::Stopped => "STOPPED",
            Self::InvalidInput(_) => "INVALID_INPUT",
            Self::Internal(_) => "INTERNAL",
        }
    }
}

impl fmt::Display for DesktopError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            // The AI may meet this without the desktop-test skill loaded, so the message says how to ask.
            Self::NotGranted => write!(
                f,
                "Chưa được cấp quyền điều khiển màn hình. Dừng thao tác, trả lời người dùng bằng đúng một khối ```mutis-desktop-grant chứa một dòng JSON {{\"reason\":\"<một câu>\",\"apps\":[\"chrome\"]}} (tên tiến trình không có .exe), rồi chờ người dùng bấm Cho phép; đừng gọi lại công cụ trước đó."
            ),
            Self::OutOfScope(msg) => write!(f, "Mục tiêu nằm ngoài phạm vi cho phép: {msg}"),
            Self::StaleRef => write!(
                f,
                "Tham chiếu phần tử không còn hợp lệ; hãy cập nhật lại trạng thái màn hình."
            ),
            Self::AmbiguousTarget(msg) => write!(f, "Mục tiêu không rõ ràng: {msg}"),
            Self::NotFound(msg) => write!(f, "Không tìm thấy mục tiêu: {msg}"),
            Self::PermDenied(msg) => write!(f, "Không đủ quyền thực hiện thao tác: {msg}"),
            Self::Stopped => write!(f, "Thao tác điều khiển màn hình đã bị dừng theo yêu cầu."),
            Self::InvalidInput(msg) => write!(f, "Tham số đầu vào không hợp lệ: {msg}"),
            Self::Internal(msg) => write!(f, "Lỗi nội bộ khi điều khiển màn hình: {msg}"),
        }
    }
}

impl std::error::Error for DesktopError {}

/// Convenience result alias for desktop-control operations.
pub type DesktopResult<T> = Result<T, DesktopError>;

/// Global emergency-stop flag checked before and during desktop actions.
pub static STOP: AtomicBool = AtomicBool::new(false);

/// Returns `true` if a stop has been requested for desktop-control actions.
pub fn stop_requested() -> bool {
    STOP.load(Ordering::SeqCst)
}

/// Updates the global desktop-control stop flag.
pub fn set_stop(v: bool) {
    STOP.store(v, Ordering::SeqCst);
}

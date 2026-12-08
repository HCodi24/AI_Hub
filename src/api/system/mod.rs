use axum::{http::StatusCode, Json};
use serde::Serialize;

use crate::api::{ApiError, ApiResult};

#[derive(Serialize)]
pub(crate) struct SystemMemory {
    used_bytes: u64,
    total_bytes: u64,
}

pub(crate) async fn memory() -> ApiResult<Json<SystemMemory>> {
    let (total_bytes, available_bytes) = physical_memory()?;
    Ok(Json(SystemMemory {
        used_bytes: used_memory(total_bytes, available_bytes),
        total_bytes,
    }))
}

fn used_memory(total: u64, available: u64) -> u64 {
    total.saturating_sub(available)
}

#[cfg(windows)]
fn physical_memory() -> ApiResult<(u64, u64)> {
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};

    let mut status = MEMORYSTATUSEX {
        dwLength: std::mem::size_of::<MEMORYSTATUSEX>() as u32,
        ..Default::default()
    };
    // SAFETY: status points to writable storage and dwLength is set as required by the API.
    if unsafe { GlobalMemoryStatusEx(&mut status) } == 0 {
        return Err(ApiError::new(
            StatusCode::INTERNAL_SERVER_ERROR,
            "Không thể đọc RAM của máy",
        ));
    }
    Ok((status.ullTotalPhys, status.ullAvailPhys))
}

#[cfg(not(windows))]
fn physical_memory() -> ApiResult<(u64, u64)> {
    Err(ApiError::new(
        StatusCode::NOT_IMPLEMENTED,
        "Nền tảng này chưa hỗ trợ đọc RAM của máy",
    ))
}

#[cfg(test)]
mod tests {
    use super::used_memory;

    #[test]
    fn used_memory_subtracts_available_without_underflow() {
        assert_eq!(used_memory(16, 6), 10);
        assert_eq!(used_memory(16, 16), 0);
        assert_eq!(used_memory(16, 20), 0);
    }
}

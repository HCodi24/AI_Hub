use crate::api::ApiError;
use axum::http::StatusCode;

const MERGE_PENDING_HINT: &str = "Hãy xử lý xung đột (nếu có), chạy git add cho các tệp đã giải quyết rồi chạy git commit (hoặc git merge --continue) để hoàn tất merge, hoặc dùng git merge --abort để hủy merge.";

pub(super) fn merge_pending_error() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        format!("Đang có một merge chưa hoàn tất. {MERGE_PENDING_HINT}"),
    )
}

pub(super) fn merge_conflict_error() -> ApiError {
    ApiError::new(
        StatusCode::CONFLICT,
        format!("Không thể merge tự động vì có xung đột. {MERGE_PENDING_HINT}"),
    )
}

pub(super) fn format_merge_error(stderr: &[u8]) -> String {
    let raw = String::from_utf8_lossy(stderr);
    let lower = raw.to_ascii_lowercase();
    if lower.contains("conflict")
        || lower.contains("automatic merge failed")
        || lower.contains("fix conflicts")
    {
        return format!("Không thể merge tự động vì có xung đột. {MERGE_PENDING_HINT}");
    }
    if lower.contains("would be overwritten")
        || lower.contains("uncommitted changes")
        || lower.contains("local changes")
    {
        return "Không thể merge vì có thay đổi chưa commit sẽ bị ghi đè. Hãy commit hoặc stash trước.".to_owned();
    }
    if lower.contains("unrelated histories") {
        return "Không thể merge vì hai nhánh không có lịch sử chung.".to_owned();
    }
    if lower.contains("not something we can merge")
        || lower.contains("not a valid object name")
        || lower.contains("unknown revision")
    {
        return "Không thể merge vì không tìm thấy nhánh remote đang theo dõi. Hãy fetch lại rồi thử lại.".to_owned();
    }
    let detail = raw
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| {
            line.strip_prefix("error: ")
                .or_else(|| line.strip_prefix("fatal: "))
                .unwrap_or(line)
        });
    match detail {
        Some(line) if !line.is_empty() => format!("Không thể merge: {line}"),
        _ => "Không thể merge.".to_owned(),
    }
}

pub(in crate::api::folder) fn format_network_error(prefix: &str, detail: &str) -> String {
    if detail.to_ascii_lowercase().contains("timed out") {
        return format!("{prefix}: quá thời gian chờ kết nối tới remote.");
    }
    format!("{prefix}: {detail}")
}

pub(in crate::api::folder) fn format_pull_error(stderr: &[u8], prefix: &str) -> String {
    let raw = String::from_utf8_lossy(stderr);
    let lower = raw.to_ascii_lowercase();
    if lower.contains("couldn't find remote ref")
        || lower.contains("remote ref does not exist")
        || lower.contains("no such remote ref")
    {
        return format!("{prefix}: nhánh remote đang theo dõi không còn tồn tại trên remote. Hãy kiểm tra lại nhánh hoặc cấu hình upstream.");
    }
    if lower.contains("[rejected]")
        || lower.contains("non-fast-forward")
        || lower.contains("fetch rejected")
        || lower.contains("updates were rejected")
    {
        return format!("{prefix}: fetch bị từ chối vì không thể cập nhật fast-forward theo cấu hình remote. Hãy kiểm tra lại nhánh remote hoặc cấu hình fetch.");
    }
    if lower.contains("not possible to fast-forward") || lower.contains("diverging branches") {
        return "Không thể pull nhanh (--ff-only) vì nhánh cục bộ đã rẽ nhánh so với remote. Hãy merge hoặc rebase thủ công.".to_owned();
    }
    if lower.contains("would be overwritten")
        || lower.contains("uncommitted changes")
        || lower.contains("local changes")
    {
        return "Không thể pull vì có thay đổi chưa commit sẽ bị ghi đè. Hãy commit hoặc stash trước.".to_owned();
    }
    if lower.contains("authentication failed")
        || lower.contains("could not read username")
        || lower.contains("permission denied")
        || lower.contains("terminal prompts disabled")
    {
        return format!("{prefix}: không xác thực được với remote. Hãy kiểm tra thông tin đăng nhập Git.");
    }
    if lower.contains("could not resolve host")
        || lower.contains("unable to access")
        || lower.contains("failed to connect")
        || lower.contains("timed out")
    {
        return format!("{prefix}: không kết nối được tới remote. Hãy kiểm tra mạng và thử lại.");
    }
    let detail = raw
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| {
            line.strip_prefix("error: ")
                .or_else(|| line.strip_prefix("fatal: "))
                .unwrap_or(line)
        });
    match detail {
        Some(line) if !line.is_empty() => format!("{prefix}: {line}"),
        _ => format!("{prefix}."),
    }
}

pub(super) fn format_switch_error(stderr: &[u8]) -> String {
    let raw = String::from_utf8_lossy(stderr);
    let lower = raw.to_ascii_lowercase();
    if lower.contains("would be overwritten") {
        return "Không thể đổi nhánh vì có thay đổi chưa commit sẽ bị ghi đè. Hãy commit hoặc stash trước.".to_owned();
    }
    if lower.contains("already used by worktree") || lower.contains("already checked out") {
        return "Nhánh này đang được mở ở một worktree khác.".to_owned();
    }
    let detail = raw
        .lines()
        .map(str::trim)
        .find(|line| !line.is_empty())
        .map(|line| {
            line.strip_prefix("error: ")
                .or_else(|| line.strip_prefix("fatal: "))
                .unwrap_or(line)
        });
    match detail {
        Some(line) if !line.is_empty() => format!("Không thể đổi nhánh: {line}"),
        _ => "Không thể đổi nhánh.".to_owned(),
    }
}

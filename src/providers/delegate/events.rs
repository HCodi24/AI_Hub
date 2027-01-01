use super::{Delegation, ProviderEvent};
use crate::chat::ChatMessage;
use crate::core::text::truncate_chars;

/// A new chronological turn: the browser and the saved record start a fresh assistant message for this provider.
pub(super) fn turn(provider_kind: &str, model: &str, name: &str) -> ProviderEvent {
    turn_with_continuation(provider_kind, model, name, false)
}

pub(super) fn turn_with_continuation(
    provider_kind: &str,
    model: &str,
    name: &str,
    same_message: bool,
) -> ProviderEvent {
    ProviderEvent {
        name: "turn",
        data: serde_json::json!({ "provider_kind": provider_kind, "model": model, "provider_name": name, "same_message": same_message }),
    }
}

pub(super) fn is_token_line(line: &str) -> bool {
    line.starts_with("Token:")
}

/// The input tokens of a `Token: vào N (cache C), ra M` line.
pub(super) fn input_tokens(line: &str) -> Option<u64> {
    let digits: String = line.strip_prefix("Token: vào ")?.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

/// A worker log line as shown in the chat; token lines stay unprefixed because the token table and task_end only match them at the start.
pub(super) fn worker_log(line: &str, label: &str) -> String {
    if is_token_line(line) { line.to_owned() } else { format!("{label}: {line}") }
}

/// A valid token report tagged with its worker identity, or `None` when the line is not a valid report.
pub(super) fn worker_token_report(line: &str, provider_id: &str, model: &str, slot: u8) -> Option<String> {
    crate::features::token_usage::worker_token_line(line.trim(), provider_id, model, slot)
}

/// Keeps the last valid token report of one API worker call, tagged with its worker identity.
/// Repeated updates replace the previous report instead of adding to it.
#[derive(Default)]
pub(super) struct TokenReport {
    line: Option<String>,
}

impl TokenReport {
    /// Observe one log line; a valid token report replaces the previous one and returns `true`.
    pub(super) fn observe(&mut self, line: &str, provider_id: &str, model: &str, slot: u8) -> bool {
        let Some(report) = worker_token_report(line, provider_id, model, slot) else {
            return false;
        };
        self.line = Some(report);
        true
    }

    /// The final tagged report to send once the call ends, if any.
    pub(super) fn take(&mut self) -> Option<String> {
        self.line.take()
    }
}

pub(super) fn message(role: &str, content: String) -> ChatMessage {
    ChatMessage {
        debate_id: None, plan_id: None, role: role.into(), content, attachments: Vec::new(), reasoning: String::new(),
        logs: Vec::new(), diff: String::new(), files: Vec::new(), tasks: None, undo: None, checks: None, provider: String::new(), model: String::new(), error: None,
        log_offsets: Vec::new(),
    }
}

/// A role's prompt that carries the user's pictures with it.
pub(super) fn message_with_images(content: String, images: &[crate::chat::ChatAttachment]) -> ChatMessage {
    ChatMessage { attachments: images.to_vec(), ..message("user", content) }
}

/// Stable identity of one check: the task title plus its attempt number. Attempts are counted per task across
/// rounds, so the same check keeps one id in `check` and `announce_check` and no two checks collide.
pub(super) fn check_id(task: &Delegation, attempt: usize) -> String {
    format!("{}#{}", task.title.trim().to_lowercase(), attempt)
}

/// A live checker card event: shown beside the conversation while Tester runs, never appended to a chat message.
pub(super) fn checker_activity(id: &str, phase: &str, task: &Delegation, attempt: usize, model: &str, text: &str) -> ProviderEvent {
    ProviderEvent {
        name: "checker_activity",
        data: serde_json::json!({ "checker_activity": {
            "id": id, "phase": phase, "title": task.title.trim(), "attempt": attempt,
            "model": model, "provider_name": "Người kiểm tra", "text": text,
        } }),
    }
}

/// A checker log line worth showing on the live card: tool activity and commands, never the raw verdict JSON.
pub(super) fn checker_progress(line: &str) -> Option<String> {
    let line = line.trim();
    if line.is_empty() || line.starts_with('{') || line.starts_with('[') || line.starts_with("```") {
        return None;
    }
    Some(truncate_chars(line, 200))
}

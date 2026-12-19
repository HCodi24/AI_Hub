use serde_json::Value;
use std::path::PathBuf;

/// The least a stored session may keep (the cap when the thread budget is off).
pub(super) const KEEP_HISTORY_CHARS: usize = 240_000;

/// Where the chats (and the worker sessions inside them) live; None only when the config location is unknown.
pub(super) fn chats_root() -> Option<PathBuf> {
    crate::config::config_file_path().ok().and_then(|path| crate::chat::config_chat_dir(&path).ok())
}

/// A stop can land between an assistant's tool calls and their results; the API rejects a history that ends like that.
pub(super) fn drop_unanswered_calls(history: &mut Vec<Value>) {
    let Some(at) = history.iter().rposition(|m| m["tool_calls"].as_array().is_some_and(|calls| !calls.is_empty())) else { return };
    let calls = history[at]["tool_calls"].as_array().map_or(0, Vec::len);
    let answers = history[at + 1..].iter().take_while(|m| m["role"] == "tool").count();
    if answers < calls {
        history.truncate(at);
    }
}

/// The newest part of a conversation that fits the budget, starting at a user message (a tool result needs the call before it).
pub(super) fn trim_history(history: &[Value], cap_chars: usize) -> Vec<Value> {
    let (mut total, mut start) = (0, history.len());
    for (index, message) in history.iter().enumerate().rev() {
        total += message.to_string().len();
        if total > cap_chars {
            break;
        }
        start = index;
    }
    let from = history[start..].iter().position(|m| m["role"] == "user").map_or(history.len(), |at| start + at);
    history[from..].to_vec()
}

/// Characters per token, only for a session saved without a measured size (code and Vietnamese: about three).
const CHARS_PER_TOKEN: u64 = 3;

/// Whether a stored session is big enough to summarise: its measured size (input tokens of its last model call) against the API
/// worker's own budget `api_thread_token_budget`; without a measured size, the stored text is estimated. 0 = never.
pub(super) fn needs_compaction(history: &[Value], measured_tokens: Option<u64>, budget_tokens: u64) -> bool {
    let tokens = measured_tokens.unwrap_or_else(|| size(history) as u64 / CHARS_PER_TOKEN);
    budget_tokens > 0 && tokens >= budget_tokens
}

/// The newest part kept word for word when compacting: a tenth of the budget.
pub(super) fn keep_recent_chars(budget_tokens: u64) -> usize {
    if budget_tokens == 0 { 120_000 } else { (budget_tokens.saturating_mul(CHARS_PER_TOKEN) / 10) as usize }
}

/// The hard cap of a stored session: well above the budget, so only a failed compaction ever reaches it.
pub(super) fn history_cap(budget_tokens: u64) -> usize {
    if budget_tokens == 0 { KEEP_HISTORY_CHARS } else { ((budget_tokens.saturating_mul(CHARS_PER_TOKEN) as usize) * 2).max(KEEP_HISTORY_CHARS) }
}

/// A tool result is cut to this long in the text given to the summariser: it needs what was done, not whole files.
const TOOL_RESULT_CHARS: usize = 1_200;

fn size(history: &[Value]) -> usize {
    history.iter().map(|message| message.to_string().len()).sum()
}

/// (older, recent): `recent` is the newest part that fits `keep_recent_chars`, starting at a user message so every tool result
/// keeps its call (empty when the newest turn alone is bigger). None when everything is already recent.
pub(super) fn split_for_compaction(history: &[Value], budget_tokens: u64) -> Option<(&[Value], &[Value])> {
    let keep = keep_recent_chars(budget_tokens);
    let (mut total, mut from) = (0, history.len());
    for (index, message) in history.iter().enumerate().rev() {
        total += message.to_string().len();
        if total > keep {
            break;
        }
        if message["role"] == "user" {
            from = index;
        }
    }
    // When even the newest turn is over `keep` (one huge tool result) nothing is kept: its outcome is in the summary.
    (from > 0).then(|| history.split_at(from))
}

/// The older part as plain text for the summariser.
pub(super) fn transcript(older: &[Value]) -> String {
    older
        .iter()
        .map(|message| {
            let role = message["role"].as_str().unwrap_or("?");
            let mut text = message["content"].as_str().unwrap_or_default().to_owned();
            for call in message["tool_calls"].as_array().into_iter().flatten() {
                let name = call["function"]["name"].as_str().unwrap_or("?");
                let args = call["function"]["arguments"].as_str().unwrap_or_default();
                text.push_str(&format!("\n[gọi {name} {}]", crate::core::text::truncate_chars(args, 300)));
            }
            if role == "tool" {
                text = crate::core::text::truncate_chars(&text, TOOL_RESULT_CHARS);
            }
            format!("{role}: {text}")
        })
        .collect::<Vec<_>>()
        .join("\n\n")
}

/// The compacted history: the summary as a user message and a short acknowledgement (so roles keep alternating), then `recent`.
pub(super) fn compacted(summary: &str, recent: &[Value]) -> Vec<Value> {
    let mut history = vec![
        serde_json::json!({"role":"user","content":format!("[Tóm tắt tự động phần đầu của phiên làm việc này, đã nén để tiết kiệm ngữ cảnh]\n{}", summary.trim())}),
        serde_json::json!({"role":"assistant","content":"Đã nắm tóm tắt phần trước; tôi tiếp tục từ phần gần nhất."}),
    ];
    history.extend_from_slice(recent);
    history
}

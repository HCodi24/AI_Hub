use super::JS_SAFE_MAX;
use serde::{Deserialize, Serialize};

fn same_char_ci(left: char, right: char) -> bool {
    left == right || left.to_lowercase().eq(right.to_lowercase())
}

/// Case-insensitive prefix match that also folds non-ASCII letters (`VÀO` == `vào`).
fn strip_prefix_ci<'a>(text: &'a str, prefix: &str) -> Option<&'a str> {
    let mut offset = 0usize;
    for expected in prefix.chars() {
        let actual = text[offset..].chars().next()?;
        if !same_char_ci(actual, expected) {
            return None;
        }
        offset += actual.len_utf8();
    }
    Some(&text[offset..])
}

/// The `\s+` the frontend requires between a keyword and its number.
fn require_space(text: &str) -> Option<&str> {
    let trimmed = text.trim_start();
    (trimmed.len() < text.len()).then_some(trimmed)
}

/// `\d+` with overflow and safe-integer rejection.
fn digits(text: &str) -> Option<(u64, &str)> {
    let end = text
        .find(|character: char| !character.is_ascii_digit())
        .unwrap_or(text.len());
    if end == 0 {
        return None;
    }
    let value: u64 = text[..end].parse().ok()?;
    (value <= JS_SAFE_MAX).then(|| (value, &text[end..]))
}

/// The optional `(...)` metadata group (cache, reasoning, ...): never added to the counts.
fn skip_paren(text: &str) -> &str {
    if let Some(inner) = text.strip_prefix('(') {
        if let Some(close) = inner.find(')') {
            return &inner[close + 1..];
        }
    }
    text
}

/// The optional `[\d.,]+` cost tail.
fn cost(text: &str) -> Option<&str> {
    let end = text
        .find(|character: char| !(character.is_ascii_digit() || character == '.' || character == ','))
        .unwrap_or(text.len());
    (end > 0).then(|| &text[end..])
}

/// Parse one log line exactly like `web/src/lib/chat-token-usage.ts`:
/// `Token: vào 1200 (cache 300), ra 45 (suy luận 10)` with an optional `, chi phí $0.12` tail.
/// The keywords are case-insensitive (including Vietnamese letters) and the whitespace after
/// `vào`/`ra` is required, exactly as in the frontend `REPORT` expression.
pub fn parse_report(log: &str) -> Option<(u64, u64)> {
    let rest = strip_prefix_ci(log.trim_start(), "token:")?;
    let rest = strip_prefix_ci(rest.trim_start(), "vào")?;
    let (input, rest) = digits(require_space(rest)?)?;
    let rest = skip_paren(rest.trim_start()).trim_start();
    let rest = rest.strip_prefix(',')?.trim_start();
    let rest = strip_prefix_ci(rest, "ra")?;
    let (output, rest) = digits(require_space(rest)?)?;
    let rest = skip_paren(rest.trim_start()).trim_start();
    let rest = if rest.is_empty() {
        rest
    } else {
        let rest = rest.strip_prefix(',')?.trim_start();
        let rest = strip_prefix_ci(rest, "chi phí")?.trim_start();
        let rest = rest.strip_prefix('$').unwrap_or(rest).trim_start();
        cost(rest)?.trim_start()
    };
    rest.is_empty().then_some((input, output))
}

/// Worker identity carried by the `Worker token: {"provider_id":"…","model":"…","slot":1}` suffix.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WorkerToken {
    pub provider_id: String,
    pub model: String,
    pub slot: u8,
}

/// One parsed log entry: the counts plus the optional worker identity from the suffix line.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Report {
    pub input: u64,
    pub output: u64,
    pub worker: Option<WorkerToken>,
}

/// The `Worker token: {...}` suffix line; the slot is numbered 1 to 3 and the identity must have content.
fn parse_worker_token(line: &str) -> Option<WorkerToken> {
    let rest = strip_prefix_ci(line.trim(), "Worker token:")?;
    let worker: WorkerToken = serde_json::from_str(rest.trim()).ok()?;
    ((1..=3).contains(&worker.slot)
        && !worker.provider_id.trim().is_empty()
        && !worker.model.trim().is_empty())
    .then_some(worker)
}

/// Parse one log entry: a `Token:` line, optionally followed by a `Worker token: {...}` suffix line.
/// Old reports (including trailing newline or whitespace) are accepted exactly as `parse_report` accepts them.
/// A malformed suffix makes the whole entry invalid.
pub fn parse_entry(log: &str) -> Option<Report> {
    if let Some((input, output)) = parse_report(log) {
        return Some(Report { input, output, worker: None });
    }
    let log = log.trim_end();
    let mut lines = log.split('\n');
    let line = lines.next()?;
    let (input, output) = parse_report(line)?;
    let suffix = lines.next()?;
    let worker = parse_worker_token(suffix)?;
    if lines.next().is_some() {
        return None;
    }
    Some(Report { input, output, worker: Some(worker) })
}

/// True when this log entry is an accepted token report, i.e. worth an observation.
/// A valid `Worker token:` suffix is accepted; a malformed one is not.
pub fn is_token_report(log: &str) -> bool {
    parse_entry(log).is_some()
}

/// The last valid report of one message without a worker suffix, matching the summary the chat UI
/// already shows. Worker-tagged reports are counted separately, once each.
pub fn last_report(logs: &[String]) -> Option<(u64, u64)> {
    logs.iter().rev().find_map(|log| parse_report(log))
}

/// Every worker-tagged report of one message, in log order, under the model from its suffix.
pub fn worker_reports(logs: &[String]) -> Vec<(String, u64, u64)> {
    logs.iter()
        .filter_map(|log| parse_entry(log))
        .filter_map(|entry| entry.worker.map(|worker| (worker.model, entry.input, entry.output)))
        .collect()
}

/// Every report of one message: each worker-tagged report once under its own model, plus the last
/// valid report without a suffix under the message's model.
pub fn message_reports(logs: &[String], message_model: &str) -> Vec<(String, u64, u64)> {
    let mut reports = worker_reports(logs);
    if let Some((input, output)) = last_report(logs) {
        reports.push((message_model.to_owned(), input, output));
    }
    reports
}

/// Collapse line breaks inside a valid plain report into spaces so the emitted entry stays two lines.
fn single_line_report(report: &str) -> String {
    report.replace("\r\n", " ").replace('\r', " ").replace('\n', " ")
}

/// Append the `Worker token: {"provider_id":"…","model":"…","slot":1}` suffix line to a valid
/// plain token report. Returns `None` when the report is not valid, the slot is outside 1..=3,
/// or the worker identity has no content.
pub fn worker_token_line(report: &str, provider_id: &str, model: &str, slot: u8) -> Option<String> {
    parse_report(report)?;
    if !(1..=3).contains(&slot) || provider_id.trim().is_empty() || model.trim().is_empty() {
        return None;
    }
    let worker = WorkerToken {
        provider_id: provider_id.to_owned(),
        model: model.to_owned(),
        slot,
    };
    let suffix = serde_json::to_string(&worker).ok()?;
    let report = single_line_report(report.trim());
    Some(format!("{report}\nWorker token: {suffix}"))
}

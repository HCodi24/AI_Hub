use super::super::events::{persist_event, should_emit_empty_reply};
use crate::{
    app::AppState,
    chat::{self, ChatMessage, ChatRecord},
    features::{
        changes::{FileChange, Snapshot},
        memory::MemoryConfig,
    },
    mutis::Event,
    providers::ProviderEvent,
};
use serde_json::{json, Value};
use std::time::{Duration, Instant};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;
use uuid::Uuid;

type SseSender = mpsc::Sender<axum::response::sse::Event>;

#[allow(clippy::too_many_arguments)]
pub(super) async fn finish(
    record: &mut ChatRecord,
    sse_sender: &SseSender,
    task_state: &AppState,
    task_cancel: &CancellationToken,
    received_delta: bool,
    received_error: bool,
    last_persist: &mut Instant,
    delegated: bool,
    first_turn: usize,
    files_before: &Snapshot,
    tree_before: Option<String>,
    memory_config: &MemoryConfig,
    chat_id: &str,
    request_id: Uuid,
    task_snapshot: Option<Vec<Value>>,
    log_enabled: bool,
    started: Instant,
    task_kind: Option<String>,
    make_event: impl Fn(&str, Option<String>, bool, Option<u64>, Option<u64>, Option<String>) -> Event,
) {
    // Stopped by the user or dropped by the browser: save that on the reply so a reload does not show it as complete.
    if task_cancel.is_cancelled() && !received_error {
        if let Some(message) = record
            .messages
            .last_mut()
            .filter(|m| m.role == "assistant" && m.error.is_none())
        {
            message.error = Some(chat::STOPPED_NOTE.to_owned());
        }
    }
    if should_emit_empty_reply(received_delta, received_error, task_cancel.is_cancelled()) {
        let event = ProviderEvent::text(
            "error",
            "AI kết thúc mà không trả lời — có thể bị ngắt giữa chừng. Hãy gửi lại.",
        );
        persist_event(&task_state.chats, record, &event, last_persist);
        let _ = sse_sender.send(chat::sse_event("error", &event.data)).await;
    }
    let files = finish_files(record, sse_sender, files_before).await;
    finish_undo(record, sse_sender, task_state, tree_before).await;
    if !received_error && needs_check(&record.messages[first_turn.min(record.messages.len())..], &files) {
        finish_checks(record, sse_sender, task_state, task_cancel, last_persist).await;
    }
    finish_task_snapshot(record, sse_sender, task_snapshot).await;
    let memory_logs = apply_memory(
        record,
        sse_sender,
        task_state,
        memory_config,
        chat_id,
        first_turn,
        delegated,
        &files,
    )
    .await;
    if let Some(message) = record.messages.last_mut() {
        message.logs.extend(memory_logs);
    }
    if let Err(error) = chat::save_record(&task_state.chats, record) {
        eprintln!("Could not save chat record: {error:#}");
        let _ = sse_sender.send(chat::sse_event("error", &json!({"text": format!("{error} Lịch sử chat chưa được lưu.")}))).await;
    }
    if log_enabled {
        log_task_end(record, task_state, started, task_kind, make_event);
    }
    let _ = sse_sender
        .send(chat::sse_event("done", &json!({ "ok": true })))
        .await;
    let mut running = task_state.running.lock().await;
    if running
        .get(chat_id)
        .is_some_and(|entry| entry.request_id == request_id)
    {
        running.remove(chat_id);
    }
}

async fn finish_files(
    record: &mut ChatRecord,
    sse_sender: &SseSender,
    files_before: &Snapshot,
) -> Vec<FileChange> {
    let files_after = if record.folder.is_empty() {
        Default::default()
    } else {
        crate::features::changes::snapshot(std::path::Path::new(&record.folder)).await
    };
    let files = crate::features::changes::changes(files_before, &files_after);
    if !files.is_empty() {
        if let Some(message) = record.messages.last_mut() {
            let folder = std::path::Path::new(&record.folder);
            let diff = if message.diff.trim().is_empty() {
                crate::features::changes::diff_of(folder, &files).await
            } else {
                crate::features::changes::reconcile_diff(folder, &message.diff, &files).await
            };
            if !diff.is_empty() && diff != message.diff {
                let _ = sse_sender.send(chat::sse_event("diff", &json!({ "text": diff }))).await;
                message.diff = diff;
            }
        }
        let _ = sse_sender
            .send(chat::sse_event("files", &json!({ "files": files })))
            .await;
        if let Some(message) = record.messages.last_mut() {
            message.files = files.clone();
        }
    }
    files
}

/// A turn that changed code is checked once; a MutiS round that already ran the checks is not repeated.
fn needs_check(turn: &[ChatMessage], files: &[FileChange]) -> bool {
    const DOCS: [&str; 3] = [".md", ".txt", ".rst"];
    turn.iter().all(|message| message.checks.is_none())
        && files.iter().any(|file| {
            let path = file.path.to_ascii_lowercase();
            !DOCS.iter().any(|extension| path.ends_with(extension))
        })
}

/// Runs the project's own tests for any provider and language, so "done" does not rest on the model's word.
async fn finish_checks(
    record: &mut ChatRecord,
    sse_sender: &SseSender,
    task_state: &AppState,
    task_cancel: &CancellationToken,
    last_persist: &mut Instant,
) {
    if task_cancel.is_cancelled() {
        return;
    }
    let mutis = task_state.config.read().await.mutis.clone();
    if !mutis.effective(mutis.verify_gate) {
        return;
    }
    let folder = std::path::PathBuf::from(&record.folder);
    let command = crate::verify::command_for(&mutis, &folder);
    let log = ProviderEvent::text("log", "Kiểm tra dự án sau khi sửa file…");
    persist_event(&task_state.chats, record, &log, last_persist);
    let _ = sse_sender.send(chat::sse_event("log", &log.data)).await;

    let (sender, mut lines) = mpsc::channel::<String>(64);
    // `verify::run` stops its command once the receiver is gone, which is how Stop reaches it.
    let drain = tokio::spawn(async move { while lines.recv().await.is_some() {} });
    let run = crate::verify::run(&folder, &command, &mutis.verify_ignore, sender);
    tokio::pin!(run);
    let mut heartbeat = tokio::time::interval(Duration::from_secs(3));
    let started = Instant::now();
    let report = loop {
        tokio::select! {
            report = &mut run => break report,
            _ = task_cancel.cancelled() => drain.abort(),
            _ = sse_sender.closed() => task_cancel.cancel(),
            _ = heartbeat.tick() => {
                let _ = sse_sender.try_send(chat::sse_event("heartbeat", &json!({
                    "elapsed_s": started.elapsed().as_secs(), "idle_s": 0, "last_activity": "Đang kiểm tra dự án",
                })));
            }
        }
    };
    if task_cancel.is_cancelled() {
        return;
    }
    let checks = ProviderEvent {
        name: "checks",
        data: json!({ "ok": report.ok, "unverified": report.unverified, "checks": report.checks }),
    };
    persist_event(&task_state.chats, record, &checks, last_persist);
    let _ = sse_sender.send(chat::sse_event(checks.name, &checks.data)).await;
}

async fn finish_undo(
    record: &mut ChatRecord,
    sse_sender: &SseSender,
    task_state: &AppState,
    tree_before: Option<String>,
) {
    let Some(before) = tree_before else { return };
    let folder = std::path::Path::new(&record.folder);
    let after = crate::features::changes::undo::capture(&task_state.config_path, folder).await;
    let Some(after) = after.filter(|after| *after != before) else { return };
    if let Some(message) = record.messages.last_mut() {
        let undo = crate::features::changes::undo::Undo { before, after };
        let _ = sse_sender.send(chat::sse_event("undo", &json!({ "undo": undo }))).await;
        message.undo = Some(undo);
    }
}

async fn finish_task_snapshot(
    record: &mut ChatRecord,
    sse_sender: &SseSender,
    task_snapshot: Option<Vec<Value>>,
) {
    if let Some(tasks) = task_snapshot {
        let tasks: Vec<Value> = tasks
            .into_iter()
            .map(|mut task| {
                let unfinished =
                    task.get("state")
                        .and_then(Value::as_str)
                        .is_some_and(|state| {
                            matches!(state, "waiting" | "coding" | "checking" | "fixwait" | "fixing")
                        });
                if unfinished {
                    if let Some(fields) = task.as_object_mut() {
                        fields.insert("state".to_owned(), Value::String("stopped".to_owned()));
                    }
                }
                task
            })
            .collect();
        if let Some(message) = record
            .messages
            .iter_mut()
            .rev()
            .find(|message| message.role == "assistant")
        {
            message.tasks = Some(tasks.clone());
            let _ = sse_sender
                .send(chat::sse_event("task_snapshot", &json!({ "tasks": tasks })))
                .await;
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn apply_memory(
    record: &mut ChatRecord,
    sse_sender: &SseSender,
    task_state: &AppState,
    memory_config: &MemoryConfig,
    chat_id: &str,
    first_turn: usize,
    delegated: bool,
    files: &[FileChange],
) -> Vec<String> {
    let mut memory_logs = Vec::new();
    for message in record
        .messages
        .iter_mut()
        .skip(first_turn)
        .filter(|m| m.role == "assistant")
    {
        let (clean, block) = crate::features::memory::strip_blocks(&message.content);
        message.content = clean;
        if memory_config.enabled && !(delegated && message.provider == "deepseek") {
            if let Some(block) = block.filter(|b| b.trim() != "none") {
                match serde_json::from_str::<crate::features::memory::Update>(&block) {
                    Ok(update) => {
                        match crate::features::memory::Store::open(
                            &task_state.config_path,
                            &record.folder,
                            memory_config,
                        ) {
                            Ok(store) => {
                                let paths = files.iter().map(|f| f.path.clone()).collect();
                                match store.merge(update, chat_id, paths) {
                                    Ok(change) => {
                                        let value = json!(change);
                                        memory_logs.push(
                                            ["scope", "status", "action"]
                                                .iter()
                                                .filter_map(|key| value[*key].as_str())
                                                .collect::<Vec<_>>()
                                                .join(" · "),
                                        );
                                        let _ = sse_sender
                                            .send(chat::sse_event("memory", &value))
                                            .await;
                                    }
                                    Err(error) => {
                                        eprintln!("Could not merge chat memory: {error:#}")
                                    }
                                }
                            }
                            Err(error) => eprintln!("Could not open chat memory: {error:#}"),
                        }
                    }
                    Err(_) => {
                        let text = "Bộ nhớ: khối <memory> không hợp lệ";
                        // The notification is emitted on the final active turn in both clients.
                        memory_logs.push(text.to_owned());
                        let _ = sse_sender
                            .send(chat::sse_event("log", &json!({"text":text})))
                            .await;
                    }
                }
            }
        }
    }
    memory_logs
}

fn log_task_end(
    record: &ChatRecord,
    task_state: &AppState,
    started: Instant,
    task_kind: Option<String>,
    make_event: impl Fn(&str, Option<String>, bool, Option<u64>, Option<u64>, Option<String>) -> Event,
) {
    let token_line = record
        .messages
        .last()
        .and_then(|m| m.logs.iter().rev().find(|line| line.starts_with("Token:")));
    let tokens = token_line.and_then(|line| {
        line.split(|c: char| !c.is_ascii_digit())
            .filter(|part| !part.is_empty())
            .filter_map(|part| part.parse::<u64>().ok())
            .take(2)
            .reduce(u64::saturating_add)
    });
    let ok = record.messages.last().is_some_and(|m| m.error.is_none());
    let _ = task_state.event_log.append(&make_event(
        "task_end",
        task_kind,
        ok,
        Some(started.elapsed().as_millis().min(u64::MAX as u128) as u64),
        tokens,
        None,
    ));
}

#[cfg(test)]
#[test]
fn a_code_change_is_checked_once_and_a_notes_change_is_not() {
    let file = |path: &str| -> FileChange { FileChange { path: path.into(), added: 1, removed: 0, status: "modified".into() } };
    let mut turn = vec![ChatMessage::assistant("antigravity_cli", "m".into())];
    assert!(needs_check(&turn, &[file("src/A.java")]));
    assert!(!needs_check(&turn, &[file("README.md")]));
    assert!(!needs_check(&turn, &[]));
    turn[0].checks = Some(json!({"ok": true}));
    assert!(!needs_check(&turn, &[file("src/A.java")]));
}

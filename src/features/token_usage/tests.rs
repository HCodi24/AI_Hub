use super::parse::{last_report, message_reports, parse_entry, parse_report, worker_token_line, WorkerToken};
use super::store::{chat_totals, history_path};
use super::*;
use crate::features::chat::{ChatMessage, ChatRecord};
use std::{
    fs,
    path::{Path, PathBuf},
};

fn temp_dir() -> PathBuf {
    let directory = std::env::temp_dir().join(format!("mutis-token-{}", uuid::Uuid::new_v4()));
    fs::create_dir_all(&directory).unwrap();
    directory
}

fn cleanup(directory: &Path) {
    let _ = fs::remove_dir_all(directory);
}

fn assistant(model: &str, logs: &[&str]) -> serde_json::Value {
    serde_json::json!({"role": "assistant", "content": "reply", "model": model, "logs": logs})
}

fn chat(id: &str, messages: Vec<serde_json::Value>) -> ChatRecord {
    serde_json::from_value(serde_json::json!({
        "id": id, "title": "token test", "provider_id": "codex", "model": "test",
        "folder": "", "updated_at": 0, "messages": messages
    }))
    .unwrap()
}

fn usage(model: &str, input: u64, output: u64) -> ModelUsage {
    ModelUsage {
        model: model.to_owned(),
        input,
        output,
        total: input + output,
    }
}

fn row(at: u64, models: Vec<ModelUsage>) -> String {
    format!("{}\n", serde_json::to_string(&TokenSnapshot { at, models }).unwrap())
}

fn write_rows(directory: &Path, id: &str, rows: &str) -> PathBuf {
    let path = history_path(directory, id).unwrap();
    fs::create_dir_all(path.parent().unwrap()).unwrap();
    fs::write(&path, rows).unwrap();
    path
}

#[test]
fn parses_the_frontend_report_grammar() {
    for log in [
        "Token: vào 1200 (cache 300), ra 45 (suy luận 10)",
        "  Token: vào 1200, ra 45  ",
        "Token: vào 1200, ra 45, chi phí $0.12",
        "Token: vào 1200, ra 45, chi phí 0,12",
        "token: vào 0, ra 0",
        "TOKEN: VÀO 7, RA 3",
        "Token: vào 7, ra 3, CHI PHÍ $1.5",
        // `\s*` after the comma, so no space is required before `ra`.
        "Token: vào 1,ra 2",
        // `\$?\s*`, so whitespace between the dollar sign and the amount is allowed.
        "Token: vào 1, ra 2, chi phí $ 0.12",
        // The cost tail is `[\d.,]+`, so a trailing comma is part of the amount.
        "Token: vào 1, ra 2, chi phí $1.2,",
    ] {
        assert!(parse_report(log).is_some(), "should accept {log:?}");
    }
    assert_eq!(parse_report("Token: vào 1200 (cache 300), ra 45 (suy luận 10)"), Some((1200, 45)));
    assert_eq!(parse_report("TOKEN: VÀO 7, RA 3"), Some((7, 3)));
    assert_eq!(parse_report("Token: vào 0, ra 0"), Some((0, 0)));
    assert_eq!(parse_report("Token: vào 1,ra 2"), Some((1, 2)));
    assert_eq!(parse_report("Token: vào 1, ra 2, chi phí $ 0.12"), Some((1, 2)));
    assert_eq!(parse_report("Token: vào 1, ra 2, chi phí $1.2,"), Some((1, 2)));
}

#[test]
fn rejects_logs_the_frontend_rejects() {
    for log in [
        "Token: vào1, ra2",
        "Token: vào 1, ra2",
        "Token: vào1, ra 2",
        "Token: vào 1, ra 2, chi phí $",
        "Token: vào 1, ra 2, chi phí",
        "Token: vào 1, ra 2, giá $1",
        "Token: vào 1, ra 2, chi phí $1.2 extra",
        "Token: vào 1, ra 2, chi phí $x",
        "Token vào 1, ra 2",
        "Token: vào 1 ra 2",
        "Token: vào 1, ra 2 (",
        "Token: vào 9007199254740992, ra 1",
        "Read file",
        "",
    ] {
        assert!(parse_report(log).is_none(), "should reject {log:?}");
    }
}

#[test]
fn last_valid_report_wins_and_duplicates_are_not_summed() {
    let logs = vec![
        "Token: vào 10, ra 1".to_owned(),
        "Read file".to_owned(),
        "Token: vào 20, ra 2".to_owned(),
        "Token: vào 30, ra 3".to_owned(),
    ];
    assert_eq!(last_report(&logs), Some((30, 3)));
    let messages: Vec<ChatMessage> = serde_json::from_value(serde_json::json!([
        assistant("m", &["Token: vào 10, ra 1", "Token: vào 20, ra 2"]),
        assistant("m", &["Token: vào 5, ra 5"]),
        {"role": "user", "content": "hi", "logs": ["Token: vào 99, ra 99"]}
    ]))
    .unwrap();
    assert_eq!(chat_totals(&messages).unwrap(), vec![usage("m", 25, 7)]);
}

#[test]
fn totals_keep_zero_and_unknown_models_in_canonical_order() {
    let messages: Vec<ChatMessage> = serde_json::from_value(serde_json::json!([
        assistant("zeta", &["Token: vào 1, ra 1"]),
        assistant("", &["Token: vào 0, ra 0"]),
        assistant("alpha", &["Token: vào 9, ra 9"]),
        assistant("zeta", &["Token: vào 2, ra 2"])
    ]))
    .unwrap();
    assert_eq!(
        chat_totals(&messages).unwrap(),
        vec![usage("", 0, 0), usage("alpha", 9, 9), usage("zeta", 3, 3)],
        "canonical order is the exact model identity, not the total"
    );
}

#[test]
fn record_dedupes_identical_totals_across_restarts() {
    let directory = temp_dir();
    let id = uuid::Uuid::new_v4().to_string();
    let record_chat = chat(&id, vec![assistant("m", &["Token: vào 10, ra 5"])]);
    let first = record(&directory, &record_chat).unwrap().unwrap();
    assert_eq!(first.models, vec![usage("m", 10, 5)]);
    // A fresh call is the restart case: the file, not memory, decides.
    assert!(record(&directory, &record_chat).unwrap().is_none());
    assert_eq!(history(&directory, &id).unwrap().len(), 1);
    cleanup(&directory);
}

#[test]
fn corrected_reports_append_and_timestamps_stay_increasing() {
    let directory = temp_dir();
    let id = uuid::Uuid::new_v4().to_string();
    let first = chat(&id, vec![assistant("m", &["Token: vào 10, ra 5"])]);
    let second = chat(&id, vec![assistant("m", &["Token: vào 10, ra 5", "Token: vào 12, ra 6"])]);
    let one = record(&directory, &first).unwrap().unwrap();
    let two = record(&directory, &second).unwrap().unwrap();
    assert!(two.at > one.at, "a new observation never reuses the previous timestamp");
    let rows = history(&directory, &id).unwrap();
    assert_eq!(rows.len(), 2);
    assert_eq!(rows[1].models, vec![usage("m", 12, 6)]);
    cleanup(&directory);
}

#[test]
fn each_chat_keeps_its_own_file() {
    let directory = temp_dir();
    let first = uuid::Uuid::new_v4().to_string();
    let second = uuid::Uuid::new_v4().to_string();
    record(&directory, &chat(&first, vec![assistant("a", &["Token: vào 1, ra 1"])])).unwrap();
    record(&directory, &chat(&second, vec![assistant("b", &["Token: vào 2, ra 2"])])).unwrap();
    assert_eq!(history(&directory, &first).unwrap()[0].models, vec![usage("a", 1, 1)]);
    assert_eq!(history(&directory, &second).unwrap()[0].models, vec![usage("b", 2, 2)]);
    assert!(history(&directory, &uuid::Uuid::new_v4().to_string()).unwrap().is_empty());
    cleanup(&directory);
}

#[test]
fn latest_points_are_returned_while_the_file_keeps_every_row() {
    let directory = temp_dir();
    let id = uuid::Uuid::new_v4().to_string();
    let mut rows = String::new();
    for index in 0..(MAX_POINTS + 5) {
        rows.push_str(&row(index as u64 + 1, vec![usage("m", index as u64, 0)]));
    }
    let path = write_rows(&directory, &id, &rows);
    let points = history(&directory, &id).unwrap();
    assert_eq!(points.len(), MAX_POINTS);
    assert_eq!(points[0].at, 6);
    assert_eq!(points[MAX_POINTS - 1].at, (MAX_POINTS + 5) as u64);
    assert_eq!(fs::read_to_string(&path).unwrap().lines().count(), MAX_POINTS + 5);
    cleanup(&directory);
}

#[test]
fn corrupt_complete_rows_are_rejected() {
    let directory = temp_dir();
    let id = uuid::Uuid::new_v4().to_string();
    for rows in [
        "not json\n".to_owned(),
        row(1, Vec::new()),
        row(1, vec![usage("m", 1, 1), usage("m", 2, 2)]),
        row(1, vec![ModelUsage { model: "m".into(), input: 1, output: 1, total: 3 }]),
        row(JS_DATE_MAX + 1, vec![usage("m", 1, 1)]),
        format!("{}{}", row(2, vec![usage("m", 1, 1)]), row(2, vec![usage("m", 2, 2)])),
        format!("{}{}", row(3, vec![usage("m", 1, 1)]), row(2, vec![usage("m", 2, 2)])),
    ] {
        write_rows(&directory, &id, &rows);
        assert!(history(&directory, &id).is_err(), "should reject {rows:?}");
    }
    cleanup(&directory);
}

#[test]
fn invalid_ids_are_rejected_without_touching_disk() {
    let directory = temp_dir();
    assert!(history(&directory, "not-a-uuid").is_err());
    assert!(history(&directory, "../escape").is_err());
    let mut record_chat = chat(&uuid::Uuid::new_v4().to_string(), vec![assistant("m", &["Token: vào 1, ra 1"])]);
    record_chat.id = "not-a-uuid".to_owned();
    assert!(record(&directory, &record_chat).is_err());
    assert!(!directory.join("token-usage").exists());
    cleanup(&directory);
}

#[test]
fn partial_tail_is_ignored_on_read_and_repaired_on_write() {
    let directory = temp_dir();
    let id = uuid::Uuid::new_v4().to_string();
    let complete = row(1, vec![usage("m", 1, 1)]);
    let path = write_rows(&directory, &id, &format!("{complete}{{\"at\":2,\"models\":["));
    assert_eq!(history(&directory, &id).unwrap().len(), 1, "an unfinished row is not a row");
    let next = record(&directory, &chat(&id, vec![assistant("m", &["Token: vào 4, ra 4"])]))
        .unwrap()
        .unwrap();
    assert!(next.at > 1);
    let text = fs::read_to_string(&path).unwrap();
    assert_eq!(text.lines().count(), 2, "the unfinished tail is dropped before appending");
    assert_eq!(history(&directory, &id).unwrap().len(), 2);
    cleanup(&directory);
}

#[test]
fn reads_never_write_and_missing_history_stays_empty() {
    let directory = temp_dir();
    let id = uuid::Uuid::new_v4().to_string();
    assert!(history(&directory, &id).unwrap().is_empty());
    assert!(!directory.join("token-usage").exists(), "a read must not create files");
    cleanup(&directory);
}

#[test]
fn remove_is_idempotent_and_never_creates_the_directory() {
    let directory = temp_dir();
    let id = uuid::Uuid::new_v4().to_string();
    remove(&directory, &id).unwrap();
    assert!(!directory.join("token-usage").exists(), "removing a missing history must not create files");
    assert!(remove(&directory, "not-a-uuid").is_err());
    let path = write_rows(&directory, &id, &row(1, vec![usage("m", 1, 1)]));
    remove(&directory, &id).unwrap();
    assert!(!path.exists());
    remove(&directory, &id).unwrap();
    cleanup(&directory);
}

#[test]
fn worker_token_line_appends_the_suffix_and_validates() {
    let line = worker_token_line("Token: vào 10 (cache 2), ra 3", "codex", "gpt-5", 1).unwrap();
    assert_eq!(
        line,
        "Token: vào 10 (cache 2), ra 3\nWorker token: {\"provider_id\":\"codex\",\"model\":\"gpt-5\",\"slot\":1}"
    );
    assert!(is_token_report(&line));
    assert_eq!(
        parse_entry(&line).unwrap().worker,
        Some(WorkerToken { provider_id: "codex".into(), model: "gpt-5".into(), slot: 1 })
    );
    assert_eq!(parse_report(&line), None, "the plain parser keeps the frontend grammar");
    assert!(worker_token_line("Read file", "codex", "gpt-5", 1).is_none());
    assert!(worker_token_line("Token: vào 10, ra 3", "codex", "gpt-5", 0).is_none());
    assert!(worker_token_line("Token: vào 10, ra 3", "codex", "gpt-5", 4).is_none());
    assert!(worker_token_line(&line, "codex", "gpt-5", 1).is_none(), "a suffixed line is not a plain report");
    // Trailing whitespace or a newline on the report still emits exactly one report line and one suffix line.
    for report in ["Token: vào 10, ra 3\n", "Token: vào 10, ra 3  \n", "  Token: vào 10, ra 3  "] {
        let emitted = worker_token_line(report, "codex", "gpt-5", 2).unwrap();
        assert_eq!(
            emitted,
            "Token: vào 10, ra 3\nWorker token: {\"provider_id\":\"codex\",\"model\":\"gpt-5\",\"slot\":2}"
        );
        assert_eq!(emitted.lines().count(), 2, "one report line and one Worker token line");
        assert!(is_token_report(&emitted));
        assert_eq!(parse_entry(&emitted).unwrap().worker.unwrap().slot, 2);
    }
    // The worker identity must have content and keeps its original value.
    assert!(worker_token_line("Token: vào 10, ra 3", "", "gpt-5", 1).is_none());
    assert!(worker_token_line("Token: vào 10, ra 3", "   ", "gpt-5", 1).is_none());
    assert!(worker_token_line("Token: vào 10, ra 3", "codex", "", 1).is_none());
    assert!(worker_token_line("Token: vào 10, ra 3", "codex", "   ", 1).is_none());
    let spaced = worker_token_line("Token: vào 10, ra 3", " codex ", " gpt-5 ", 1).unwrap();
    assert_eq!(
        parse_entry(&spaced).unwrap().worker,
        Some(WorkerToken { provider_id: " codex ".into(), model: " gpt-5 ".into(), slot: 1 }),
        "the original identity values are kept"
    );
}

#[test]
fn worker_token_line_normalizes_newlines_inside_a_plain_report() {
    // The old parser still accepts line breaks inside a plain report.
    assert_eq!(parse_report("Token:\nvào 10, ra 3"), Some((10, 3)));
    let plain = parse_entry("Token:\nvào 10, ra 3").unwrap();
    assert_eq!((plain.input, plain.output, plain.worker), (10, 3, None));
    for report in [
        "Token:\nvào 10, ra 3",
        "Token: vào\n10, ra 3",
        "Token: vào 10,\nra 3",
        "Token: vào 10, ra 3,\nchi phí $0.12",
        "Token:\r\nvào 10, ra 3",
        "Token: vào 10,\rra 3",
        "Token:\nvào 10, ra 3\n",
    ] {
        let emitted = worker_token_line(report, "codex", "gpt-5", 2).unwrap();
        assert_eq!(
            emitted.lines().count(),
            2,
            "one report line and one Worker token line for {report:?}"
        );
        assert_eq!(
            emitted.matches('\n').count(),
            1,
            "exactly one newline separates the report and the suffix for {report:?}"
        );
        let entry = parse_entry(&emitted).unwrap();
        assert_eq!((entry.input, entry.output), (10, 3), "counts survive for {report:?}");
        assert_eq!(
            entry.worker,
            Some(WorkerToken { provider_id: "codex".into(), model: "gpt-5".into(), slot: 2 }),
            "the worker suffix survives for {report:?}"
        );
    }
    let emitted = worker_token_line("Token:\nvào 10, ra 3", "codex", "gpt-5", 2).unwrap();
    assert_eq!(
        emitted,
        "Token: vào 10, ra 3\nWorker token: {\"provider_id\":\"codex\",\"model\":\"gpt-5\",\"slot\":2}"
    );
}

#[test]
fn malformed_worker_suffix_is_not_a_valid_report() {
    let report = "Token: vào 10, ra 2";
    for suffix in [
        "Worker token:",
        "Worker token: not json",
        "Worker token: {}",
        "Worker token: {\"provider_id\":\"p\",\"model\":\"m\"}",
        "Worker token: {\"provider_id\":\"p\",\"model\":\"m\",\"slot\":0}",
        "Worker token: {\"provider_id\":\"p\",\"model\":\"m\",\"slot\":4}",
        "Worker token: {\"provider_id\":\"p\",\"model\":\"m\",\"slot\":\"1\"}",
        "Worker token: {\"provider_id\":\"p\",\"model\":\"m\",\"slot\":1} extra",
        "Worker token: {\"provider_id\":\"p\",\"model\":\"m\",\"slot\":1,\"extra\":true}",
        "Worker token: {\"provider_id\":1,\"model\":\"m\",\"slot\":1}",
        "Worker token: {\"provider_id\":\"\",\"model\":\"m\",\"slot\":1}",
        "Worker token: {\"provider_id\":\"   \",\"model\":\"m\",\"slot\":1}",
        "Worker token: {\"provider_id\":\"p\",\"model\":\"\",\"slot\":1}",
        "Worker token: {\"provider_id\":\"p\",\"model\":\"   \",\"slot\":1}",
        "Worker token: []",
        "Other token: {\"provider_id\":\"p\",\"model\":\"m\",\"slot\":1}",
    ] {
        let line = format!("{report}\n{suffix}");
        assert!(!is_token_report(&line), "should reject {line:?}");
        assert!(parse_entry(&line).is_none(), "should reject {line:?}");
        assert!(parse_report(&line).is_none(), "should reject {line:?}");
    }
    let valid = format!("{report}\nWorker token: {{\"provider_id\":\"p\",\"model\":\"m\",\"slot\":1}}");
    assert!(is_token_report(&valid));
    assert!(parse_entry(&valid).is_some());
    let valid_newline = format!("{valid}\n");
    assert!(is_token_report(&valid_newline), "a trailing newline after the suffix is accepted");
    assert!(parse_entry(&valid_newline).unwrap().worker.is_some());
    let extra = format!("{valid}\nextra");
    assert!(!is_token_report(&extra), "a third line is not part of the format");
}

#[test]
fn old_reports_with_a_trailing_newline_stay_valid() {
    for line in [
        "Token: vào 10, ra 2\n",
        "Token: vào 10, ra 2  \n",
        "Token: vào 10, ra 2\n   ",
        "Token: vào 10, ra 2, chi phí $1.2\n",
    ] {
        assert!(is_token_report(line), "should accept {line:?}");
        assert_eq!(parse_entry(line).unwrap().worker, None, "should be a plain report: {line:?}");
        assert!(parse_report(line).is_some(), "parse_report accepts it too: {line:?}");
    }
    let messages: Vec<ChatMessage> = serde_json::from_value(serde_json::json!([
        assistant("m", &["Token: vào 10, ra 2\n"]),
    ]))
    .unwrap();
    assert_eq!(chat_totals(&messages).unwrap(), vec![usage("m", 10, 2)]);
}

#[test]
fn worker_reports_count_once_under_their_own_model() {
    let lead_worker_one = worker_token_line("Token: vào 20, ra 2", "codex", "worker-model", 1).unwrap();
    let lead_worker_two = worker_token_line("Token: vào 30, ra 3", "codex", "worker-model", 2).unwrap();
    let checker_worker_one = worker_token_line("Token: vào 50, ra 5", "claude", "checker-worker-model", 1).unwrap();
    let checker_worker_two = worker_token_line("Token: vào 60, ra 6", "claude", "checker-worker-model", 3).unwrap();
    let messages: Vec<ChatMessage> = serde_json::from_value(serde_json::json!([
        assistant("lead-model", &[
            "Token: vào 10, ra 1",
            lead_worker_one.as_str(),
            "Token: vào 40, ra 4",
            lead_worker_two.as_str(),
        ]),
        assistant("checker-model", &[
            checker_worker_one.as_str(),
            checker_worker_two.as_str(),
        ]),
    ]))
    .unwrap();
    assert_eq!(
        chat_totals(&messages).unwrap(),
        vec![
            usage("checker-worker-model", 110, 11),
            usage("lead-model", 40, 4),
            usage("worker-model", 50, 5),
        ],
        "two worker reports in one Lead or Checker message are both counted under their suffix model"
    );
}

#[test]
fn two_workers_with_the_same_source_and_model_are_both_counted() {
    let first = worker_token_line("Token: vào 11, ra 1", "codex", "same-model", 1).unwrap();
    let second = worker_token_line("Token: vào 22, ra 2", "codex", "same-model", 2).unwrap();
    let messages: Vec<ChatMessage> = serde_json::from_value(serde_json::json!([
        assistant("lead", &[first.as_str(), second.as_str()]),
    ]))
    .unwrap();
    assert_eq!(chat_totals(&messages).unwrap(), vec![usage("same-model", 33, 3)]);
}

#[test]
fn interleaved_worker_and_old_reports_do_not_double_count() {
    let worker = worker_token_line("Token: vào 20, ra 2", "codex", "worker-model", 1).unwrap();
    let messages: Vec<ChatMessage> = serde_json::from_value(serde_json::json!([
        assistant("lead", &[
            "Token: vào 10, ra 1",
            worker.as_str(),
            "Token: vào 30, ra 3",
        ]),
    ]))
    .unwrap();
    assert_eq!(
        chat_totals(&messages).unwrap(),
        vec![usage("lead", 30, 3), usage("worker-model", 20, 2)],
        "the last plain report counts under the message model, the worker report once under its own"
    );
}

#[test]
fn a_worker_report_is_not_also_the_message_report() {
    let worker = worker_token_line("Token: vào 20, ra 2", "codex", "worker-model", 1).unwrap();
    let messages: Vec<ChatMessage> = serde_json::from_value(serde_json::json!([
        assistant("lead", &["Token: vào 10, ra 1", worker.as_str()]),
    ]))
    .unwrap();
    assert_eq!(
        chat_totals(&messages).unwrap(),
        vec![usage("lead", 10, 1), usage("worker-model", 20, 2)],
        "a worker-tagged last line is not counted again under the message model"
    );
}

#[test]
fn malformed_worker_suffix_is_ignored_by_totals() {
    let messages: Vec<ChatMessage> = serde_json::from_value(serde_json::json!([
        assistant("lead", &[
            "Token: vào 10, ra 1",
            "Token: vào 20, ra 2\nWorker token: {\"provider_id\":\"p\",\"model\":\"m\",\"slot\":4}",
        ]),
    ]))
    .unwrap();
    assert_eq!(chat_totals(&messages).unwrap(), vec![usage("lead", 10, 1)]);
}

#[test]
fn worker_totals_keep_safe_integer_checks() {
    let first = worker_token_line(&format!("Token: vào {JS_SAFE_MAX}, ra 0"), "codex", "m", 1).unwrap();
    let second = worker_token_line("Token: vào 1, ra 0", "codex", "m", 2).unwrap();
    let messages: Vec<ChatMessage> = serde_json::from_value(serde_json::json!([
        assistant("lead", &[first.as_str(), second.as_str()]),
    ]))
    .unwrap();
    assert!(chat_totals(&messages).is_err(), "totals beyond the safe integer range are rejected");
    let too_big = format!(
        "Token: vào {}, ra 0\nWorker token: {{\"provider_id\":\"p\",\"model\":\"m\",\"slot\":1}}",
        JS_SAFE_MAX + 1
    );
    assert!(!is_token_report(&too_big), "a worker report beyond the safe integer range is rejected");
}

#[test]
fn last_report_skips_worker_tagged_lines() {
    let worker = worker_token_line("Token: vào 20, ra 2", "codex", "m", 1).unwrap();
    let logs = vec!["Token: vào 10, ra 1".to_owned(), worker];
    assert_eq!(last_report(&logs), Some((10, 1)));
}

#[test]
fn message_reports_combine_worker_and_plain_reports() {
    let worker = worker_token_line("Token: vào 20, ra 2", "codex", "m", 1).unwrap();
    let logs = vec![
        "Token: vào 10, ra 1".to_owned(),
        worker,
        "Token: vào 30, ra 3".to_owned(),
    ];
    assert_eq!(
        message_reports(&logs, "lead"),
        vec![("m".to_owned(), 20, 2), ("lead".to_owned(), 30, 3)]
    );
}

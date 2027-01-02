use super::history::{drop_unanswered_calls, trim_history, KEEP_HISTORY_CHARS};
use super::prompt::strip_dsml;
use super::usage::Usage;
use serde_json::json;

#[test]
fn a_stop_between_tool_calls_and_results_leaves_no_dangling_call() {
    let call = |id: &str| json!({"id":id,"function":{"name":"read_file"}});
    let mut cut = vec![json!({"role":"user","content":"a"}), json!({"role":"assistant","tool_calls":[call("1"), call("2")]}), json!({"role":"tool","tool_call_id":"1","content":"x"})];
    drop_unanswered_calls(&mut cut);
    assert_eq!(cut.len(), 1);
    let mut whole = vec![json!({"role":"user","content":"a"}), json!({"role":"assistant","tool_calls":[call("1")]}), json!({"role":"tool","tool_call_id":"1","content":"x"})];
    drop_unanswered_calls(&mut whole);
    assert_eq!(whole.len(), 3);
}

#[test]
fn history_is_trimmed_from_the_front_and_starts_at_a_user_message() {
    let small = vec![json!({"role":"user","content":"a"}), json!({"role":"assistant","content":"b"})];
    assert_eq!(trim_history(&small, KEEP_HISTORY_CHARS), small);
    let big = "x".repeat(KEEP_HISTORY_CHARS / 2);
    let long = vec![json!({"role":"user","content":"old"}), json!({"role":"assistant","content":big}), json!({"role":"tool","content":big}), json!({"role":"user","content":"new"}), json!({"role":"assistant","content":"ok"})];
    let kept = trim_history(&long, KEEP_HISTORY_CHARS);
    assert_eq!(kept[0]["content"], "new");
    assert_eq!(kept.len(), 2);
}

#[test]
fn leaked_tool_markup_is_not_an_answer() {
    assert_eq!(strip_dsml("Done.\n<｜DSML｜function_calls>x"), "Done.");
    assert_eq!(strip_dsml("<｜DSML｜function_calls>x"), "");
    assert_eq!(strip_dsml("  plain  "), "plain");
}

#[test]
fn token_usage_is_summed_and_logged_only_when_there_is_any() {
    let mut usage = Usage::default();
    assert_eq!(usage.line(), None);
    usage.add(&json!({"prompt_tokens":10,"completion_tokens":5,"prompt_tokens_details":{"cached_tokens":4}}));
    assert_eq!(usage.line(), Some("Token: vào 10 (cache 4), ra 5 (suy luận 0)".into()));
}

#[test]
fn system_rules_go_into_system_prompt_leaving_task_clean() {
    use crate::providers::ProviderRequest;
    let request = ProviderRequest {
        provider: Default::default(),
        model: "deepseek-chat".into(),
        folder: ".".into(),
        permission: crate::chat::Permission::Write,
        effort: Default::default(),
        messages: vec![serde_json::from_value(json!({"role":"user","content":"sửa lỗi A"})).unwrap()],
        system_rules: vec!["rule X".into(), "rule Y".into()],
        session_id: None,
        mutis: Default::default(),
        mcp: Vec::new(),
        write_scope: Vec::new(),
        checker_session_id: None,
    };
    let system = super::prompt::system_prompt(&request, true);
    assert!(system.contains("rule X\n\nrule Y"));
    let messages = super::prompt::build_messages(
        &request,
        std::path::Path::new("."),
        "sửa lỗi A",
        vec![("a.rs".into(), "fn main() {}".into())],
        system,
    )
    .unwrap();
    assert_eq!(messages[0]["role"], "system");
    assert!(messages[0]["content"].as_str().unwrap().contains("rule X\n\nrule Y"));
    let user_prompt = messages[1]["content"].as_str().unwrap();
    assert!(user_prompt.contains("Task:\nsửa lỗi A\n"));
    assert!(!user_prompt.contains("rule X"));
}

/// A reply that is cut off must be asked for again, not end the task, and the second call must not use up a step.
#[tokio::test]
async fn a_lost_reply_body_is_asked_for_again() {
    use crate::providers::{Provider, ProviderRequest};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let piece = |text: &str, finish: Option<&str>| format!("data: {}\n\n", json!({"choices":[{"delta":{"content":text},"finish_reason":finish}]}));
        // First answer: one piece of text, then the connection drops. Second: the whole stream.
        for body in [piece("xo", None), piece("xong", Some("stop")) + "data: [DONE]\n\n"] {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut chunk = [0; 4096];
            // Read the whole request first, or closing would reset the connection.
            loop {
                let n = socket.read(&mut chunk).await.unwrap();
                request.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&request).into_owned();
                let Some((head, sent)) = text.split_once("\r\n\r\n") else { continue };
                let expected = head.to_ascii_lowercase().split("content-length: ").nth(1).and_then(|v| v.lines().next()?.parse::<usize>().ok()).unwrap_or(0);
                if sent.len() >= expected || n == 0 { break; }
            }
            let reply = format!("HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n{body}");
            socket.write_all(reply.as_bytes()).await.unwrap();
        }
    });

    let request = ProviderRequest {
        provider: serde_json::from_value(json!({"id":"t","name":"t","kind":"openai_compat","base_url":base,"api_key":"k"})).unwrap(),
        model: "m".into(),
        folder: std::env::temp_dir().to_string_lossy().into_owned(),
        permission: crate::chat::Permission::Read,
        effort: Default::default(),
        messages: vec![serde_json::from_value(json!({"role":"user","content":"hi"})).unwrap()],
        system_rules: Vec::new(),
        session_id: None,
        mutis: Default::default(),
        mcp: Vec::new(),
        write_scope: Vec::new(),
        checker_session_id: None,
    };
    let (sender, mut receiver) = tokio::sync::mpsc::channel(64);
    super::DeepSeekAgentProvider.run(request, sender, Default::default()).await.expect("second reply is used");
    let mut seen = String::new();
    while let Some(event) = receiver.recv().await {
        seen.push_str(event.data["text"].as_str().unwrap_or(""));
        seen.push('\n');
    }
    assert!(seen.contains("gửi lại (1/2)") && seen.contains("xong"), "{seen}");
    assert!(seen.contains("Bước 1/") && !seen.contains("Bước 2/"), "asking again must not use up a step: {seen}");
}

mod compaction_tests {
    use super::super::history::{compacted, history_cap, keep_recent_chars, needs_compaction, split_for_compaction, transcript, KEEP_HISTORY_CHARS};
    use serde_json::{json, Value};

    fn turns(count: usize, chars: usize) -> Vec<Value> {
        (0..count)
            .flat_map(|i| {
                [
                    json!({"role":"user","content":format!("việc {i}")}),
                    json!({"role":"assistant","content":null,"tool_calls":[{"id":format!("c{i}"),"type":"function","function":{"name":"read_file","arguments":"{\"path\":\"a.rs\"}"}}]}),
                    json!({"role":"tool","tool_call_id":format!("c{i}"),"content":"x".repeat(chars)}),
                    json!({"role":"assistant","content":format!("xong {i}")}),
                ]
            })
            .collect()
    }

    #[test]
    fn the_measured_token_size_decides_and_zero_turns_it_off() {
        let history = turns(2, 100);
        assert!(needs_compaction(&history, Some(400_000), 400_000));
        assert!(!needs_compaction(&history, Some(399_999), 400_000), "a small estimate would say yes, the measure says no");
        assert!(!needs_compaction(&history, Some(900_000), 0), "budget 0 never compacts");
        assert!(!needs_compaction(&history, None, 400_000), "a small unmeasured session is left alone");
    }

    #[test]
    fn an_unmeasured_session_is_estimated_from_its_text() {
        let big = turns(40, 4_000);
        assert!(needs_compaction(&big, None, 20_000));
        assert!(!needs_compaction(&big, None, 400_000));
    }

    #[test]
    fn the_hard_cap_sits_above_the_budget() {
        assert!(history_cap(400_000) >= 2_400_000);
        assert_eq!(history_cap(0), KEEP_HISTORY_CHARS);
        assert_eq!(keep_recent_chars(400_000), 120_000);
    }

    #[test]
    fn compaction_splits_at_a_user_message_and_keeps_the_newest_part() {
        let history = turns(40, 4_000);
        let (older, recent) = split_for_compaction(&history, 20_000).expect("older than the kept part");
        assert!(!older.is_empty() && !recent.is_empty());
        assert_eq!(recent[0]["role"], "user", "a tool result must keep its call");
        assert_eq!(older.len() + recent.len(), history.len());
        assert_eq!(recent.last(), history.last(), "the newest message stays word for word");
        assert!(recent.iter().map(|m| m.to_string().len()).sum::<usize>() <= keep_recent_chars(20_000) + 4_500);
        assert!(split_for_compaction(&turns(2, 500), 20_000).is_none(), "all recent: nothing to summarise");
    }

    #[test]
    fn a_newest_turn_bigger_than_the_kept_size_is_summarised_with_the_rest() {
        let mut history = turns(3, 100);
        history.extend(turns(1, 50_000));
        let (older, recent) = split_for_compaction(&history, 20_000).expect("everything can be summarised");
        assert_eq!(older.len(), 16);
        assert!(recent.is_empty(), "the huge turn does not stay verbatim");
    }

    #[test]
    fn the_summary_text_cuts_tool_results_and_the_compacted_history_alternates_roles() {
        let text = transcript(&turns(1, 50_000));
        assert!(text.contains("user: việc 0") && text.contains("[gọi read_file") && text.len() < 3_000, "{}", text.len());
        let history = compacted("tóm tắt", &turns(1, 10));
        assert_eq!(history[0]["role"], "user");
        assert_eq!(history[1]["role"], "assistant");
        assert_eq!(history[2]["role"], "user");
        assert!(history[0]["content"].as_str().unwrap().contains("tóm tắt"));
    }
}

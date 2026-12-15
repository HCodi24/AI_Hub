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
    assert_eq!(trim_history(&small), small);
    let big = "x".repeat(KEEP_HISTORY_CHARS / 2);
    let long = vec![json!({"role":"user","content":"old"}), json!({"role":"assistant","content":big}), json!({"role":"tool","content":big}), json!({"role":"user","content":"new"}), json!({"role":"assistant","content":"ok"})];
    let kept = trim_history(&long);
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

/// A reply whose body is cut off must be asked for again, not end the task.
#[tokio::test]
async fn a_lost_reply_body_is_asked_for_again() {
    use crate::providers::{Provider, ProviderRequest};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let base = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        let good = r#"{"choices":[{"message":{"content":"xong"},"finish_reason":"stop"}]}"#;
        // First answer: promises 500 bytes, sends 5 and hangs up. Second: whole.
        for (length, body) in [(500, "{\"cho"), (good.len(), good)] {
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
            let reply = format!("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{body}");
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
}

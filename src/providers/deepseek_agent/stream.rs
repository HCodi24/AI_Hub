//! One chat/completions call read as a stream. A reply that stops arriving is noticed after `Waits::idle` of silence
//! instead of after a whole-request timeout, and the pieces are put back together as the single JSON the agent loop reads.
use crate::config::MutisConfig;
use crate::providers::{error_chain, ProviderEvent};
use anyhow::{bail, Result};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::time::Duration;
use tokio::sync::mpsc;
use tokio::time::Instant;
use tokio_util::sync::CancellationToken;

/// How long each phase of a call may stay silent. Keep-alive comments do not count: only real reply data is progress.
#[derive(Clone, Copy)]
pub(super) struct Waits {
    /// From sending to the first piece of the reply: the model reads the whole context before it writes anything.
    pub first: Duration,
    /// Between two pieces once the reply has started. Thinking streams too, so a long think is not silence.
    pub idle: Duration,
    /// Safety net for the whole call, however steadily data keeps coming.
    pub total: Duration,
    /// Thinking with nothing said or called yet is cut off past this many characters: a model that loops in its thinking
    /// otherwise runs until the host's output cap (seen: 420 000 tokens, 23 minutes, for one reply).
    pub thinking_chars: usize,
}

impl Waits {
    pub(super) const AGENT: Self = Self { first: Duration::from_secs(240), idle: Duration::from_secs(90), total: Duration::from_secs(1800), thinking_chars: 80_000 };
}

/// No overall request timeout: a long reply is fine as long as it keeps arriving (`Waits` watches that).
pub(super) fn client() -> Result<reqwest::Client> {
    Ok(reqwest::Client::builder().connect_timeout(Duration::from_secs(30)).build()?)
}

pub(super) enum Reply {
    /// The whole reply, shaped like a non-streaming response (`choices[0].message`, `finish_reason`, `usage`).
    Done(Value),
    /// The API refused the call: HTTP status and body text.
    Refused(reqwest::StatusCode, String),
    /// Nothing more arrived or the stream broke: worth asking again. `ran_long` is set when only the total limit ended it.
    Lost { ran_long: bool, why: String },
}

/// Sends `body` as a streaming request and reads the reply. `Err` is final (cancelled, or the request could not be sent).
#[allow(clippy::too_many_arguments)]
pub(super) async fn call(
    client: &reqwest::Client,
    url: &str,
    api_key: &str,
    body: &Value,
    mutis: &MutisConfig,
    events: &mpsc::Sender<ProviderEvent>,
    cancel: &CancellationToken,
    waits: Waits,
) -> Result<Reply> {
    let mut body = body.clone();
    body["stream"] = json!(true);
    // Without this the final chunk carries no token counts, and the compaction size would stay unknown.
    body["stream_options"] = json!({"include_usage": true});
    let headers = vec![("Authorization".to_owned(), format!("Bearer {api_key}"))];
    let sent = tokio::time::timeout(waits.first, crate::providers::send_with_retry(client, url, headers, &body, mutis, events, cancel)).await;
    let response = match sent {
        Ok(result) => result?,
        Err(_) => return Ok(Reply::Lost { ran_long: false, why: format!("API không trả lời sau {}s", waits.first.as_secs()) }),
    };
    if !response.status().is_success() {
        let status = response.status();
        let text = tokio::time::timeout(Duration::from_secs(30), response.text()).await.ok().and_then(Result::ok).unwrap_or_default();
        return Ok(Reply::Refused(status, text));
    }
    read(response, waits, cancel).await
}

async fn read(mut response: reqwest::Response, waits: Waits, cancel: &CancellationToken) -> Result<Reply> {
    let started = Instant::now();
    let mut quiet_since = started;
    let mut began = false;
    let mut finished = false;
    let mut buffer = Vec::new();
    let mut assembly = Assembly::default();
    while !finished {
        let silence = quiet_since + if began { waits.idle } else { waits.first };
        let limit = started + waits.total;
        let (deadline, ran_long) = if limit < silence { (limit, true) } else { (silence, false) };
        let piece = tokio::select! {
            _ = cancel.cancelled() => bail!("Đã dừng"),
            _ = tokio::time::sleep_until(deadline) => {
                let why = if ran_long { format!("quá {}s mà chưa xong", waits.total.as_secs()) } else if began { format!("im lặng {}s giữa chừng", waits.idle.as_secs()) } else { format!("chưa có dữ liệu sau {}s", waits.first.as_secs()) };
                return Ok(Reply::Lost { ran_long, why });
            }
            piece = response.chunk() => piece,
        };
        match piece {
            Ok(Some(bytes)) => buffer.extend_from_slice(&bytes),
            Ok(None) => break,
            Err(error) => return Ok(Reply::Lost { ran_long: false, why: error_chain(&error) }),
        }
        for line in take_lines(&mut buffer) {
            let Some(data) = line.strip_prefix("data:").map(str::trim) else { continue };
            if data == "[DONE]" {
                finished = true;
                continue;
            }
            let Ok(chunk) = serde_json::from_str::<Value>(data) else { continue };
            if let Some(message) = chunk["error"]["message"].as_str().or(chunk["error"].as_str()) {
                return Ok(Reply::Lost { ran_long: false, why: format!("API báo lỗi giữa luồng: {message}") });
            }
            if assembly.push(&chunk) {
                began = true;
                quiet_since = Instant::now();
                // Dropping the response ends the call at the host, so the rest of the loop is neither waited for nor paid for.
                if assembly.is_runaway(waits.thinking_chars) {
                    return Ok(Reply::Lost { ran_long: true, why: format!("suy nghĩ quá dài ({} ký tự) mà chưa trả lời hay gọi công cụ", assembly.reasoning.chars().count()) });
                }
            }
        }
    }
    // A stream that just ends, with neither a finish reason nor [DONE], was cut off.
    if !finished && assembly.finish.is_none() {
        return Ok(Reply::Lost { ran_long: false, why: "luồng phản hồi bị ngắt giữa chừng".to_owned() });
    }
    Ok(Reply::Done(assembly.into_value()))
}

/// The complete lines in `buffer` (removed from it); a partial last line stays for the next chunk of bytes.
fn take_lines(buffer: &mut Vec<u8>) -> Vec<String> {
    let mut lines = Vec::new();
    while let Some(end) = buffer.iter().position(|byte| *byte == b'\n') {
        let raw: Vec<u8> = buffer.drain(..=end).collect();
        lines.push(String::from_utf8_lossy(&raw).trim_end_matches(['\r', '\n']).to_owned());
    }
    lines
}

/// The pieces of one reply, put back together.
#[derive(Default)]
struct Assembly {
    content: String,
    reasoning: String,
    /// By the call's index: id, name, arguments.
    calls: BTreeMap<u64, [String; 3]>,
    last_call: u64,
    finish: Option<String>,
    usage: Value,
}

impl Assembly {
    /// Adds one stream chunk; true when it carried reply data (text, thinking, a tool call, the end or the counts).
    fn push(&mut self, chunk: &Value) -> bool {
        let mut progress = false;
        if chunk["usage"].is_object() {
            self.usage = chunk["usage"].clone();
            progress = true;
        }
        let choice = &chunk["choices"][0];
        if let Some(reason) = choice["finish_reason"].as_str() {
            self.finish = Some(reason.to_owned());
            progress = true;
        }
        let delta = &choice["delta"];
        if let Some(text) = delta["content"].as_str().filter(|text| !text.is_empty()) {
            self.content.push_str(text);
            progress = true;
        }
        if let Some(text) = delta["reasoning_content"].as_str().filter(|text| !text.is_empty()) {
            self.reasoning.push_str(text);
            progress = true;
        }
        for call in delta["tool_calls"].as_array().into_iter().flatten() {
            let id = call["id"].as_str().unwrap_or_default();
            // A host that leaves the index out starts a new call with an id and continues the last one without.
            let index = call["index"].as_u64().unwrap_or(if id.is_empty() { self.last_call } else { self.calls.len() as u64 });
            self.last_call = index;
            let entry = self.calls.entry(index).or_default();
            if !id.is_empty() {
                entry[0] = id.to_owned();
            }
            if let Some(name) = call["function"]["name"].as_str().filter(|_| entry[1].is_empty()) {
                entry[1] = name.to_owned();
            }
            if let Some(arguments) = call["function"]["arguments"].as_str() {
                entry[2].push_str(arguments);
            }
            progress = true;
        }
        progress
    }

    /// Thinking past `limit` characters while no answer text and no tool call has started.
    fn is_runaway(&self, limit: usize) -> bool {
        self.content.is_empty() && self.calls.is_empty() && self.reasoning.len() > limit
    }

    fn into_value(self) -> Value {
        let mut message = json!({"role":"assistant","content":if self.content.is_empty() { Value::Null } else { json!(self.content) }});
        if !self.reasoning.is_empty() {
            message["reasoning_content"] = json!(self.reasoning);
        }
        if !self.calls.is_empty() {
            let calls: Vec<Value> = self
                .calls
                .into_values()
                // A tool without arguments is streamed as an empty string; the loop reads it as JSON.
                .map(|[id, name, arguments]| json!({"id":id,"type":"function","function":{"name":name,"arguments":if arguments.is_empty() { "{}".to_owned() } else { arguments }}}))
                .collect();
            message["tool_calls"] = json!(calls);
        }
        json!({"choices":[{"message":message,"finish_reason":self.finish.map_or(Value::Null, Value::from)}],"usage":self.usage})
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    fn data(value: Value) -> String {
        format!("data: {value}\n\n")
    }

    fn text(piece: &str) -> String {
        data(json!({"choices":[{"delta":{"content":piece},"finish_reason":null}]}))
    }

    fn end() -> String {
        data(json!({"choices":[{"delta":{},"finish_reason":"stop"}]})) + &data(json!({"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":2}})) + "data: [DONE]\n\n"
    }

    /// A one-shot HTTP server: sends each (delay in ms, bytes) in turn, then closes the connection, or keeps it open when `hold`.
    async fn serve(parts: Vec<(u64, String)>, hold: bool) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        tokio::spawn(async move {
            let (mut socket, _) = listener.accept().await.unwrap();
            let mut request = Vec::new();
            let mut chunk = [0u8; 4096];
            // The whole request must be read, or closing the socket resets the connection under the client.
            loop {
                let n = socket.read(&mut chunk).await.unwrap_or(0);
                request.extend_from_slice(&chunk[..n]);
                let text = String::from_utf8_lossy(&request).to_lowercase();
                if n == 0 {
                    break;
                }
                if let Some(head_end) = text.find("\r\n\r\n") {
                    let length = text.split("content-length:").nth(1).and_then(|rest| rest.split("\r\n").next()).and_then(|v| v.trim().parse::<usize>().ok()).unwrap_or(0);
                    if request.len() >= head_end + 4 + length {
                        break;
                    }
                }
            }
            socket.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nConnection: close\r\n\r\n").await.unwrap();
            for (delay, bytes) in parts {
                tokio::time::sleep(Duration::from_millis(delay)).await;
                if socket.write_all(bytes.as_bytes()).await.is_err() {
                    return;
                }
                let _ = socket.flush().await;
            }
            if hold {
                tokio::time::sleep(Duration::from_secs(30)).await;
            }
        });
        url
    }

    fn waits(first: u64, idle: u64, total: u64) -> Waits {
        Waits { first: Duration::from_millis(first), idle: Duration::from_millis(idle), total: Duration::from_millis(total), thinking_chars: 100 }
    }

    async fn run(url: String, waits: Waits) -> Result<Reply> {
        let response = reqwest::Client::new().post(url).body("{}").send().await.unwrap();
        read(response, waits, &CancellationToken::new()).await
    }

    fn lost(reply: Reply) -> (bool, String) {
        match reply {
            Reply::Lost { ran_long, why } => (ran_long, why),
            Reply::Done(_) => panic!("expected a lost reply, got a finished one"),
            Reply::Refused(..) => panic!("expected a lost reply, got a refusal"),
        }
    }

    #[test]
    fn lines_split_across_chunks_and_crlf_are_put_together() {
        let mut buffer = b"data: {\"a\":1}\r\n\r\ndata: {\"b\"".to_vec();
        assert_eq!(take_lines(&mut buffer), vec!["data: {\"a\":1}", ""]);
        buffer.extend_from_slice(b":2}\n");
        assert_eq!(take_lines(&mut buffer), vec!["data: {\"b\":2}"]);
        assert!(buffer.is_empty());
    }

    #[test]
    fn text_thinking_tool_calls_and_usage_become_one_response() {
        let mut assembly = Assembly::default();
        assert!(!assembly.push(&json!({"choices":[{"delta":{"role":"assistant","content":""}}]})), "an empty first chunk is not progress");
        assert!(assembly.push(&json!({"choices":[{"delta":{"reasoning_content":"hm"}}]})));
        assert!(assembly.push(&json!({"choices":[{"delta":{"content":"Doing "}}]})));
        assert!(assembly.push(&json!({"choices":[{"delta":{"content":"it"}}]})));
        assert!(assembly.push(&json!({"choices":[{"delta":{"tool_calls":[{"index":0,"id":"c1","function":{"name":"read_file","arguments":"{\"pa"}}]}}]})));
        assert!(assembly.push(&json!({"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\":\"a.rs\"}"}}]}}]})));
        assert!(assembly.push(&json!({"choices":[{"delta":{"tool_calls":[{"index":1,"id":"c2","function":{"name":"list_dir","arguments":""}}]}}]})));
        assert!(assembly.push(&json!({"choices":[{"delta":{},"finish_reason":"tool_calls"}]})));
        assert!(assembly.push(&json!({"choices":[],"usage":{"prompt_tokens":100,"completion_tokens":7,"prompt_cache_hit_tokens":64}})));
        let value = assembly.into_value();
        let message = &value["choices"][0]["message"];
        assert_eq!(message["content"], "Doing it");
        assert_eq!(message["reasoning_content"], "hm");
        assert_eq!(message["tool_calls"][0]["id"], "c1");
        assert_eq!(message["tool_calls"][0]["function"]["name"], "read_file");
        assert_eq!(message["tool_calls"][0]["function"]["arguments"], "{\"path\":\"a.rs\"}");
        assert_eq!(message["tool_calls"][1]["function"]["arguments"], "{}", "a tool without arguments reads as an empty object");
        assert_eq!(value["choices"][0]["finish_reason"], "tool_calls");
        assert_eq!(value["usage"]["prompt_tokens"], 100);
        assert_eq!(value["usage"]["prompt_cache_hit_tokens"], 64);
    }

    #[test]
    fn calls_without_an_index_are_told_apart_by_their_id() {
        let mut assembly = Assembly::default();
        assembly.push(&json!({"choices":[{"delta":{"tool_calls":[{"id":"a","function":{"name":"one","arguments":"{"}}]}}]}));
        assembly.push(&json!({"choices":[{"delta":{"tool_calls":[{"function":{"arguments":"}"}}]}}]}));
        assembly.push(&json!({"choices":[{"delta":{"tool_calls":[{"id":"b","function":{"name":"two","arguments":"{}"}}]}}]}));
        let value = assembly.into_value();
        let calls = value["choices"][0]["message"]["tool_calls"].as_array().unwrap();
        assert_eq!(calls.len(), 2);
        assert_eq!(calls[0]["function"]["arguments"], "{}");
        assert_eq!(calls[1]["function"]["name"], "two");
    }

    #[test]
    fn a_reply_without_text_has_null_content_and_no_reasoning_field() {
        let value = Assembly::default().into_value();
        assert!(value["choices"][0]["message"]["content"].is_null());
        assert!(value["choices"][0]["message"].get("reasoning_content").is_none());
    }

    #[tokio::test]
    async fn a_finished_stream_is_read_whole() {
        let url = serve(vec![(0, text("Xin ")), (20, text("chào")), (20, end())], false).await;
        let Reply::Done(value) = run(url, waits(2000, 2000, 5000)).await.unwrap() else { panic!("not finished") };
        assert_eq!(value["choices"][0]["message"]["content"], "Xin chào");
        assert_eq!(value["usage"]["prompt_tokens"], 10);
    }

    #[tokio::test]
    async fn a_stream_that_stalls_after_starting_is_lost_after_the_idle_time_not_the_total() {
        let url = serve(vec![(0, text("a"))], true).await;
        let started = std::time::Instant::now();
        let (ran_long, why) = lost(run(url, waits(5000, 300, 20_000)).await.unwrap());
        assert!(started.elapsed() < Duration::from_secs(3), "noticed after {:?}", started.elapsed());
        assert!(!ran_long);
        assert!(why.contains("im lặng"), "{why}");
    }

    #[tokio::test]
    async fn keep_alive_comments_are_not_progress() {
        let beats: Vec<(u64, String)> = (0..40).map(|_| (50, ": keep-alive\n\n".to_owned())).collect();
        let url = serve(beats, true).await;
        let started = std::time::Instant::now();
        let (_, why) = lost(run(url, waits(400, 5000, 20_000)).await.unwrap());
        assert!(started.elapsed() < Duration::from_secs(3), "noticed after {:?}", started.elapsed());
        assert!(why.contains("chưa có dữ liệu"), "{why}");
    }

    #[tokio::test]
    async fn a_slow_but_steady_stream_is_not_cut() {
        // 8 pieces 120 ms apart take longer than the idle time in all, but no gap between two pieces does.
        let mut parts: Vec<(u64, String)> = (0..8).map(|_| (120, text("x"))).collect();
        parts.push((120, end()));
        let url = serve(parts, false).await;
        let Reply::Done(value) = run(url, waits(2000, 400, 10_000)).await.unwrap() else { panic!("cut off") };
        assert_eq!(value["choices"][0]["message"]["content"], "xxxxxxxx");
    }

    #[tokio::test]
    async fn the_total_limit_ends_a_stream_that_never_stops() {
        let parts: Vec<(u64, String)> = (0..100).map(|_| (50, text("x"))).collect();
        let url = serve(parts, true).await;
        let (ran_long, why) = lost(run(url, waits(2000, 2000, 400)).await.unwrap());
        assert!(ran_long);
        assert!(why.contains("quá"), "{why}");
    }

    fn thought(piece: &str) -> String {
        data(json!({"choices":[{"delta":{"reasoning_content":piece},"finish_reason":null}]}))
    }

    #[tokio::test]
    async fn thinking_that_never_turns_into_an_answer_is_cut_off_and_flagged_as_too_long() {
        let parts: Vec<(u64, String)> = (0..100).map(|_| (10, thought(&"x".repeat(40)))).collect();
        let url = serve(parts, true).await;
        let started = std::time::Instant::now();
        let (ran_long, why) = lost(run(url, waits(5000, 5000, 20_000)).await.unwrap());
        assert!(started.elapsed() < Duration::from_secs(2), "noticed after {:?}", started.elapsed());
        assert!(ran_long, "so the next try thinks less");
        assert!(why.contains("suy nghĩ quá dài"), "{why}");
    }

    #[tokio::test]
    async fn long_thinking_is_fine_once_an_answer_has_started() {
        let url = serve(vec![(0, thought(&"x".repeat(60))), (0, text("xong")), (0, thought(&"x".repeat(200))), (0, end())], false).await;
        let Reply::Done(value) = run(url, waits(2000, 2000, 5000)).await.unwrap() else { panic!("cut off") };
        assert_eq!(value["choices"][0]["message"]["content"], "xong");
    }

    #[tokio::test]
    async fn a_stream_cut_off_before_its_end_is_lost() {
        let url = serve(vec![(0, text("half"))], false).await;
        let (_, why) = lost(run(url, waits(2000, 2000, 5000)).await.unwrap());
        assert!(why.contains("ngắt"), "{why}");
    }

    #[tokio::test]
    async fn an_error_object_inside_the_stream_is_lost_with_its_message() {
        let url = serve(vec![(0, data(json!({"error":{"message":"overloaded"}})))], false).await;
        let (_, why) = lost(run(url, waits(2000, 2000, 5000)).await.unwrap());
        assert!(why.contains("overloaded"), "{why}");
    }

    #[tokio::test]
    async fn cancelling_stops_the_read() {
        let url = serve(vec![(0, text("a"))], true).await;
        let response = reqwest::Client::new().post(url).body("{}").send().await.unwrap();
        let cancel = CancellationToken::new();
        let stopper = cancel.clone();
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_millis(100)).await;
            stopper.cancel();
        });
        assert!(read(response, waits(5000, 5000, 20_000), &cancel).await.is_err());
    }

    /// (base URL, key) of the configured DeepSeek provider, read without writing the config; the key is never printed.
    fn live_provider() -> (String, String) {
        let path = crate::config::config_file_path().unwrap();
        let config: Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let provider = config["providers"].as_array().unwrap().iter().find(|p| std::env::var("LIVE_PROVIDER_ID").map_or(true, |id| p["id"] == id.as_str()) && p["base_url"].as_str().is_some_and(|u| !u.is_empty()) && p["api_key"].as_str().is_some_and(|k| !k.is_empty()) && p["name"].as_str().unwrap_or_default().to_lowercase().contains("deepseek")).expect("a DeepSeek provider with a key");
        (provider["base_url"].as_str().unwrap().trim_end_matches('/').to_owned(), provider["api_key"].as_str().unwrap().to_owned())
    }

    /// Shows what the provider's model list says about each model (looking for published prices).
    #[tokio::test]
    #[ignore = "calls the real API"]
    async fn live_models_list_shows_what_the_provider_publishes() {
        let (base, key) = live_provider();
        let body: Value = reqwest::Client::new().get(format!("{base}/models")).bearer_auth(key).send().await.unwrap().json().await.unwrap();
        let models = body["data"].as_array().expect("a data array");
        println!("{} models; top-level keys: {:?}", models.len(), body.as_object().unwrap().keys().collect::<Vec<_>>());
        for model in models.iter().filter(|m| m["id"].as_str().unwrap_or_default().contains("1214")) {
            println!("{}", serde_json::to_string_pretty(model).unwrap());
        }
        if let Some(first) = models.first() {
            println!("fields of the first entry: {:?}", first.as_object().map(|o| o.keys().collect::<Vec<_>>()));
        }
    }

    /// Run by hand against the configured DeepSeek provider (set LIVE_PROVIDER_ID to pick one): `cargo test live_stream -- --ignored --nocapture`.
    /// Reads the config file without writing it, and never prints the key.
    #[tokio::test]
    #[ignore = "calls the real API"]
    async fn live_stream_matches_what_the_provider_really_sends() {
        let (base, key) = live_provider();
        let (base, key) = (base.as_str(), key.as_str());
        let (sink, mut drained) = mpsc::channel(16);
        tokio::spawn(async move { while drained.recv().await.is_some() {} });
        let tools = json!([{"type":"function","function":{"name":"read_file","description":"Read a file","parameters":{"type":"object","properties":{"path":{"type":"string"}},"required":["path"]}}},{"type":"function","function":{"name":"list_dir","description":"List the working folder","parameters":{"type":"object","properties":{}}}}]);
        for (label, prompt) in [("text", "Trả lời đúng một câu ngắn: 2+2 bằng mấy?"), ("tool", "Hãy gọi công cụ read_file với path là Cargo.toml và công cụ list_dir, cả hai cùng lúc.")] {
            let body = json!({"model":"deepseek-ai/deepseek-v4.1-flash-1214","messages":[{"role":"user","content":prompt}],"tools":tools,"temperature":0.2,"reasoning_effort":"low"});
            let started = std::time::Instant::now();
            let reply = call(&client().unwrap(), &format!("{base}/chat/completions"), key, &body, &Default::default(), &sink, &CancellationToken::new(), Waits::AGENT).await.unwrap();
            match reply {
                Reply::Done(value) => println!("[{label}] {:?}\n{}\nusage={}", started.elapsed(), serde_json::to_string_pretty(&value["choices"][0]).unwrap(), value["usage"]),
                Reply::Refused(status, text) => panic!("[{label}] refused {status}: {text}"),
                Reply::Lost { why, .. } => panic!("[{label}] lost: {why}"),
            }
        }
    }
}

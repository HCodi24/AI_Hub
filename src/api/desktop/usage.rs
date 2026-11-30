//! Counts what `ai-hub desktop` prints back to the agent: every byte of it lands in the model's context.

use std::collections::BTreeMap;
use std::sync::Mutex;

use axum::{body::Body, extract::Request, middleware::Next, response::Response};
use serde::Serialize;

/// Sent by the CLI so the app's own polling (the grant card) is not counted.
pub(crate) const CLI_HEADER: &str = "x-ai-hub-cli";

#[derive(Default, Clone, Serialize, PartialEq, Debug)]
pub(crate) struct CommandUsage {
    pub calls: u64,
    pub chars: u64,
    pub max_chars: u64,
}

#[derive(Default, Clone, Serialize, PartialEq, Debug)]
pub(crate) struct Usage {
    pub commands: BTreeMap<String, CommandUsage>,
    pub chars: u64,
    /// Earlier output sent again with each later call: an agent re-reads its whole context on every step.
    pub resent_chars: u64,
}

impl Usage {
    fn record(&mut self, command: &str, chars: u64) {
        self.resent_chars += self.chars;
        self.chars += chars;
        let entry = self.commands.entry(command.to_owned()).or_default();
        entry.calls += 1;
        entry.chars += chars;
        entry.max_chars = entry.max_chars.max(chars);
    }
}

static USAGE: Mutex<Usage> = Mutex::new(Usage {
    commands: BTreeMap::new(),
    chars: 0,
    resent_chars: 0,
});

pub(crate) fn current() -> Usage {
    USAGE.lock().map(|usage| usage.clone()).unwrap_or_default()
}

/// Each grant starts a fresh count, so one card shows one test run.
pub(crate) fn reset() {
    if let Ok(mut usage) = USAGE.lock() {
        *usage = Usage::default();
    }
}

pub(crate) async fn count(request: Request, next: Next) -> Response {
    let from_cli = request.headers().contains_key(CLI_HEADER);
    let command = request.uri().path().rsplit('/').next().unwrap_or_default().to_owned();
    let response = next.run(request).await;
    if !from_cli {
        return response;
    }
    let (parts, body) = response.into_parts();
    // Desktop replies are small JSON; the cap only guards against a runaway body.
    let bytes = axum::body::to_bytes(body, 16 * 1024 * 1024).await.unwrap_or_default();
    let chars = String::from_utf8_lossy(&bytes).chars().count() as u64;
    if let Ok(mut usage) = USAGE.lock() {
        usage.record(&command, chars);
    }
    Response::from_parts(parts, Body::from(bytes))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn record_tracks_calls_max_and_resent_context() {
        let mut usage = Usage::default();
        usage.record("snapshot", 100);
        usage.record("click", 10);
        usage.record("snapshot", 300);
        let snapshot = &usage.commands["snapshot"];
        assert_eq!((snapshot.calls, snapshot.chars, snapshot.max_chars), (2, 400, 300));
        assert_eq!(usage.chars, 410);
        // click re-sends 100, the second snapshot re-sends 110.
        assert_eq!(usage.resent_chars, 210);
    }

    #[tokio::test]
    async fn only_cli_requests_are_counted_and_body_is_kept() {
        use axum::{routing::get, Router};
        let app = Router::new()
            .route("/api/desktop/probe-usage", get(|| async { "abcdé" }))
            .layer(axum::middleware::from_fn(count));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/api/desktop/probe-usage", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::builder().no_proxy().build().unwrap();

        assert_eq!(client.get(&url).send().await.unwrap().text().await.unwrap(), "abcdé");
        assert!(!current().commands.contains_key("probe-usage"));

        let body = client.get(&url).header(CLI_HEADER, "1").send().await.unwrap().text().await.unwrap();
        assert_eq!(body, "abcdé");
        assert_eq!(current().commands["probe-usage"], CommandUsage { calls: 1, chars: 5, max_chars: 5 });
    }
}

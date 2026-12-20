//! Compaction of a stored worker session: the older part is summarised by the same model, the newest part stays as it was.
use super::history::{compacted, split_for_compaction, transcript};
use super::stream::Reply;
use crate::config::{MutisConfig, ProviderConfig};
use crate::providers::ProviderEvent;
use anyhow::{bail, Result};
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

const SUMMARY_PROMPT: &str = "You compact the earlier part of a coding assistant's work session so it can continue with less context. \
Write a summary in Vietnamese that keeps: the user's goals and preferences; decisions made and why; every file created or changed (exact paths) \
and what changed in each; commands run and whether they passed; what is still open or failed. Drop file contents, logs and dead ends. \
Use short bullet points, at most 5000 characters. Reply with the summary only.";

#[allow(clippy::too_many_arguments)]
pub(super) async fn summarize(
    client: &reqwest::Client,
    base: &str,
    provider: &ProviderConfig,
    model: &str,
    mutis: &MutisConfig,
    older: &[Value],
    events: &mpsc::Sender<ProviderEvent>,
    cancel: &CancellationToken,
) -> Result<String> {
    let mut body = json!({
        "model": model,
        "messages": [
            {"role":"system","content":SUMMARY_PROMPT},
            {"role":"user","content":format!("<transcript>\n{}\n</transcript>\n\nSummarise the transcript above now, following your instructions. Do not copy it; write the summary only.", transcript(older))},
        ],
        "temperature": 0.2,
    });
    if crate::providers::is_deepseek_flash(model) {
        body["reasoning_effort"] = json!("low");
    }
    let reply = super::stream::call(
        client,
        &format!("{base}/chat/completions"),
        &provider.api_key,
        &body,
        mutis,
        events,
        cancel,
        super::stream::Waits::AGENT,
    )
    .await?;
    let value = match reply {
        Reply::Done(value) => value,
        Reply::Refused(status, _) => bail!("API HTTP {status}"),
        Reply::Lost { why, .. } => bail!("không nhận đủ phản hồi: {why}"),
    };
    let summary = value["choices"][0]["message"]["content"].as_str().unwrap_or_default().trim();
    if summary.is_empty() {
        bail!("model không trả về bản tóm tắt");
    }
    Ok(crate::core::text::truncate_chars(summary, 6000))
}

/// The "Nén ngữ cảnh" button for one saved worker session: everything older than the newest part becomes a summary.
/// Ok(Some((before, after))) in messages, Ok(None) when there is nothing to compact.
pub(crate) async fn compact_saved(
    root: &std::path::Path,
    key: &str,
    provider: &ProviderConfig,
    model: &str,
    mutis: &MutisConfig,
    budget_tokens: u64,
) -> Result<Option<(usize, usize)>> {
    let history = crate::providers::worker_session::load(root, key);
    // The button compacts any session with something older than the kept part, not only one over the budget.
    let Some((older, recent)) = split_for_compaction(&history, budget_tokens) else { return Ok(None) };
    let base = provider.base_url.trim().trim_end_matches('/');
    if base.is_empty() || provider.api_key.trim().is_empty() {
        bail!("nguồn worker chưa có URL hoặc API key");
    }
    let client = super::stream::client()?;
    // The retry helper reports to a chat; there is none here, so its lines are drained.
    let (sink, mut drained) = mpsc::channel(16);
    tokio::spawn(async move { while drained.recv().await.is_some() {} });
    let summary = summarize(&client, base, provider, model, mutis, older, &sink, &CancellationToken::new()).await?;
    let after = compacted(&summary, recent);
    crate::providers::worker_session::save(root, key, &after);
    crate::providers::worker_session::save_size(root, key, 0);
    Ok(Some((history.len(), after.len())))
}

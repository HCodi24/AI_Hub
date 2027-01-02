use super::deepseek_agent::vision::strip_images;
use super::{emit_text, safe_error_body, Provider, ProviderEvent, ProviderRequest};
use anyhow::{bail, Context, Result};
use async_trait::async_trait;
use futures_util::StreamExt;
use serde_json::{json, Value};
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

mod message;
mod stream;
pub(crate) use message::openai_message;
use stream::process_line;

pub struct OpenAiCompatibleProvider;

// Write and Full behave identically here; command execution is only provided by CLI sources.

#[async_trait]
impl Provider for OpenAiCompatibleProvider {
    async fn run(
        &self,
        request: ProviderRequest,
        events: mpsc::Sender<ProviderEvent>,
        cancel: CancellationToken,
    ) -> Result<()> {
        if request.provider.api_key.trim().is_empty() {
            bail!("API key chưa được cấu hình cho nhà cung cấp này");
        }
        let base_url = request.provider.base_url.trim().trim_end_matches('/');
        if base_url.is_empty() {
            bail!("URL cơ sở chưa được cấu hình cho nhà cung cấp này");
        }
        let mut source_messages = request.messages.clone();
        if super::api_images_with_limit(&mut source_messages)? {
            emit_text(
                &events,
                "log",
                "Bỏ ảnh cũ vì tổng dung lượng ảnh vượt 15 MB".to_owned(),
            )
            .await?;
        }
        let messages = build_messages(&source_messages, request.joined_system_rules())?;
        let mut body = json!({
            "model": request.model,
            "messages": messages,
            "stream": true
        });
        if let Some(effort) = super::api_reasoning_effort(&request.model, request.effort) {
            body["reasoning_effort"] = json!(effort);
        }
        let client = reqwest::Client::new();
        let secret = request.provider.api_key.clone();
        // Set once the API refused the pictures: the question is then asked again without them.
        let mut blind = false;
        let response = loop {
            let response = match super::send_with_retry(
                &client,
                &format!("{base_url}/chat/completions"),
                vec![(
                    "Authorization".into(),
                    format!("Bearer {}", request.provider.api_key),
                )],
                &body,
                &request.mutis,
                &events,
                &cancel,
            )
            .await
            {
                Ok(response) => response,
                Err(_error) if cancel.is_cancelled() => return Ok(()),
                Err(error) => return Err(error.context("Không thể kết nối tới API tương thích OpenAI")),
            };
            let status = response.status();
            if status.is_success() {
                break response;
            }
            let response_body = response.text().await.unwrap_or_default();
            if status == reqwest::StatusCode::BAD_REQUEST
                && body.get("reasoning_effort").is_some()
                && response_body.to_ascii_lowercase().contains("reasoning_effort")
            {
                emit_text(
                    &events,
                    "log",
                    "Model không hỗ trợ mức suy luận, đã dùng mặc định".to_owned(),
                )
                .await?;
                body.as_object_mut()
                    .expect("object body")
                    .remove("reasoning_effort");
                continue;
            }
            if !blind
                && matches!(status.as_u16(), 400 | 415 | 422)
                && images_rejected(&source_messages, &response_body)
                && !super::images::cad_images(&source_messages)
                && body["messages"].as_array_mut().is_some_and(|messages| strip_images(messages))
            {
                blind = true;
                emit_text(&events, "log", format!("Model này không nhìn được ảnh (HTTP {status}): gửi lại không kèm ảnh")).await?;
                continue;
            }
            bail!(
                "API tương thích OpenAI trả về HTTP {status}: {}",
                safe_error_body(&response_body, &secret)
            );
        };

        let mut stream = response.bytes_stream();
        let mut pending = Vec::new();
        loop {
            let chunk = tokio::select! {
                _ = cancel.cancelled() => return Ok(()),
                chunk = stream.next() => chunk,
            };
            let Some(chunk) = chunk else { break };
            let chunk = chunk.context("Lỗi khi nhận dữ liệu từ API tương thích OpenAI")?;
            pending.extend_from_slice(&chunk);
            while let Some(newline) = pending.iter().position(|byte| *byte == b'\n') {
                let line: Vec<u8> = pending.drain(..=newline).collect();
                process_line(&line, &events, &secret).await?;
            }
        }
        if !pending.is_empty() {
            process_line(&pending, &events, &secret).await?;
        }
        Ok(())
    }
}

fn build_messages(
    source_messages: &[crate::chat::ChatMessage],
    system_rules: Option<String>,
) -> Result<Vec<Value>> {
    let mut messages = Vec::with_capacity(source_messages.len() + usize::from(system_rules.is_some()));
    if let Some(rules) = system_rules {
        messages.push(json!({"role": "system", "content": rules}));
    }
    for message in source_messages {
        messages.push(openai_message(message)?);
    }
    Ok(messages)
}

fn images_rejected(messages: &[crate::chat::ChatMessage], body: &str) -> bool {
    if messages
        .iter()
        .all(|message| !message.attachments.iter().any(|attachment| attachment.is_image()))
    {
        return false;
    }
    let detail = body.to_ascii_lowercase();
    ["image", "vision", "content"]
        .iter()
        .any(|word| detail.contains(word))
}

#[cfg(test)]
mod tests;

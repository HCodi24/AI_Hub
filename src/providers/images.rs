use crate::chat::ChatMessage;
use anyhow::{Context, Result};
use serde_json::{json, Value};
use std::{
    fs,
    path::{Path, PathBuf},
};

pub(super) fn cad_images(messages: &[ChatMessage]) -> bool {
    message_with_new_images(messages).is_some_and(|m| {
        // Provider rules and memory may precede the CAD protocol.
        m.content.lines().any(crate::features::addons::cad::internal)
    })
}

pub(crate) fn api_images_with_limit(messages: &mut [ChatMessage]) -> Result<bool> {
    let protected = cad_images(messages);
    let mut total = messages
        .iter()
        .flat_map(|m| &m.attachments)
        .filter(|a| a.is_image())
        .filter_map(|a| fs::metadata(&a.path).ok())
        .map(|m| m.len().div_ceil(3).saturating_mul(4))
        .sum::<u64>();
    let mut dropped = false;
    let removable = messages.len() - usize::from(protected);
    for message in messages[..removable].iter_mut().filter(|m| m.role == "user") {
        if total < 15 * 1024 * 1024 {
            break;
        }
        while total >= 15 * 1024 * 1024 {
            let Some(index) = message.attachments.iter().position(|a| a.is_image()) else {
                break;
            };
            let attachment = message.attachments.remove(index);
            total = total.saturating_sub(
                fs::metadata(attachment.path)
                    .map(|m| m.len().div_ceil(3).saturating_mul(4))
                    .unwrap_or(0),
            );
            dropped = true;
        }
    }
    anyhow::ensure!(!protected || total < 15 * 1024 * 1024,
        "Bộ ảnh CAD đạt giới hạn 15 MiB sau mã hóa. Hãy giảm dung lượng ảnh để gửi đủ các góc nhìn.");
    Ok(dropped)
}

pub(crate) fn image_block(attachment: &crate::chat::ChatAttachment) -> Result<Value> {
    let bytes = fs::read(&attachment.path).context("Không thể đọc ảnh đính kèm")?;
    Ok(
        json!({"type":"image","source":{"type":"base64","media_type":attachment.mime,"data":crate::api::attachments::encode_base64(&bytes)}}),
    )
}

/// The message whose images a CLI should be pointed at: only the user's newest message. An image from an earlier
/// turn must not be re-attached to an unrelated question (the CLI would answer about the old image).
pub(super) fn message_with_new_images(messages: &[ChatMessage]) -> Option<&ChatMessage> {
    messages.last().filter(|m| m.role == "user" && m.attachments.iter().any(|a| a.is_image()))
}

pub(crate) fn latest_chat_attachment_dir(messages: &[ChatMessage]) -> Option<PathBuf> {
    message_with_new_images(messages)?
        .attachments
        .iter()
        .find(|a| a.is_image())?
        .path
        .parse::<PathBuf>()
        .ok()?
        .parent()
        .map(|path| crate::core::text::strip_verbatim(path.to_path_buf()))
}

pub(crate) fn latest_image_paths(
    messages: &[ChatMessage],
    expected_dir: &Path,
) -> Result<Vec<PathBuf>> {
    let expected_dir = fs::canonicalize(expected_dir).context("Thư mục ảnh chat không hợp lệ")?;
    let Some(message) = message_with_new_images(messages) else {
        return Ok(Vec::new());
    };
    message
        .attachments
        .iter()
        .filter(|a| a.is_image())
        .map(|a| {
            let path = fs::canonicalize(&a.path).context("Không thể giải quyết đường dẫn ảnh")?;
            if !path.starts_with(&expected_dir) || !path.is_file() {
                anyhow::bail!("Đường dẫn ảnh nằm ngoài thư mục đính kèm chat");
            }
            Ok(crate::core::text::strip_verbatim(path))
        })
        .collect()
}

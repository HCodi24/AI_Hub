//! Pictures in the agent loop: what tools return goes to the model, and a model without vision still finishes.
use crate::providers::mcp::ToolImage;
use serde_json::{json, Value};

/// Takes the place of a picture that is not sent.
const DROPPED: &str = "[picture not sent: it is no longer attached, or this model cannot see pictures; say so if you needed it]";

/// A tool result carries text only, so the pictures follow in a user message.
pub(super) fn tool_images_message(images: &[ToolImage]) -> Value {
    let mut content = vec![json!({"type":"text","text":"Pictures returned by the tool calls above:"})];
    content.extend(images.iter().map(|image| json!({"type":"image_url","image_url":{"url":format!("data:{};base64,{}", image.mime, image.data)}})));
    json!({"role":"user","content":content})
}

/// Replaces every picture with a note; `false` when there was none.
pub(in crate::providers) fn strip_images(messages: &mut [Value]) -> bool {
    let mut stripped = false;
    for message in messages {
        let Some(parts) = message["content"].as_array_mut() else { continue };
        for part in parts.iter_mut().filter(|part| part["type"] == "image_url") {
            *part = json!({"type":"text","text":DROPPED});
            stripped = true;
        }
    }
    stripped
}

#[cfg(test)]
#[test]
fn pictures_are_sent_as_a_user_message_and_can_be_taken_out() {
    let mut messages = vec![json!({"role":"user","content":"hi"}), tool_images_message(&[ToolImage { mime: "image/png".into(), data: "QUJD".into() }])];
    assert_eq!(messages[1]["content"][1]["image_url"]["url"], "data:image/png;base64,QUJD");
    assert!(strip_images(&mut messages));
    assert!(!messages[1].to_string().contains("QUJD"));
    assert!(!strip_images(&mut messages));
}

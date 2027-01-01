use serde::{Deserialize, Serialize};
use serde_json::Value;

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ChatAttachment {
    pub id: String,
    pub mime: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub name: String,
    #[serde(default)]
    pub path: String,
}

pub const PDF_MIME: &str = "application/pdf";
pub const DOCX_MIME: &str =
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

impl ChatAttachment {
    pub fn is_pdf(&self) -> bool {
        self.mime == PDF_MIME
    }

    pub fn is_docx(&self) -> bool {
        self.mime == DOCX_MIME
    }

    pub fn is_document(&self) -> bool {
        self.is_pdf() || self.is_docx()
    }

    pub fn is_image(&self) -> bool {
        self.mime.starts_with("image/")
    }
}

pub(crate) fn document_prompt<'a>(attachments: impl IntoIterator<Item = &'a ChatAttachment>) -> String {
    let mut prompt = String::new();
    let mut seen = std::collections::HashSet::new();
    for file in attachments.into_iter().filter(|file| file.is_document()) {
        if seen.insert(&file.path) {
            if prompt.is_empty() {
                prompt.push_str("\n\nTài liệu đính kèm (PDF/Word) của người dùng. Hãy dùng công cụ MCP docsift để đọc các đường dẫn tuyệt đối sau khi cần cho yêu cầu:\n");
            }
            let name = serde_json::Value::String(file.name.clone());
            let path = serde_json::Value::String(file.path.clone());
            prompt.push_str(&format!("- {name}: {path}\n"));
        }
    }
    prompt
}

/// `error` saved on an assistant reply the user stopped (or whose connection dropped): a reload still shows it was cut short.
pub const STOPPED_NOTE: &str = "Đã dừng";

#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct ChatMessage {
    pub role: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub debate_id: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub plan_id: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub attachments: Vec<ChatAttachment>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub reasoning: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub logs: Vec<String>,
    /// Position in the original reply for each log, in JavaScript UTF-16 units.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub log_offsets: Vec<usize>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub diff: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub files: Vec<crate::features::changes::FileChange>,
    /// Optional MutiS task metadata archived with the assistant reply that completed the run.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tasks: Option<Vec<Value>>,
    /// Set when this reply changed files and they can still be put back.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub undo: Option<crate::features::changes::undo::Undo>,
    /// Result of the project checks run during this reply (`{ok, unverified, checks}`), for the board in the chat.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checks: Option<Value>,
    /// Provider kind that wrote this assistant reply (e.g. `codex_cli`), for its avatar in the UI.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub provider: String,
    /// Model that wrote this assistant reply, kept per message so the Dashboard can show it. Empty = unknown (old chats).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub model: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

impl ChatMessage {
    pub fn assistant(provider: &str, model: String) -> Self {
        Self {
            role: "assistant".into(),
            content: String::new(),
            debate_id: None,
            plan_id: None,
            attachments: Vec::new(),
            reasoning: String::new(),
            logs: Vec::new(),
            log_offsets: Vec::new(),
            diff: String::new(),
            files: Vec::new(),
            tasks: None,
            undo: None,
            checks: None,
            provider: provider.into(),
            model,
            error: None,
        }
    }

    pub fn is_empty_placeholder(&self) -> bool {
        self.role == "assistant"
            && self.content.is_empty()
            && self.debate_id.is_none()
            && self.plan_id.is_none()
            && self.attachments.is_empty()
            && self.reasoning.is_empty()
            && self.logs.is_empty()
            && self.diff.is_empty()
            && self.files.is_empty()
            && self.tasks.is_none()
            && self.undo.is_none()
            && self.checks.is_none()
            && self.error.is_none()
    }
}

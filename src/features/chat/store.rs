use super::{ChatRecord, ChatSummary};
use anyhow::{Context, Result};
use std::{
    fs,
    path::{Path, PathBuf},
};

#[derive(Clone)]
pub struct ChatStore {
    directory: PathBuf,
}

impl ChatStore {
    pub fn new(directory: PathBuf) -> Self {
        Self { directory }
    }

    fn file_path(&self, id: &str) -> PathBuf {
        self.directory.join(format!("{id}.json"))
    }

    /// Chats whose title or any message contains `query`, ignoring case; an empty query matches all.
    /// shortcut: reads and scans every chat file per search, add an index if history grows to thousands of chats.
    pub fn search(&self, query: &str) -> Result<Vec<ChatSummary>> {
        let query = query.trim().to_lowercase();
        if !self.directory.exists() {
            return Ok(Vec::new());
        }
        let mut chats = Vec::new();
        for entry in fs::read_dir(&self.directory)
            .with_context(|| format!("Could not list chats in {}", self.directory.display()))?
        {
            let entry = entry?;
            if entry
                .path()
                .extension()
                .and_then(|extension| extension.to_str())
                != Some("json")
            {
                continue;
            }
            let content = match fs::read_to_string(entry.path()) {
                Ok(content) => content,
                Err(_) => continue,
            };
            if let Ok(chat) = serde_json::from_str::<ChatRecord>(&content) {
                if chat.plan_task_of.is_some() {
                    continue;
                }
                let hit = |text: &str| text.to_lowercase().contains(&query);
                if !query.is_empty() && !hit(&chat.title) && !chat.messages.iter().any(|message| hit(&message.content)) {
                    continue;
                }
                chats.push(ChatSummary {
                    id: chat.id,
                    title: chat.title,
                    updated_at: chat.updated_at,
                    dev_chat: chat.dev_chat,
                    folder: chat.folder,
                });
            } else if query.is_empty() {
                // A damaged or empty file stays in the list: opening it shows why (see `get`), instead of the chat just vanishing.
                let path = entry.path();
                let Some(id) = path.file_stem().and_then(|stem| stem.to_str()).filter(|id| super::valid_id(id)) else { continue };
                let modified = entry.metadata().and_then(|meta| meta.modified()).ok()
                    .and_then(|time| time.duration_since(std::time::UNIX_EPOCH).ok())
                    .map_or(0, |elapsed| elapsed.as_secs());
                chats.push(ChatSummary {
                    id: id.to_owned(),
                    title: "⚠ Chat bị hỏng hoặc rỗng (mở để xem lý do)".to_owned(),
                    updated_at: modified as _,
                    dev_chat: false,
                    folder: String::new(),
                });
            }
        }
        chats.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
        Ok(chats)
    }

    pub fn get(&self, id: &str) -> Result<Option<ChatRecord>> {
        let path = self.file_path(id);
        if !path.exists() {
            return Ok(None);
        }
        // The messages are shown to the user as they are (the API passes the outer message on), so they say what happened and what to do.
        let content = fs::read_to_string(&path)
            .with_context(|| format!("Không mở được file lịch sử chat {id}.json"))?;
        if content.trim().is_empty() {
            anyhow::bail!("File lịch sử chat {id}.json đang rỗng (0 byte): lần ghi trước bị dở, thường do ổ đĩa đầy. Giải phóng dung lượng ổ đĩa; nội dung cũ chỉ lấy lại được từ bản sao nếu có.");
        }
        let chat = serde_json::from_str(&content).with_context(|| {
            format!("File lịch sử chat {id}.json bị hỏng, không đọc được dữ liệu (kiểm tra ổ đĩa còn trống và bản sao của file)")
        })?;
        Ok(Some(chat))
    }

    pub fn save(&self, chat: &ChatRecord) -> Result<()> {
        fs::create_dir_all(&self.directory).with_context(|| {
            format!(
                "Không tạo được thư mục lịch sử chat {}",
                self.directory.display()
            )
        })?;
        let path = self.file_path(&chat.id);
        let json = serde_json::to_string_pretty(chat).context("Could not encode chat")?;
        // Write beside the file and rename: a full disk then fails the write and leaves the previous history intact.
        let temp = path.with_extension("tmp");
        let written = fs::write(&temp, json).and_then(|()| fs::rename(&temp, &path));
        written.map_err(|error| {
            let _ = fs::remove_file(&temp);
            // 112 = ERROR_DISK_FULL on Windows, 28 = ENOSPC elsewhere.
            if matches!(error.raw_os_error(), Some(112 | 28)) {
                anyhow::anyhow!("Ổ đĩa đầy: không lưu được lịch sử chat {}. Giải phóng dung lượng ổ đĩa rồi gửi lại.", chat.id)
            } else {
                anyhow::Error::new(error).context(format!("Không lưu được lịch sử chat {}", chat.id))
            }
        })
    }

    /// Append this chat's current cumulative token totals to its own history file, if they changed.
    pub fn record_token_usage(
        &self,
        chat: &ChatRecord,
    ) -> Result<Option<crate::features::token_usage::TokenSnapshot>> {
        crate::features::token_usage::record(&self.directory, chat)
    }

    /// The latest token snapshots of one chat; a chat without history returns an empty list.
    pub fn token_history(
        &self,
        id: &str,
    ) -> Result<Vec<crate::features::token_usage::TokenSnapshot>> {
        crate::features::token_usage::history(&self.directory, id)
    }

    /// Delete the chat file and its worker sessions; token history is removed only when `purge_token_history` is true.
    pub fn delete(&self, id: &str, purge_token_history: bool) -> Result<bool> {
        crate::providers::worker_session::remove_chat(&self.directory, id);
        // Token history goes first so a chat left with only its history file is still cleaned up.
        let token_error = if purge_token_history {
            crate::features::token_usage::remove(&self.directory, id).err()
        } else {
            None
        };
        let path = self.file_path(id);
        let deleted = if path.exists() {
            fs::remove_file(&path)
                .with_context(|| format!("Could not delete chat {}", path.display()))?;
            true
        } else {
            false
        };
        if let Some(error) = token_error {
            return Err(error);
        }
        Ok(deleted)
    }
}

pub fn valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok()
}

pub fn save_record(store: &ChatStore, chat: &mut ChatRecord) -> Result<()> {
    chat.updated_at = crate::core::time::now_secs();
    store.save(chat)
}

pub fn config_chat_dir(config_path: &Path) -> Result<PathBuf> {
    crate::core::paths::chats_dir(config_path)
}

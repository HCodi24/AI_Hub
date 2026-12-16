use crate::{
    chat::{Effort, Permission},
    config::{McpServerConfig, MutisConfig, ProviderConfig},
    features::providers::limits::quota,
    providers::{schedule::Actor, ProviderEvent},
};
use std::sync::Mutex;
use tokio::sync::mpsc;
use tokio_util::sync::CancellationToken;

mod api;
mod backend;
mod check;
mod cli;

/// What one round needs to talk to the worker and the checker; shared by the round loop and the checker's task.
pub(super) struct Live {
    pub(super) worker: ProviderConfig,
    pub(super) model: String,
    pub(super) effort: Effort,
    pub(super) worker_permission: Permission,
    pub(super) worker_count: usize,
    /// CLI thread per worker slot, kept for every task of this reply.
    pub(super) worker_cli_sessions: [Mutex<Option<String>>; super::WORKER_SLOTS as usize],
    /// Input tokens of each Codex worker thread's last model call, kept in the chat record.
    pub(super) worker_cli_tokens: [std::sync::atomic::AtomicU64; super::WORKER_SLOTS as usize],
    pub(super) folder: String,
    pub(super) mutis: MutisConfig,
    pub(super) events: mpsc::Sender<ProviderEvent>,
    pub(super) cancel: CancellationToken,
    pub(super) checker: Option<(ProviderConfig, String, Effort)>,
    pub(super) checker_permission: Permission,
    /// Key of the worker's conversation: one per chat, so every task and retry continues what the worker already read.
    pub(super) worker_session: String,
    /// The checker's own thread (sources that keep one): resumed for every check, kept in the chat record between messages.
    pub(super) checker_session: Mutex<Option<String>>,
    /// The checker processes one task at a time.
    pub(super) tester_busy: tokio::sync::Mutex<()>,
    /// The checker's last "Token:" log line, held until `announce_check` shows it in the Tester turn.
    pub(super) checker_tokens: Mutex<Option<String>>,
    /// Task title of the latest primary worker turn, or None after another turn intervenes.
    pub(super) last_worker_turn: Mutex<Option<String>>,
    /// Whether the coordinator may edit files, i.e. can take a task over when the attempts run out.
    pub(super) can_edit: bool,
    /// CodeGraph's MCP server as the lead got it (indexed project, option on); None = no role gets it.
    pub(super) codegraph: Option<McpServerConfig>,
    /// The UI-test MCP servers the lead got (`desktop` for /desktop-test, `playwright` for /web-test); only workers get them, never the checker.
    /// shortcut: parallel workers share one desktop and one hidden browser; give each slot its own browser if they collide.
    pub(super) ui_tools: Vec<McpServerConfig>,
    /// The document reader (docsift); every worker and checker gets it, API or CLI.
    pub(super) docs: Option<McpServerConfig>,
    pub(super) pdf_context: String,
    /// Pictures of the user's message, so workers and the checker see what the lead sees.
    pub(super) images: Vec<crate::chat::ChatAttachment>,
}

/// Said to every role that gets the CodeGraph tool, so it searches the index before reading files one by one.
const CODEGRAPH_NOTE: &str = "\nThe codegraph MCP tool is attached: use codegraph_explore to find and read code before opening files one by one.";

/// Said to a worker that gets the desktop tool: the lead already holds the user's grant, and the worker cannot show cards.
const DESKTOP_NOTE: &str = concat!(
    "\nThe desktop MCP tool is attached; the coordinator asks the user for desktop permission, which lasts 30 minutes and ends when the app restarts. ",
    "When the task asks you to test or operate an app's UI, do it with the desktop tools, even though the note above says not to run end-to-end tests: ",
    "act with find (+ role, + app, words in English and the app's language as \"a|b\"), pass wait (1-15 s) after a click that loads a page instead of sleeping, ",
    "and group known steps into one batch. Never output a permission card. On NOT_GRANTED, OUT_OF_SCOPE or STOPPED stop at once, without retrying or checking again, ",
    "and start your summary with that code so the coordinator asks the user to grant permission again."
);

/// Said to a worker that gets the hidden test browser of a /web-test chat.
const WEBTEST_NOTE: &str = concat!(
    "
The playwright MCP tools drive the chat's own hidden browser (the user may be watching it): when the task asks you to test the web UI, ",
    "do it with them, even though the note above says not to run end-to-end tests. Act on refs from browser_snapshot, ",
    "check the API calls with browser_network_requests after each saving step, and report what the UI, the API and, when you can query it, the database showed."
);

/// MCP servers one delegated role gets: CodeGraph for Codex/Claude, the UI-test tools for every CLI worker.
pub(super) fn cli_mcp(codegraph: Option<&McpServerConfig>, ui_tools: &[McpServerConfig], kind: &str) -> Vec<McpServerConfig> {
    let mut servers: Vec<McpServerConfig> = Vec::new();
    if matches!(kind, "codex_cli" | "claude_cli") {
        servers.extend(codegraph.cloned());
    }
    if matches!(kind, "codex_cli" | "claude_cli" | "antigravity_cli") {
        servers.extend(ui_tools.iter().cloned());
    }
    servers
}

const CLI_WORK_NOTE: &str = concat!(
    "
You work directly in the project folder. Edit only what the task needs. ",
    "After editing run only quick checks of the files you changed (format check, lint, type check). ",
    "Do not set up a build environment, and do not run end-to-end tests or the whole project check: a separate checker does that. ",
    "Keep project file reads and edits inside the project folder. Use docsift for any supplied PDF/Word document attachments."
);

impl Live {
    /// The tools of one delegated role: only the CLI sources can call an MCP server, and none of them gets the lead's own servers.
    /// Only workers drive the desktop: a checker running beside them would fight over the same screen.
    pub(super) fn mcp_for(&self, kind: &str, worker: bool) -> Vec<McpServerConfig> {
        let mut servers = cli_mcp(self.codegraph.as_ref(), if worker { &self.ui_tools } else { &[] }, kind);
        servers.extend(self.docs.clone());
        servers
    }

    /// The prompt of a CLI role, with the CodeGraph hint when the tool is attached.
    pub(super) fn with_codegraph_note(&self, prompt: String, mcp: &[McpServerConfig]) -> String {
        let has = |name: &str| mcp.iter().any(|server| server.name == name);
        let mut prompt = prompt;
        if has("codegraph") {
            prompt += CODEGRAPH_NOTE;
        }
        if has("desktop") {
            prompt += DESKTOP_NOTE;
        }
        if has(crate::features::webtest::SERVER) {
            prompt += WEBTEST_NOTE;
        }
        prompt + &self.pdf_context
    }

    /// Whether the worker runs as a CLI thread (Codex, Claude, Antigravity) instead of the API agent loop.
    /// The source an actor calls, for its usage limit: the worker slots share one, the tester has its own.
    pub(super) fn source_of(&self, actor: Actor) -> Option<&str> {
        match actor {
            Actor::Tester => self.checker.as_ref().map(|(provider, _, _)| provider.id.as_str()),
            _ => Some(self.worker.id.as_str()),
        }
    }

    pub(super) fn worker_is_cli(&self) -> bool {
        matches!(self.worker.kind.as_str(), "codex_cli" | "claude_cli" | "antigravity_cli")
    }

    /// Name shown for the worker: the Codex or Claude CLI family, or the source's own name.
    /// The task board adds the exact model after it.
    pub(super) fn worker_label(&self) -> String {
        match self.worker.kind.as_str() {
            "codex_cli" => "Codex".to_owned(),
            "claude_cli" => "Claude".to_owned(),
            _ => self.worker.name.clone(),
        }
    }
}

mod mcp;
mod codex;
mod claude;
mod migrate;
mod mutis;
mod provider;
mod seed;
mod store;

pub use mcp::*;
pub use codex::*;
pub use claude::*;
pub use mutis::*;
pub use provider::*;
pub use store::*;

use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
pub struct AntigravityConfig {
    pub project_skills: bool,
    pub project_instructions: bool,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Config {
    #[serde(default)]
    pub antigravity: AntigravityConfig,
    #[serde(default)]
    pub claude: ClaudeConfig,
    #[serde(default)]
    pub codex: CodexConfig,
    #[serde(default)]
    pub memory: crate::features::memory::MemoryConfig,
    #[serde(default)]
    pub providers: Vec<ProviderConfig>,
    #[serde(default = "default_folder")]
    pub default_folder: String,
    #[serde(default = "default_chat_idle_timeout_minutes")]
    pub chat_idle_timeout_minutes: u32,
    /// A Codex thread whose last model call read this many input tokens is compacted (Codex summarises its own history) before
    /// its next turn. Only at twice this size, if compacting did not help, is the thread replaced by a new one on the next message.
    /// 0 = never.
    #[serde(default = "default_thread_token_budget")]
    pub thread_token_budget: u64,
    /// The same idea for the API worker (DeepSeek and other API agents), kept apart from the CLI threads above: a saved worker session
    /// whose last model call read this many input tokens is summarised before its next run. 0 = never.
    #[serde(default = "default_api_thread_token_budget")]
    pub api_thread_token_budget: u64,
    /// Optional per-model limits for the expanded CAD message, in UTF-16 units.
    #[serde(default, skip_serializing_if = "std::collections::BTreeMap::is_empty")]
    pub cad_prompt_limits: std::collections::BTreeMap<String, usize>,
    /// What each model costs, keyed by model id, for the cost line of the token popup. A model with no entry shows no cost.
    #[serde(default = "default_model_prices")]
    pub model_prices: std::collections::BTreeMap<String, ModelPrice>,
    /// Seconds a run waits for the user to allow or refuse a command it paused on; no answer counts as "no".
    #[serde(default = "default_approval_wait_seconds")]
    pub approval_wait_seconds: u32,
    #[serde(default)]
    pub planner_provider_id: String,
    #[serde(default)]
    pub planner_model: String,
    #[serde(default)]
    #[serde(alias = "orchestration")]
    pub mutis: MutisConfig,
    #[serde(default)]
    pub self_dev: SelfDevConfig,
    /// Interface theme: "light", "dark" or "system"; empty until the user picks one.
    #[serde(default)]
    pub theme: String,
    /// Visual style: "default" or "glass"; empty until the user picks one.
    #[serde(default)]
    pub style: String,
    /// MCP servers MutiS runs for in-app (API source) agents.
    #[serde(default)]
    pub mcp_servers: Vec<McpServerConfig>,
    /// Chosen chat avatar pet per slot (`codex-luna`, `claude-opus`, ..., `deepseek`; API and CLI share one); missing = no pet.
    #[serde(default)]
    pub pets: std::collections::BTreeMap<String, String>,
    /// Master switch for the chat avatar pets.
    #[serde(default = "default_true")]
    pub pets_enabled: bool,
    /// Master switch for CodeGraph: before a chat's first message the app builds or syncs the index and hands the AI its context.
    #[serde(default = "default_true")]
    pub codegraph_enabled: bool,
    /// Claude's usage limits are also asked from Anthropic (`/api/oauth/usage`, with Claude Code's own login) so they show before the first
    /// chat; off = only the limit events the CLI prints during a run.
    #[serde(default = "default_true")]
    pub claude_usage_api: bool,
    /// Each chat turn tells the AI to illustrate with tables and mermaid diagrams when that explains better than prose.
    #[serde(default = "default_true")]
    pub chat_diagrams: bool,
}

fn default_true() -> bool {
    true
}

fn default_chat_idle_timeout_minutes() -> u32 {
    10
}

pub(crate) fn default_approval_wait_seconds() -> u32 {
    120
}

fn default_thread_token_budget() -> u64 {
    150_000
}

/// US dollars per million tokens. `cache` is the price of input tokens served from the provider's prompt cache.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ModelPrice {
    pub input: f64,
    pub output: f64,
    pub cache: f64,
}

/// Published prices of the DeepSeek models the worker uses (docs.deploy.com/models-and-pricing); the user can change them in Settings.
pub(crate) fn default_model_prices() -> std::collections::BTreeMap<String, ModelPrice> {
    [
        ("deepseek-ai/deepseek-v4.1-flash-1017".to_owned(), ModelPrice { input: 0.10, output: 0.35, cache: 0.003 }),
        ("deepseek-ai/deepseek-v4.1-flash-1214".to_owned(), ModelPrice { input: 0.10, output: 0.35, cache: 0.003 }),
    ]
    .into()
}

pub(crate) fn default_api_thread_token_budget() -> u64 {
    400_000
}

/// Read straight from the config file, as the CLI threads' budget is: the agent loop has no handle on the live config.
pub(crate) fn api_thread_token_budget(config_path: &std::path::Path) -> u64 {
    std::fs::read(config_path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Config>(&bytes).ok())
        .map_or(0, |config| config.api_thread_token_budget)
}

#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SelfDevConfig {
    #[serde(default)]
    pub auto_rebuild: bool,
}

fn default_folder() -> String {
    String::new()
}

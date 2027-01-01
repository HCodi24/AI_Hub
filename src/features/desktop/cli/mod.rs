//! CLI subcommand front-end (`ai-hub desktop <command> [options]`) talking to `/api/desktop/*`.

mod args;
mod batch;
mod http;
#[cfg(test)]
mod tests;

use serde_json::{json, Map, Value};

use crate::features::desktop::DesktopError;

pub(super) use args::parse_args;
pub(super) use batch::{batch_input_error, run_steps, MAX_BATCH_STEPS};
pub(crate) use http::write_endpoint_file;
pub(super) use http::{execute_http, resolve_base_url};

const USAGE_TEXT: &str = concat!(
    "Usage: ai-hub desktop <command> [options]\n",
    "Commands:\n",
    "  mcp\n",
    "  status\n",
    "  windows\n",
    "  open APP\n",
    "  preview --app NAME | --screen [--seconds 1-30]\n",
    "  snapshot [--app NAME | --window TITLE] [--all] [--find A|B] [--role R1|R2] [--wait S] [--max N]\n",
    "  click <REF> --snapshot ID | click --find A|B [--role R] [--app NAME] [--wait S]\n",
    "  type \"TEXT\" [--ref REF --snapshot ID | --find A|B [--role R] [--app NAME]]\n",
    "  press KEY [--ref REF --snapshot ID]\n",
    "  scroll [--dx N] [--dy N] (--ref REF --snapshot ID | --find A|B [--role R] [--app NAME])\n",
    "  batch JSON | - (đọc JSON từ stdin)\n",
    "  stop\n",
    "  help"
);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) enum CliCommand {
    Help,
    Status,
    Windows,
    Open { app: String },
    Preview { app: String, seconds: Option<u64> },
    PreviewScreen { seconds: Option<u64> },
    Snapshot {
        app: Option<String>,
        window: Option<String>,
        interactive: bool,
        max_elements: Option<usize>,
        find: Option<String>,
        role: Option<String>,
        wait: Option<u64>,
    },
    ClickRef {
        snapshot: String,
        ref_id: String,
        button: Option<String>,
        double: bool,
    },
    ClickPoint {
        x: i32,
        y: i32,
        button: Option<String>,
        double: bool,
    },
    ClickFind {
        locate: Locate,
        button: Option<String>,
        double: bool,
    },
    Type {
        text: String,
        snapshot: Option<String>,
        ref_id: Option<String>,
        locate: Option<Locate>,
    },
    Press {
        key: String,
        snapshot: Option<String>,
        ref_id: Option<String>,
    },
    Scroll {
        dx: Option<i32>,
        dy: Option<i32>,
        snapshot: Option<String>,
        ref_id: Option<String>,
        locate: Option<Locate>,
    },
    Stop,
}

/// `--find A|B [--role R] [--app NAME]`: the server picks the one matching element, or refuses with candidates.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub(super) struct Locate {
    pub(super) find: Option<String>,
    pub(super) role: Option<String>,
    pub(super) app: Option<String>,
    /// Seconds to keep looking while the page is still loading.
    pub(super) wait: Option<u64>,
}

impl Locate {
    /// Reads the value of a locator flag; returns false for any other flag.
    pub(self) fn take(
        &mut self,
        flag: &str,
        iter: &mut std::slice::Iter<'_, String>,
    ) -> Result<bool, String> {
        if flag == "--wait" {
            self.wait = Some(args::parse_wait(args::next_value(flag, iter)?)?);
            return Ok(true);
        }
        let slot = match flag {
            "--find" => &mut self.find,
            "--role" => &mut self.role,
            "--app" => &mut self.app,
            _ => return Ok(false),
        };
        *slot = Some(args::next_value(flag, iter)?.to_owned());
        Ok(true)
    }

    /// The locator when `--find` or `--role` is given. A lone `--app` is dropped next to a ref (the ref already
    /// names the window) and refused otherwise.
    pub(self) fn into_option(self, has_ref: bool) -> Result<Option<Self>, String> {
        if self.find.is_none() && self.role.is_none() {
            if self.wait.is_some() {
                return Err("'--wait' chỉ dùng kèm '--find' hoặc '--role'.".into());
            }
            if self.app.is_some() && !has_ref {
                return Err("'--app' chỉ dùng kèm '--find' hoặc '--role'.".into());
            }
            return Ok(None);
        }
        Ok(Some(self))
    }

    pub(self) fn insert_into(&self, body: &mut Map<String, Value>) {
        for (key, value) in [("find", &self.find), ("role", &self.role), ("app", &self.app)] {
            if let Some(value) = value {
                body.insert(key.into(), Value::String(value.clone()));
            }
        }
        if let Some(wait) = self.wait {
            body.insert("wait".into(), json!(wait));
        }
    }
}

/// Runs `ai-hub desktop ...` and returns exit code 0 or 1.
pub(crate) fn run(args: &[String]) -> i32 {
    if let [command, rest @ ..] = args {
        if command == "mcp" && rest.is_empty() {
            return match super::mcp::run() {
                Ok(()) => 0,
                Err(err) => {
                    eprintln!("Lỗi giao tiếp MCP desktop: {err}");
                    1
                }
            };
        }
        if command == "batch" {
            let (envelope, exit_code) = batch::run_batch(rest);
            print_envelope(&envelope);
            return exit_code;
        }
    }

    let cmd = match parse_args(args) {
        Ok(cmd) => cmd,
        Err(msg) => {
            print_envelope(&error_envelope(DesktopError::InvalidInput(msg)));
            return 1;
        }
    };

    if cmd == CliCommand::Help {
        print_envelope(&help_envelope());
        return 0;
    }

    let base_url = resolve_base_url();
    let (envelope, exit_code) = execute_http(&base_url, &cmd);
    print_envelope(&envelope);
    exit_code
}

fn print_envelope(value: &Value) {
    match serde_json::to_string(value) {
        Ok(line) => println!("{line}"),
        Err(err) => println!(
            "{{\"ok\":false,\"error\":{{\"code\":\"INTERNAL\",\"message\":\"Lỗi tuần tự hóa JSON: {err}\"}}}}"
        ),
    }
}

fn help_envelope() -> Value {
    json!({
        "ok": true,
        "data": {
            "usage": USAGE_TEXT,
            "commands": [
                "status",
                "windows",
                "snapshot",
                "click",
                "type",
                "open",
                "press",
                "preview",
                "scroll",
                "batch",
                "mcp",
                "stop",
                "help"
            ]
        }
    })
}

pub(super) fn error_envelope(err: DesktopError) -> Value {
    json!({
        "ok": false,
        "error": {
            "code": err.code(),
            "message": err.to_string(),
        }
    })
}

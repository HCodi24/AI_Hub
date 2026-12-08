//! CLI subcommand front-end (`ai-hub desktop <command> [options]`) talking to `/api/desktop/*`.

use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::Duration;

use serde_json::{json, Map, Value};

use crate::features::desktop::DesktopError;

const DEFAULT_BASE_URL: &str = "http://127.0.0.1:7878";
const ENDPOINT_FILE_NAME: &str = "desktop-endpoint.txt";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
pub(super) const MAX_BATCH_STEPS: usize = 20;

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
    fn take(&mut self, flag: &str, iter: &mut std::slice::Iter<'_, String>) -> Result<bool, String> {
        if flag == "--wait" {
            self.wait = Some(parse_wait(next_value(flag, iter)?)?);
            return Ok(true);
        }
        let slot = match flag {
            "--find" => &mut self.find,
            "--role" => &mut self.role,
            "--app" => &mut self.app,
            _ => return Ok(false),
        };
        *slot = Some(next_value(flag, iter)?.to_owned());
        Ok(true)
    }

    /// The locator when `--find` or `--role` is given. A lone `--app` is dropped next to a ref (the ref already
    /// names the window) and refused otherwise.
    fn into_option(self, has_ref: bool) -> Result<Option<Self>, String> {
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

    fn insert_into(&self, body: &mut Map<String, Value>) {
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
            let (envelope, exit_code) = run_batch(rest);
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

fn run_batch(args: &[String]) -> (Value, i32) {
    let commands = match read_batch_input(args).and_then(|input| parse_batch(&input)) {
        Ok(commands) => commands,
        Err(envelope) => return (envelope, 1),
    };

    let base_url = resolve_base_url();
    let envelope = run_steps(&commands, |command| execute_http(&base_url, command).0);
    let code = if envelope["ok"] == true { 0 } else { 1 };
    (envelope, code)
}

/// Runs already validated steps in order and stops at the first failure, reporting its 1-based `step` and the
/// results completed before it.
pub(super) fn run_steps(commands: &[CliCommand], mut execute: impl FnMut(&CliCommand) -> Value) -> Value {
    let mut results = Vec::with_capacity(commands.len());
    for (index, command) in commands.iter().enumerate() {
        let mut envelope = execute(command);
        if envelope["ok"] != true {
            if !envelope["error"].is_object() {
                envelope = error_envelope(DesktopError::Internal(
                    "Ứng dụng AI Hub trả về lỗi không hợp lệ.".into(),
                ));
            }
            envelope["error"]["step"] = json!(index + 1);
            envelope["data"] = json!({ "results": results });
            return envelope;
        }
        results.push(envelope["data"].take());
    }
    json!({ "ok": true, "data": { "results": results } })
}

pub(super) fn batch_input_error(message: String, step: Option<usize>) -> Value {
    let mut envelope = error_envelope(DesktopError::InvalidInput(message));
    if let Some(step) = step {
        envelope["error"]["step"] = json!(step);
    }
    envelope["data"] = json!({ "results": [] });
    envelope
}

fn read_batch_input(args: &[String]) -> Result<String, Value> {
    let [input] = args else {
        return Err(batch_input_error("Cú pháp: ai-hub desktop batch JSON | -".into(), None));
    };
    if input != "-" {
        return Ok(input.clone());
    }
    let mut input = String::new();
    std::io::stdin().read_to_string(&mut input).map_err(|err| {
        batch_input_error(format!("Không đọc được JSON của 'batch' từ stdin: {err}"), None)
    })?;
    // Windows PowerShell pipes text to native programs with a byte-order mark.
    Ok(input.trim_start_matches('\u{feff}').to_owned())
}

fn parse_batch(input: &str) -> Result<Vec<CliCommand>, Value> {
    let steps: Vec<Value> = serde_json::from_str(input).map_err(|err| {
        batch_input_error(format!("JSON của 'batch' không hợp lệ: {err}"), None)
    })?;
    if steps.len() > MAX_BATCH_STEPS {
        return Err(batch_input_error(
            format!("Lệnh 'batch' hỗ trợ tối đa {MAX_BATCH_STEPS} bước."),
            Some(MAX_BATCH_STEPS + 1),
        ));
    }

    steps
        .into_iter()
        .enumerate()
        .map(|(index, step)| {
            let invalid = |message| batch_input_error(message, Some(index + 1));
            let args: Vec<String> = serde_json::from_value(step)
                .map_err(|_| invalid("Mỗi bước của 'batch' phải là một mảng chuỗi.".into()))?;
            if args.first().is_some_and(|arg| arg == "batch") {
                return Err(invalid("Không hỗ trợ lệnh 'batch' lồng nhau.".into()));
            }
            let command = parse_args(&args).map_err(invalid)?;
            if command == CliCommand::Help {
                return Err(invalid("Không hỗ trợ lệnh 'help' trong 'batch'.".into()));
            }
            Ok(command)
        })
        .collect()
}

/// Best-effort write of `desktop-endpoint.txt` into the app config directory at server startup.
pub(crate) fn write_endpoint_file(config_path: &Path, actual_port: u16) {
    if let Ok(dir) = crate::core::paths::config_dir(config_path) {
        let _ = std::fs::create_dir_all(&dir);
        let _ = std::fs::write(
            dir.join(ENDPOINT_FILE_NAME),
            format!("http://127.0.0.1:{actual_port}"),
        );
    }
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

fn endpoint_file_path() -> Option<PathBuf> {
    let config_path = crate::core::config::config_file_path().ok()?;
    let dir = crate::core::paths::config_dir(&config_path).ok()?;
    Some(dir.join(ENDPOINT_FILE_NAME))
}

pub(super) fn resolve_base_url() -> String {
    let env_url = std::env::var("AI_HUB_URL").ok();
    let env_port = std::env::var("AI_HUB_PORT").ok();
    let has_env_override = env_url
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
        || env_port
            .as_deref()
            .map(str::trim)
            .and_then(|s| s.parse::<u16>().ok())
            .is_some_and(|p| p > 0);
    let file_contents = if has_env_override {
        None
    } else {
        endpoint_file_path().and_then(|path| std::fs::read_to_string(path).ok())
    };
    resolve_base_url_from(
        env_url.as_deref(),
        env_port.as_deref(),
        file_contents.as_deref(),
    )
}

fn resolve_base_url_from(
    env_url: Option<&str>,
    env_port: Option<&str>,
    endpoint_file_contents: Option<&str>,
) -> String {
    if let Some(url) = env_url.map(str::trim).filter(|s| !s.is_empty()) {
        return url.trim_end_matches('/').to_string();
    }
    if let Some(port_str) = env_port.map(str::trim).filter(|s| !s.is_empty()) {
        if let Ok(port) = port_str.parse::<u16>() {
            if port > 0 {
                return format!("http://127.0.0.1:{port}");
            }
        }
    }
    if let Some(file_url) = endpoint_file_contents
        .and_then(|s| s.lines().next())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return file_url.trim_end_matches('/').to_string();
    }
    DEFAULT_BASE_URL.to_string()
}

fn command_request(cmd: &CliCommand) -> (&'static str, &'static str, Option<Value>) {
    match cmd {
        CliCommand::Status => ("GET", "/api/desktop/status", None),
        CliCommand::Windows => ("GET", "/api/desktop/windows", None),
        CliCommand::Open { app } => ("POST", "/api/desktop/open", Some(json!({ "app": app }))),
        CliCommand::Preview { app, seconds } => {
            ("POST", "/api/desktop/preview", Some(json!({ "app": app, "seconds": seconds })))
        }
        CliCommand::PreviewScreen { seconds } => {
            ("POST", "/api/desktop/preview", Some(json!({ "seconds": seconds })))
        }
        CliCommand::Snapshot {
            app,
            window,
            interactive,
            find,
            role,
            wait,
            max_elements,
        } => {
            let mut body = Map::new();
            if let Some(app) = app {
                body.insert("app".into(), Value::String(app.clone()));
            }
            if let Some(window) = window {
                body.insert("window".into(), Value::String(window.clone()));
            }
            body.insert("interactive".into(), Value::Bool(*interactive));
            if let Some(max) = max_elements {
                body.insert("max_elements".into(), json!(max));
            }
            if let Some(find) = find {
                body.insert("find".into(), Value::String(find.clone()));
            }
            if let Some(role) = role {
                body.insert("role".into(), Value::String(role.clone()));
            }
            if let Some(wait) = wait {
                body.insert("wait".into(), json!(wait));
            }
            ("POST", "/api/desktop/snapshot", Some(Value::Object(body)))
        }
        CliCommand::ClickRef {
            snapshot,
            ref_id,
            button,
            double,
        } => {
            let mut body = Map::new();
            body.insert("snapshot".into(), Value::String(snapshot.clone()));
            body.insert("ref".into(), Value::String(ref_id.clone()));
            if let Some(btn) = button {
                body.insert("button".into(), Value::String(btn.clone()));
            }
            if *double {
                body.insert("double".into(), Value::Bool(true));
            }
            ("POST", "/api/desktop/click", Some(Value::Object(body)))
        }
        CliCommand::ClickFind { locate, button, double } => {
            let mut body = Map::new();
            locate.insert_into(&mut body);
            if let Some(btn) = button {
                body.insert("button".into(), Value::String(btn.clone()));
            }
            if *double {
                body.insert("double".into(), Value::Bool(true));
            }
            ("POST", "/api/desktop/click", Some(Value::Object(body)))
        }
        CliCommand::ClickPoint {
            x,
            y,
            button,
            double,
        } => {
            let mut body = Map::new();
            body.insert("x".into(), json!(x));
            body.insert("y".into(), json!(y));
            if let Some(btn) = button {
                body.insert("button".into(), Value::String(btn.clone()));
            }
            if *double {
                body.insert("double".into(), Value::Bool(true));
            }
            ("POST", "/api/desktop/click", Some(Value::Object(body)))
        }
        CliCommand::Type {
            text,
            snapshot,
            ref_id,
            locate,
        } => {
            let mut body = Map::new();
            body.insert("text".into(), Value::String(text.clone()));
            if let (Some(snap), Some(rf)) = (snapshot, ref_id) {
                body.insert("snapshot".into(), Value::String(snap.clone()));
                body.insert("ref".into(), Value::String(rf.clone()));
            }
            if let Some(locate) = locate {
                locate.insert_into(&mut body);
            }
            ("POST", "/api/desktop/type", Some(Value::Object(body)))
        }
        CliCommand::Press {
            key,
            snapshot,
            ref_id,
        } => {
            let mut body = Map::new();
            body.insert("key".into(), Value::String(key.clone()));
            if let (Some(snap), Some(rf)) = (snapshot, ref_id) {
                body.insert("snapshot".into(), Value::String(snap.clone()));
                body.insert("ref".into(), Value::String(rf.clone()));
            }
            ("POST", "/api/desktop/press", Some(Value::Object(body)))
        }
        CliCommand::Scroll {
            dx,
            dy,
            snapshot,
            ref_id,
            locate,
        } => {
            let mut body = Map::new();
            if let Some(locate) = locate {
                locate.insert_into(&mut body);
            }
            if let Some(dx) = dx {
                body.insert("dx".into(), json!(dx));
            }
            if let Some(dy) = dy {
                body.insert("dy".into(), json!(dy));
            }
            if let (Some(snap), Some(rf)) = (snapshot, ref_id) {
                body.insert("snapshot".into(), Value::String(snap.clone()));
                body.insert("ref".into(), Value::String(rf.clone()));
            }
            ("POST", "/api/desktop/scroll", Some(Value::Object(body)))
        }
        CliCommand::Stop => ("POST", "/api/desktop/stop", Some(json!({}))),
        CliCommand::Help => ("GET", "/api/desktop/status", None),
    }
}

pub(super) fn execute_http(base_url: &str, cmd: &CliCommand) -> (Value, i32) {
    let rt = match tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()
    {
        Ok(rt) => rt,
        Err(err) => {
            return (
                error_envelope(DesktopError::Internal(format!(
                    "Không thể khởi tạo runtime mạng: {err}"
                ))),
                1,
            );
        }
    };

    rt.block_on(async move {
        let client = match reqwest::Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .no_proxy()
            .build()
        {
            Ok(client) => client,
            Err(err) => {
                return (
                    error_envelope(DesktopError::Internal(format!(
                        "Không thể khởi tạo HTTP client: {err}"
                    ))),
                    1,
                );
            }
        };

        let (method, path, body) = command_request(cmd);
        let url = format!("{base_url}{path}");
        let req = match method {
            "GET" => client.get(&url).header("x-ai-hub-cli", "1"),
            _ => {
                let builder = client.post(&url).header("x-ai-hub-cli", "1");
                if let Some(payload) = body {
                    builder.json(&payload)
                } else {
                    builder
                }
            }
        };

        let resp = match req.send().await {
            Ok(resp) => resp,
            Err(err) => {
                let message = if err.is_connect() {
                    format!(
                        "Không thể kết nối tới ứng dụng AI Hub tại {base_url} (ứng dụng AI Hub chưa chạy)."
                    )
                } else if err.is_timeout() {
                    format!("Hết thời gian chờ phản hồi từ ứng dụng AI Hub tại {base_url}.")
                } else {
                    format!("Lỗi kết nối tới ứng dụng AI Hub tại {base_url}: {err}")
                };
                return (error_envelope(DesktopError::Internal(message)), 1);
            }
        };

        let status = resp.status();
        let text = match resp.text().await {
            Ok(text) => text,
            Err(err) => {
                return (
                    error_envelope(DesktopError::Internal(format!(
                        "Không đọc được phản hồi từ ứng dụng AI Hub: {err}"
                    ))),
                    1,
                );
            }
        };

        match serde_json::from_str::<Value>(&text) {
            Ok(val) if val.get("ok").and_then(Value::as_bool).is_some() => {
                let ok = val.get("ok").and_then(Value::as_bool).unwrap_or(false);
                (val, if ok { 0 } else { 1 })
            }
            _ => (
                error_envelope(DesktopError::Internal(format!(
                    "Ứng dụng AI Hub trả về phản hồi không hợp lệ (HTTP {}): {}",
                    status.as_u16(),
                    text.trim()
                ))),
                1,
            ),
        }
    })
}

pub(super) fn parse_args(args: &[String]) -> Result<CliCommand, String> {
    let Some((first, rest)) = args.split_first() else {
        return Err(format!("Thiếu lệnh con cho 'desktop'.\n{USAGE_TEXT}"));
    };

    match first.as_str() {
        "help" | "--help" | "-h" => Ok(CliCommand::Help),
        "grant" | "revoke" | "resume" => Err(
            "CLI không hỗ trợ lệnh grant/revoke/resume; chỉ người dùng mới được cấp hoặc thu hồi quyền từ giao diện ứng dụng."
                .into(),
        ),
        "status" => {
            ensure_no_extra_args("status", rest)?;
            Ok(CliCommand::Status)
        }
        "windows" => {
            ensure_no_extra_args("windows", rest)?;
            Ok(CliCommand::Windows)
        }
        "stop" => {
            ensure_no_extra_args("stop", rest)?;
            Ok(CliCommand::Stop)
        }
        "snapshot" => parse_snapshot_args(rest),
        "open" => match rest {
            [app] if !app.starts_with('-') => Ok(CliCommand::Open { app: app.clone() }),
            _ => Err("Cú pháp: ai-hub desktop open APP (tên tiến trình, ví dụ notepad, chrome, msedge)".into()),
        },
        "preview" => parse_preview_args(rest),
        "click" => parse_click_args(rest),
        "type" => parse_type_args(rest),
        "press" => parse_press_args(rest),
        "scroll" => parse_scroll_args(rest),
        unknown => Err(format!("Lệnh con desktop không hợp lệ: '{unknown}'.\n{USAGE_TEXT}")),
    }
}

fn ensure_no_extra_args(cmd: &str, rest: &[String]) -> Result<(), String> {
    if let Some(extra) = rest.first() {
        return Err(format!("Lệnh '{cmd}' không nhận tham số '{extra}'."));
    }
    Ok(())
}

fn next_value<'a>(
    flag: &str,
    iter: &mut std::slice::Iter<'a, String>,
) -> Result<&'a str, String> {
    iter.next()
        .map(String::as_str)
        .ok_or_else(|| format!("Tùy chọn '{flag}' cần có giá trị đi kèm."))
}

fn parse_snapshot_args(args: &[String]) -> Result<CliCommand, String> {
    let mut app: Option<String> = None;
    let mut window: Option<String> = None;
    let mut find = None;
    let mut role = None;
    let mut wait = None;
    let mut interactive = true;
    let mut max_elements: Option<usize> = None;

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--app" => {
                let val = next_value("--app", &mut iter)?.trim();
                if val.is_empty() {
                    return Err("Giá trị '--app' không được để trống.".into());
                }
                app = Some(val.to_string());
            }
            "--window" => {
                let val = next_value("--window", &mut iter)?.trim();
                if val.is_empty() {
                    return Err("Giá trị '--window' không được để trống.".into());
                }
                window = Some(val.to_string());
            }
            "--find" => find = Some(next_value("--find", &mut iter)?.to_owned()),
            "--role" => role = Some(next_value("--role", &mut iter)?.to_owned()),
            "--wait" => wait = Some(parse_wait(next_value("--wait", &mut iter)?)?),
            "--all" => interactive = false,
            "--max" => {
                let raw = next_value("--max", &mut iter)?;
                let parsed = raw
                    .parse::<usize>()
                    .map_err(|_| format!("Giá trị '--max' không hợp lệ: '{raw}'."))?;
                if parsed == 0 {
                    return Err("Giá trị '--max' phải lớn hơn 0.".into());
                }
                max_elements = Some(parsed);
            }
            unknown => return Err(format!("Tham số không hợp lệ cho 'snapshot': '{unknown}'.")),
        }
    }

    if app.is_some() && window.is_some() {
        return Err("Chỉ dùng một trong hai tùy chọn '--app' hoặc '--window'.".into());
    }
    if wait.is_some() && find.is_none() && role.is_none() {
        return Err("'--wait' chỉ dùng kèm '--find' hoặc '--role'.".into());
    }

    Ok(CliCommand::Snapshot {
        app,
        window,
        interactive,
        find,
        role,
        wait,
        max_elements,
    })
}

fn parse_wait(raw: &str) -> Result<u64, String> {
    raw.trim()
        .parse::<u64>()
        .ok()
        .filter(|seconds| (1..=15).contains(seconds))
        .ok_or_else(|| "'--wait' phải là số giây từ 1 đến 15.".into())
}

fn parse_click_args(args: &[String]) -> Result<CliCommand, String> {
    let mut ref_id: Option<String> = None;
    let mut snapshot: Option<String> = None;
    let mut x: Option<i32> = None;
    let mut y: Option<i32> = None;
    let mut button: Option<String> = None;
    let mut double = false;
    let mut locate = Locate::default();

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if locate.take(arg, &mut iter)? {
            continue;
        }
        match arg.as_str() {
            "--snapshot" => {
                let val = next_value("--snapshot", &mut iter)?.trim();
                if val.is_empty() {
                    return Err("Giá trị '--snapshot' không được để trống.".into());
                }
                snapshot = Some(val.to_string());
            }
            "--ref" => {
                let val = next_value("--ref", &mut iter)?.trim();
                if val.is_empty() {
                    return Err("Giá trị '--ref' không được để trống.".into());
                }
                if ref_id.is_some() {
                    return Err("Chỉ truyền một tham chiếu phần tử cho 'click'.".into());
                }
                ref_id = Some(val.to_string());
            }
            "--x" => {
                let raw = next_value("--x", &mut iter)?;
                x = Some(
                    raw.parse::<i32>()
                        .map_err(|_| format!("Tọa độ '--x' không hợp lệ: '{raw}'."))?,
                );
            }
            "--y" => {
                let raw = next_value("--y", &mut iter)?;
                y = Some(
                    raw.parse::<i32>()
                        .map_err(|_| format!("Tọa độ '--y' không hợp lệ: '{raw}'."))?,
                );
            }
            "--button" => {
                let raw = next_value("--button", &mut iter)?.trim().to_ascii_lowercase();
                if !matches!(raw.as_str(), "left" | "right" | "middle") {
                    return Err(format!(
                        "Giá trị '--button' không hợp lệ: '{raw}' (chỉ hỗ trợ left, right, middle)."
                    ));
                }
                button = Some(raw);
            }
            "--double" => double = true,
            flag if flag.starts_with('-') => {
                return Err(format!("Tùy chọn không hợp lệ cho 'click': '{flag}'."));
            }
            positional => {
                if ref_id.is_some() {
                    return Err(format!("Tham số dư thừa cho 'click': '{positional}'."));
                }
                let val = positional.trim();
                if val.is_empty() {
                    return Err("Tham chiếu phần tử cho 'click' không được để trống.".into());
                }
                ref_id = Some(val.to_string());
            }
        }
    }

    let has_ref = ref_id.is_some() || snapshot.is_some();
    let has_point = x.is_some() || y.is_some();

    if let Some(locate) = locate.into_option(has_ref || has_point)? {
        if has_ref || has_point {
            return Err("Lệnh 'click' chỉ chọn một cách: '--find' hoặc '<REF> --snapshot ID'.".into());
        }
        return Ok(CliCommand::ClickFind { locate, button, double });
    }
    if has_ref && has_point {
        return Err("Không thể kết hợp tham chiếu (--snapshot/<REF>) với tọa độ (--x/--y).".into());
    }
    if has_ref {
        let (Some(snapshot), Some(ref_id)) = (snapshot, ref_id) else {
            return Err("Lệnh 'click' theo phần tử cần đồng thời <REF> và '--snapshot ID'.".into());
        };
        return Ok(CliCommand::ClickRef {
            snapshot,
            ref_id,
            button,
            double,
        });
    }
    if has_point {
        let (Some(x), Some(y)) = (x, y) else {
            return Err("Lệnh 'click' theo tọa độ cần đồng thời '--x N' và '--y N'.".into());
        };
        return Ok(CliCommand::ClickPoint {
            x,
            y,
            button,
            double,
        });
    }

    Err("Lệnh 'click' cần '--find TEXT', '<REF> --snapshot ID' hoặc '--x N --y N'.".into())
}

fn parse_type_args(args: &[String]) -> Result<CliCommand, String> {
    let (text, snapshot, ref_id, locate) = parse_value_and_target("type", args)?;
    Ok(CliCommand::Type {
        text,
        snapshot,
        ref_id,
        locate,
    })
}

/// One positional value plus an optional `--ref REF --snapshot ID` target (or `--find` for `type`), shared by `type` and `press`.
#[allow(clippy::type_complexity)]
fn parse_value_and_target(
    name: &str,
    args: &[String],
) -> Result<(String, Option<String>, Option<String>, Option<Locate>), String> {
    let mut text: Option<String> = None;
    let mut ref_id: Option<String> = None;
    let mut snapshot: Option<String> = None;
    let mut locate = Locate::default();
    let mut after_double_dash = false;

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if !after_double_dash {
            if name == "type" && locate.take(arg, &mut iter)? {
                continue;
            }
            match arg.as_str() {
                "--" => {
                    after_double_dash = true;
                    continue;
                }
                "--ref" => {
                    let val = next_value("--ref", &mut iter)?.trim();
                    if val.is_empty() {
                        return Err("Giá trị '--ref' không được để trống.".into());
                    }
                    ref_id = Some(val.to_string());
                    continue;
                }
                "--snapshot" => {
                    let val = next_value("--snapshot", &mut iter)?.trim();
                    if val.is_empty() {
                        return Err("Giá trị '--snapshot' không được để trống.".into());
                    }
                    snapshot = Some(val.to_string());
                    continue;
                }
                flag if flag.starts_with('-') => {
                    return Err(format!("Tùy chọn không hợp lệ cho '{name}': '{flag}'."));
                }
                _ => {}
            }
        }

        if text.is_some() {
            return Err(format!("Tham số dư thừa cho '{name}': '{arg}'."));
        }
        text = Some(arg.clone());
    }

    let Some(text) = text else {
        return Err(match name {
            "press" => "Lệnh 'press' cần tên phím (ví dụ: Enter, Ctrl+A).".into(),
            _ => "Lệnh 'type' cần chuỗi văn bản cần nhập.".into(),
        });
    };
    if ref_id.is_some() != snapshot.is_some() {
        return Err(format!("Lệnh '{name}' cần truyền đồng thời cả '--ref' và '--snapshot'."));
    }
    let locate = locate.into_option(ref_id.is_some())?;
    if locate.is_some() && ref_id.is_some() {
        return Err(format!("Lệnh '{name}' chỉ chọn một cách: '--find' hoặc '--ref'/'--snapshot'."));
    }
    Ok((text, snapshot, ref_id, locate))
}

fn parse_preview_args(args: &[String]) -> Result<CliCommand, String> {
    const USAGE: &str = "Cú pháp: ai-hub desktop preview --app NAME | --screen [--seconds 1-30]";
    let (mut app, mut screen, mut seconds) = (None, false, None);
    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        match arg.as_str() {
            "--screen" if !screen => screen = true,
            "--app" if app.is_none() => {
                app = Some(next_value("--app", &mut iter)?.trim().to_owned()).filter(|a| !a.is_empty());
                if app.is_none() {
                    return Err(USAGE.into());
                }
            }
            "--seconds" if seconds.is_none() => {
                let value = next_value("--seconds", &mut iter)?;
                seconds = Some(value.trim().parse::<u64>().ok().filter(|s| (1..=30).contains(s))
                    .ok_or("'--seconds' phải là số từ 1 đến 30.")?);
            }
            _ => return Err(USAGE.into()),
        }
    }
    match (app, screen) {
        (Some(app), false) => Ok(CliCommand::Preview { app, seconds }),
        (None, true) => Ok(CliCommand::PreviewScreen { seconds }),
        _ => Err(USAGE.into()),
    }
}

fn parse_press_args(args: &[String]) -> Result<CliCommand, String> {
    let (key, snapshot, ref_id, _) = parse_value_and_target("press", args)?;
    let key = key.trim();
    if key.is_empty() {
        return Err("Tên phím cho 'press' không được để trống.".into());
    }
    Ok(CliCommand::Press {
        key: key.to_string(),
        snapshot,
        ref_id,
    })
}

fn parse_scroll_args(args: &[String]) -> Result<CliCommand, String> {
    let mut dx: Option<i32> = None;
    let mut dy: Option<i32> = None;
    let mut ref_id: Option<String> = None;
    let mut snapshot: Option<String> = None;
    let mut locate = Locate::default();

    let mut iter = args.iter();
    while let Some(arg) = iter.next() {
        if locate.take(arg, &mut iter)? {
            continue;
        }
        match arg.as_str() {
            "--dx" => {
                let raw = next_value("--dx", &mut iter)?;
                dx = Some(
                    raw.parse::<i32>()
                        .map_err(|_| format!("Giá trị '--dx' không hợp lệ: '{raw}'."))?,
                );
            }
            "--dy" => {
                let raw = next_value("--dy", &mut iter)?;
                dy = Some(
                    raw.parse::<i32>()
                        .map_err(|_| format!("Giá trị '--dy' không hợp lệ: '{raw}'."))?,
                );
            }
            "--ref" => {
                let val = next_value("--ref", &mut iter)?.trim();
                if val.is_empty() {
                    return Err("Giá trị '--ref' không được để trống.".into());
                }
                ref_id = Some(val.to_string());
            }
            "--snapshot" => {
                let val = next_value("--snapshot", &mut iter)?.trim();
                if val.is_empty() {
                    return Err("Giá trị '--snapshot' không được để trống.".into());
                }
                snapshot = Some(val.to_string());
            }
            unknown => return Err(format!("Tham số không hợp lệ cho 'scroll': '{unknown}'.")),
        }
    }

    if ref_id.is_some() != snapshot.is_some() {
        return Err("Lệnh 'scroll' cần truyền đồng thời cả '--ref' và '--snapshot'.".into());
    }
    let locate = locate.into_option(ref_id.is_some())?;
    if locate.is_some() == ref_id.is_some() {
        return Err("Lệnh 'scroll' cần đúng một cách chọn phần tử: '--find' hoặc '--ref'/'--snapshot'.".into());
    }

    Ok(CliCommand::Scroll {
        dx,
        dy,
        snapshot,
        ref_id,
        locate,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn s(items: &[&str]) -> Vec<String> {
        items.iter().map(|v| (*v).to_string()).collect()
    }

    #[test]
    fn parses_all_supported_desktop_commands() {
        assert_eq!(parse_args(&s(&["help"])).unwrap(), CliCommand::Help);
        assert_eq!(parse_args(&s(&["--help"])).unwrap(), CliCommand::Help);
        assert_eq!(parse_args(&s(&["status"])).unwrap(), CliCommand::Status);
        assert_eq!(parse_args(&s(&["windows"])).unwrap(), CliCommand::Windows);
        assert_eq!(parse_args(&s(&["open", "chrome"])).unwrap(), CliCommand::Open { app: "chrome".into() });
        assert!(parse_args(&s(&["open"])).is_err());
        assert!(parse_args(&s(&["open", "a", "b"])).is_err());
        assert_eq!(
            parse_args(&s(&["preview", "--app", "notepad"])).unwrap(),
            CliCommand::Preview { app: "notepad".into(), seconds: None }
        );
        assert!(parse_args(&s(&["preview"])).is_err());
        assert_eq!(parse_args(&s(&["preview", "--screen"])).unwrap(), CliCommand::PreviewScreen { seconds: None });
        assert_eq!(
            parse_args(&s(&["preview", "--screen", "--seconds", "5"])).unwrap(),
            CliCommand::PreviewScreen { seconds: Some(5) }
        );
        for bad in [&["preview", "--screen", "--seconds", "0"][..], &["preview", "--seconds", "5"], &["preview", "--screen", "--app", "x"]] {
            assert!(parse_args(&s(bad)).is_err(), "{bad:?}");
        }
        assert_eq!(parse_args(&s(&["stop"])).unwrap(), CliCommand::Stop);

        assert_eq!(
            parse_args(&s(&["snapshot"])).unwrap(),
            CliCommand::Snapshot {
                app: None,
                window: None,
                interactive: true,
                max_elements: None,
                find: None,
                role: None,
                wait: None,
            }
        );
        assert_eq!(
            parse_args(&s(&["snapshot", "--app", "chrome", "--all", "--max", "600"])).unwrap(),
            CliCommand::Snapshot {
                app: Some("chrome".into()),
                window: None,
                interactive: false,
                find: None,
                role: None,
                wait: None,
                max_elements: Some(600),
            }
        );
        assert_eq!(
            parse_args(&s(&["snapshot", "--window", "Notepad"])).unwrap(),
            CliCommand::Snapshot {
                app: None,
                window: Some("Notepad".into()),
                interactive: true,
                max_elements: None,
                find: None,
                role: None,
                wait: None,
            }
        );

        assert_eq!(
            parse_args(&s(&[
                "click",
                "e3",
                "--snapshot",
                "abc123",
                "--button",
                "right",
                "--double"
            ]))
            .unwrap(),
            CliCommand::ClickRef {
                snapshot: "abc123".into(),
                ref_id: "e3".into(),
                button: Some("right".into()),
                double: true,
            }
        );
        assert_eq!(
            parse_args(&s(&["click", "--x", "-120", "--y", "450"])).unwrap(),
            CliCommand::ClickPoint {
                x: -120,
                y: 450,
                button: None,
                double: false,
            }
        );

        assert_eq!(
            parse_args(&s(&["type", "Xin chào", "--ref", "e2", "--snapshot", "s1"])).unwrap(),
            CliCommand::Type {
                text: "Xin chào".into(),
                snapshot: Some("s1".into()),
                ref_id: Some("e2".into()),
                locate: None,
            }
        );
        assert_eq!(
            parse_args(&s(&["type", "--", "-flag-like"])).unwrap(),
            CliCommand::Type {
                text: "-flag-like".into(),
                snapshot: None,
                ref_id: None,
                locate: None,
            }
        );

        assert_eq!(
            parse_args(&s(&["press", "Ctrl+Shift+T"])).unwrap(),
            CliCommand::Press {
                key: "Ctrl+Shift+T".into(),
                snapshot: None,
                ref_id: None,
            }
        );

        assert_eq!(
            parse_args(&s(&["press", "Ctrl+N", "--ref", "e3", "--snapshot", "s1"])).unwrap(),
            CliCommand::Press {
                key: "Ctrl+N".into(),
                snapshot: Some("s1".into()),
                ref_id: Some("e3".into()),
            }
        );

        assert_eq!(
            parse_args(&s(&[
                "scroll",
                "--dx",
                "-2",
                "--dy",
                "5",
                "--ref",
                "e9",
                "--snapshot",
                "s2"
            ]))
            .unwrap(),
            CliCommand::Scroll {
                dx: Some(-2),
                dy: Some(5),
                snapshot: Some("s2".into()),
                ref_id: Some("e9".into()),
                locate: None,
            }
        );
    }

    #[test]
    fn parses_snapshot_find_and_sends_it_to_the_server() {
        let command = parse_args(&s(&["snapshot", "--find", "Lưu tệp", "--max", "1"])).unwrap();
        assert_eq!(
            command_request(&command).2,
            Some(json!({ "interactive": true, "find": "Lưu tệp", "max_elements": 1 }))
        );
        assert!(parse_args(&s(&["snapshot", "--find"])).is_err());

        let command = parse_args(&s(&["snapshot", "--find", "search|tìm", "--role", "edit|combobox"])).unwrap();
        assert_eq!(
            command_request(&command).2,
            Some(json!({ "interactive": true, "find": "search|tìm", "role": "edit|combobox" }))
        );
    }

    #[test]
    fn actions_accept_find_instead_of_a_ref() {
        let command = parse_args(&s(&["click", "--find", "Lưu|Save", "--role", "button", "--app", "notepad"])).unwrap();
        assert_eq!(
            command_request(&command),
            ("POST", "/api/desktop/click", Some(json!({ "find": "Lưu|Save", "role": "button", "app": "notepad" })))
        );
        let command = parse_args(&s(&["type", "xin chào", "--find", "search"])).unwrap();
        assert_eq!(command_request(&command).2, Some(json!({ "text": "xin chào", "find": "search" })));
        let command = parse_args(&s(&["scroll", "--dy", "2", "--role", "document"])).unwrap();
        assert_eq!(command_request(&command).2, Some(json!({ "dy": 2, "role": "document" })));
        for bad in [
            &["click", "e1", "--snapshot", "s1", "--find", "x"][..],
            &["type", "a", "--ref", "e1", "--snapshot", "s1", "--find", "x"],
            &["press", "Enter", "--find", "x"],
            &["scroll", "--find"],
            &["type", "a", "--app", "chrome"],
        ] {
            assert!(parse_args(&s(bad)).is_err(), "{bad:?}");
        }
        let command = parse_args(&s(&["click", "--find", "Hợp đồng", "--wait", "8"])).unwrap();
        assert_eq!(command_request(&command).2, Some(json!({ "find": "Hợp đồng", "wait": 8 })));
        let command = parse_args(&s(&["snapshot", "--find", "Tổng quan", "--wait", "5"])).unwrap();
        assert_eq!(command_request(&command).2, Some(json!({ "interactive": true, "find": "Tổng quan", "wait": 5 })));
        for bad in [&["click", "e1", "--snapshot", "s1", "--wait", "3"][..], &["snapshot", "--wait", "3"], &["click", "--find", "x", "--wait", "99"]] {
            assert!(parse_args(&s(bad)).is_err(), "{bad:?}");
        }
        // An app next to a ref is dropped, not refused.
        assert_eq!(
            parse_args(&s(&["click", "e1", "--snapshot", "s1", "--app", "msedge"])).unwrap(),
            parse_args(&s(&["click", "e1", "--snapshot", "s1"])).unwrap()
        );
    }

    #[test]
    fn parses_batch_steps_in_order() {
        let commands =
            parse_batch(r#"[["click","e3","--snapshot","s1"],["type","hello"],["press","Enter"]]"#)
                .unwrap();
        assert_eq!(
            commands,
            vec![
                parse_args(&s(&["click", "e3", "--snapshot", "s1"])).unwrap(),
                parse_args(&s(&["type", "hello"])).unwrap(),
                parse_args(&s(&["press", "Enter"])).unwrap(),
            ]
        );
    }

    #[test]
    fn rejects_the_entire_batch_when_a_step_is_invalid() {
        for input in [
            r#"[["windows"],["batch","-"]]"#,
            r#"[["windows"],["--help"]]"#,
            r#"[["windows"],["click","e3"]]"#,
            r#"[["windows"],["press",42]]"#,
        ] {
            let error = parse_batch(input).unwrap_err();
            assert_eq!(error["error"]["code"], "INVALID_INPUT");
            assert_eq!(error["error"]["step"], 2);
            assert_eq!(error["data"]["results"], json!([]));
        }
    }

    #[test]
    fn rejects_batches_longer_than_twenty_steps() {
        let steps = vec![["windows"]; 21];
        let error = parse_batch(&json!(steps).to_string()).unwrap_err();
        assert_eq!(error["error"]["step"], 21);
    }

    #[test]
    fn rejects_forbidden_and_invalid_cli_arguments() {
        for bad in [
            s(&[]),
            s(&["grant"]),
            s(&["revoke"]),
            s(&["resume"]),
            s(&["unknown"]),
            s(&["status", "extra"]),
            s(&["snapshot", "--app", "a", "--window", "b"]),
            s(&["snapshot", "--max", "0"]),
            s(&["click", "e1"]),
            s(&["click", "--x", "10"]),
            s(&["click", "e1", "--snapshot", "s1", "--x", "10", "--y", "20"]),
            s(&["click", "--x", "10", "--y", "20", "--button", "extra"]),
            s(&["type"]),
            s(&["type", "hi", "--ref", "e1"]),
            s(&["press"]),
            s(&["press", "a", "b"]),
            s(&["press", "Enter", "--ref", "e1"]),
            s(&["press", "Enter", "--app", "notepad"]),
            s(&["scroll", "--dy", "abc"]),
            s(&["scroll", "--ref", "e1"]),
        ] {
            assert!(parse_args(&bad).is_err(), "expected error for {bad:?}");
        }
    }

    #[test]
    fn resolves_base_url_in_documented_priority_order() {
        // 1. AI_HUB_URL wins over everything.
        assert_eq!(
            resolve_base_url_from(
                Some("http://127.0.0.1:9000/"),
                Some("8111"),
                Some("http://127.0.0.1:8222")
            ),
            "http://127.0.0.1:9000"
        );

        // 2. AI_HUB_PORT wins when AI_HUB_URL is absent/empty.
        assert_eq!(
            resolve_base_url_from(Some("  "), Some("8111"), Some("http://127.0.0.1:8222")),
            "http://127.0.0.1:8111"
        );

        // 3. desktop-endpoint.txt wins when env vars are absent/invalid.
        assert_eq!(
            resolve_base_url_from(None, Some("not-a-port"), Some("http://127.0.0.1:8222/\n")),
            "http://127.0.0.1:8222"
        );

        // 4. Fallback default port 7878.
        assert_eq!(
            resolve_base_url_from(None, None, None),
            "http://127.0.0.1:7878"
        );
        assert_eq!(
            resolve_base_url_from(None, Some("0"), Some("   \n")),
            "http://127.0.0.1:7878"
        );
    }

    #[test]
    fn request_payloads_match_api_contract() {
        let (method, path, body) = command_request(&CliCommand::ClickRef {
            snapshot: "snap1".into(),
            ref_id: "e4".into(),
            button: Some("middle".into()),
            double: true,
        });
        assert_eq!(method, "POST");
        assert_eq!(path, "/api/desktop/click");
        assert_eq!(
            body.unwrap(),
            json!({
                "snapshot": "snap1",
                "ref": "e4",
                "button": "middle",
                "double": true
            })
        );

        let err_val = error_envelope(DesktopError::InvalidInput("bad".into()));
        assert_eq!(err_val["ok"], Value::Bool(false));
        assert_eq!(err_val["error"]["code"], json!("INVALID_INPUT"));
    }
}

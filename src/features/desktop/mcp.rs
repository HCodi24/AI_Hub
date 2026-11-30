use std::io::{self, BufRead, Write};

use serde_json::{json, Map, Value};

use super::{
    cli::{
        batch_input_error, error_envelope, execute_http, parse_args, resolve_base_url, run_steps,
        CliCommand, MAX_BATCH_STEPS,
    },
    DesktopError,
};

struct Tool {
    name: &'static str,
    description: &'static str,
    read_only: bool,
    fields: &'static [(&'static str, &'static str, bool)],
}

/// Antigravity allow-rules for every desktop tool, as `mcp(desktop/<tool>)`.
pub(crate) fn antigravity_rules() -> Vec<String> {
    TOOLS.iter().map(|tool| format!("mcp(desktop/{})", tool.name)).collect()
}

const TOOLS: &[Tool] = &[
    Tool {
        name: "status",
        description: "Check the current desktop grant and stop state.",
        read_only: true,
        fields: &[],
    },
    Tool {
        name: "windows",
        description: "List visible windows within the desktop grant.",
        read_only: true,
        fields: &[],
    },
    Tool {
        name: "snapshot",
        description: "Capture UI elements and refs. Select by app or window title, filter with find (several words as \"search|tìm kiếm\") and role (\"edit|combobox\"), or use all to include non-interactive controls. With wait (1-15 s) and find, keep looking until a match appears, e.g. after a click that loads a page.",
        read_only: true,
        fields: &[
            ("app", "string", false),
            ("window", "string", false),
            ("find", "string", false),
            ("role", "string", false),
            ("wait", "integer", false),
            ("all", "boolean", false),
            ("max", "integer", false),
        ],
    },
    Tool {
        name: "click",
        description: "Activate a control: by find (+ role, + app) with no snapshot first, or by ref and snapshot ID. find acts only when exactly one control matches; otherwise nothing happens and the candidates come back as refs. wait (1-15 s) keeps looking while the page is still loading.",
        read_only: false,
        fields: &[
            ("find", "string", false),
            ("role", "string", false),
            ("app", "string", false),
            ("wait", "integer", false),
            ("ref", "string", false),
            ("snapshot", "string", false),
        ],
    },
    Tool {
        name: "type",
        description: "Type text into the focused control, or first focus one by find (+ role, + app) or by both ref and snapshot ID.",
        read_only: false,
        fields: &[
            ("text", "string", true),
            ("find", "string", false),
            ("role", "string", false),
            ("app", "string", false),
            ("wait", "integer", false),
            ("ref", "string", false),
            ("snapshot", "string", false),
        ],
    },
    Tool {
        name: "press",
        description: "Press a key or chord such as Ctrl+A. Pass both ref and snapshot ID to target a control.",
        read_only: false,
        fields: &[
            ("key", "string", true),
            ("ref", "string", false),
            ("snapshot", "string", false),
        ],
    },
    Tool {
        name: "scroll",
        description: "Scroll a control by dx and dy increments, located by find (+ role, + app) or by ref and snapshot ID.",
        read_only: false,
        fields: &[
            ("find", "string", false),
            ("role", "string", false),
            ("app", "string", false),
            ("wait", "integer", false),
            ("ref", "string", false),
            ("snapshot", "string", false),
            ("dx", "integer", false),
            ("dy", "integer", false),
        ],
    },
    Tool {
        name: "preview",
        description: "Show the AI cursor at the center of a foreground app or, with no app specified, the primary screen, for `seconds` (1-30, default 8).",
        read_only: false,
        fields: &[("app", "string", false), ("seconds", "integer", false)],
    },
    Tool {
        name: "open",
        description: "Open or restore an installed app by its process name without .exe (notepad, chrome, msedge, ...) and verify that it reaches the foreground. Shells and system tools are refused.",
        read_only: false,
        fields: &[("app", "string", true)],
    },
    Tool {
        name: "stop",
        description: "Engage the desktop emergency stop.",
        read_only: false,
        fields: &[],
    },
    Tool {
        name: "batch",
        description: "Run up to 20 already planned steps in order in one call, so the cursor moves without pausing. Each step is an object with `tool` (any other tool name) and that tool's arguments, e.g. [{\"tool\":\"type\",\"text\":\"hi\"},{\"tool\":\"press\",\"key\":\"Enter\"}]. Stops at the first failure and reports its 1-based `step` and the completed results.",
        read_only: false,
        fields: &[("steps", "array", true)],
    },
];

impl Tool {
    fn definition(&self) -> Value {
        let properties: Map<String, Value> = self
            .fields
            .iter()
            .map(|&(name, kind, _)| {
                // Model APIs reject an array schema without `items`.
                let schema = if kind == "array" {
                    json!({ "type": "array", "items": { "type": "object" } })
                } else {
                    json!({ "type": kind })
                };
                (name.into(), schema)
            })
            .collect();
        let required: Vec<_> = self
            .fields
            .iter()
            .filter_map(|&(name, _, required)| required.then_some(name))
            .collect();
        let mut schema = json!({
            "type": "object",
            "properties": properties,
            "additionalProperties": false,
        });
        if !required.is_empty() {
            schema["required"] = json!(required);
        }
        let mut definition = json!({
            "name": self.name,
            "description": self.description,
            "inputSchema": schema,
        });
        if self.read_only {
            definition["annotations"] = json!({ "readOnlyHint": true });
        }
        definition
    }

    fn parse(&self, arguments: Option<&Value>) -> Result<CliCommand, String> {
        let empty = Map::new();
        let arguments = match arguments {
            Some(value) => value
                .as_object()
                .ok_or("Tham số công cụ phải là một đối tượng JSON.")?,
            None => &empty,
        };
        if let Some(name) = arguments
            .keys()
            .find(|name| !self.fields.iter().any(|field| field.0 == name.as_str()))
        {
            return Err(format!("Tham số không hợp lệ: '{name}'."));
        }

        let mut args = match self.name {
            "preview" if !arguments.contains_key("app") => vec!["preview".into(), "--screen".into()],
            name => vec![name.into()],
        };
        let mut positional = None;
        for &(name, kind, required) in self.fields {
            let Some(value) = arguments.get(name) else {
                if required {
                    return Err(format!("Thiếu tham số '{name}'."));
                }
                continue;
            };
            match (kind, value) {
                ("string", Value::String(value)) if self.name == "open" => args.push(value.clone()),
                ("string", Value::String(value)) if matches!(name, "text" | "key") => {
                    positional = Some(value.as_str());
                }
                ("string", Value::String(value)) => {
                    args.extend([format!("--{name}"), value.clone()]);
                }
                ("integer", Value::Number(number)) if number.is_i64() || number.is_u64() => {
                    args.extend([format!("--{name}"), value.to_string()]);
                }
                ("boolean", Value::Bool(enabled)) => {
                    if *enabled {
                        args.push(format!("--{name}"));
                    }
                }
                _ => return Err(format!("Sai kiểu dữ liệu cho tham số '{name}'.")),
            }
        }
        if let Some(value) = positional {
            args.extend(["--".into(), value.into()]);
        }
        parse_args(&args)
    }
}

pub(super) fn run() -> io::Result<()> {
    let mut stdout = io::stdout().lock();
    for line in io::stdin().lock().lines() {
        if let Some(response) = handle(&line?, |command| {
            execute_http(&resolve_base_url(), command).0
        }) {
            writeln!(stdout, "{response}")?;
            stdout.flush()?;
        }
    }
    Ok(())
}

/// Validates every step of a `batch` call before any runs, then runs them in order.
fn batch(arguments: Option<&Value>, execute: impl FnMut(&CliCommand) -> Value) -> Value {
    let steps = match arguments.and_then(Value::as_object) {
        Some(arguments) if arguments.keys().all(|key| key == "steps") => arguments.get("steps").and_then(Value::as_array),
        _ => None,
    };
    let Some(steps) = steps else {
        return batch_input_error("Cần đúng một tham số 'steps' là mảng các bước.".into(), None);
    };
    if steps.len() > MAX_BATCH_STEPS {
        return batch_input_error(
            format!("Lệnh 'batch' hỗ trợ tối đa {MAX_BATCH_STEPS} bước."),
            Some(MAX_BATCH_STEPS + 1),
        );
    }
    let mut commands = Vec::with_capacity(steps.len());
    for (index, step) in steps.iter().enumerate() {
        let mut arguments = step.as_object().cloned().unwrap_or_default();
        let name = arguments.remove("tool");
        let tool = TOOLS
            .iter()
            .find(|tool| tool.name != "batch" && Some(tool.name) == name.as_ref().and_then(Value::as_str));
        let command = match tool {
            Some(tool) => tool.parse(Some(&Value::Object(arguments))),
            None => Err("Mỗi bước cần 'tool' là tên một công cụ desktop khác 'batch'.".into()),
        };
        match command {
            Ok(command) => commands.push(command),
            Err(message) => return batch_input_error(message, Some(index + 1)),
        }
    }
    run_steps(&commands, execute)
}

fn handle(line: &str, mut execute: impl FnMut(&CliCommand) -> Value) -> Option<String> {
    // A piped first line can carry a byte-order mark; a blank line is not a message.
    let line = line.trim_start_matches('\u{feff}').trim();
    if line.is_empty() {
        return None;
    }
    let request: Value = match serde_json::from_str(line) {
        Ok(request) => request,
        Err(_) => return Some(rpc_error(&Value::Null, -32700, "Dòng JSON không hợp lệ.")),
    };
    let id = request.get("id")?;
    let params = &request["params"];
    let result = match request["method"].as_str() {
        Some("initialize") => json!({
            "protocolVersion": params["protocolVersion"].as_str().unwrap_or("2024-11-05"),
            "capabilities": { "tools": {} },
            "serverInfo": { "name": "ai-hub-desktop", "version": env!("CARGO_PKG_VERSION") },
        }),
        Some("ping") => json!({}),
        Some("tools/list") => {
            json!({ "tools": TOOLS.iter().map(Tool::definition).collect::<Vec<_>>() })
        }
        Some("tools/call") => {
            let Some(tool) = TOOLS
                .iter()
                .find(|tool| Some(tool.name) == params["name"].as_str())
            else {
                return Some(rpc_error(id, -32602, "Tên công cụ desktop không hợp lệ."));
            };
            let envelope = if tool.name == "batch" {
                batch(params.get("arguments"), &mut execute)
            } else {
                match tool.parse(params.get("arguments")) {
                    Ok(command) => execute(&command),
                    Err(message) => error_envelope(DesktopError::InvalidInput(message)),
                }
            };
            json!({
                "content": [{ "type": "text", "text": envelope.to_string() }],
                "isError": envelope["ok"].as_bool() != Some(true),
            })
        }
        _ => return Some(rpc_error(id, -32601, "Phương thức MCP không hợp lệ.")),
    };
    Some(json!({ "jsonrpc": "2.0", "id": id, "result": result }).to_string())
}

fn rpc_error(id: &Value, code: i32, message: &str) -> String {
    json!({ "jsonrpc": "2.0", "id": id, "error": { "code": code, "message": message } }).to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn reply(request: Value) -> Value {
        let line = handle(&request.to_string(), |_| {
            panic!("Unexpected desktop command")
        })
        .unwrap();
        serde_json::from_str(&line).unwrap()
    }

    #[test]
    fn initializes_with_requested_or_default_protocol() {
        let response = reply(json!({
            "jsonrpc": "2.0", "id": "init", "method": "initialize",
            "params": { "protocolVersion": "2025-03-26" },
        }));
        assert_eq!(response["id"], "init");
        assert_eq!(
            response["result"],
            json!({
                "protocolVersion": "2025-03-26",
                "capabilities": { "tools": {} },
                "serverInfo": { "name": "ai-hub-desktop", "version": env!("CARGO_PKG_VERSION") },
            })
        );
        let default = reply(json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize" }));
        assert_eq!(default["result"]["protocolVersion"], "2024-11-05");
    }

    #[test]
    fn ignores_notifications_and_answers_ping() {
        assert!(handle(
            r#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#,
            |_| { panic!("Unexpected desktop command") }
        )
        .is_none());
        let response = reply(json!({ "jsonrpc": "2.0", "id": 1, "method": "ping" }));
        assert_eq!(response["result"], json!({}));
    }

    #[test]
    fn antigravity_rules_name_every_tool_of_the_desktop_server() {
        let rules = antigravity_rules();
        assert_eq!(rules.len(), TOOLS.len());
        assert!(rules.contains(&"mcp(desktop/preview)".to_owned()));
    }

    #[test]
    fn lists_the_desktop_tools_and_schemas() {
        let response = reply(json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/list" }));
        let tools = response["result"]["tools"].as_array().unwrap();
        let names: Vec<_> = tools
            .iter()
            .map(|tool| tool["name"].as_str().unwrap())
            .collect();
        assert_eq!(
            names,
            [
                "status",
                "windows",
                "snapshot",
                "click",
                "type",
                "press",
                "scroll",
                "preview",
                "open",
                "stop",
                "batch",
            ]
        );
        for tool in &tools[..3] {
            assert_eq!(tool["annotations"]["readOnlyHint"], true);
        }
        assert!(tools[3]["inputSchema"].get("required").is_none());
    }

    #[test]
    fn click_by_find_reaches_the_cli_with_role_and_app() {
        let click = TOOLS.iter().find(|tool| tool.name == "click").unwrap();
        assert_eq!(
            click.parse(Some(&json!({ "find": "Lưu|Save", "role": "button", "app": "notepad" }))).unwrap(),
            CliCommand::ClickFind {
                locate: super::super::cli::Locate {
                    find: Some("Lưu|Save".into()),
                    role: Some("button".into()),
                    app: Some("notepad".into()),
                    wait: None,
                },
                button: None,
                double: false,
            }
        );
    }

    #[test]
    fn maps_tool_arguments_to_the_cli_and_wraps_its_envelope() {
        let request = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": "type", "arguments": { "text": "--test\n", "ref": "e2", "snapshot": "s1" } },
        });
        for ok in [true, false] {
            let envelope = json!({ "ok": ok });
            let response = handle(&request.to_string(), |command| {
                assert_eq!(
                    *command,
                    CliCommand::Type {
                        text: "--test\n".into(),
                        ref_id: Some("e2".into()),
                        snapshot: Some("s1".into()),
                        locate: None,
                    }
                );
                envelope.clone()
            })
            .unwrap();
            let response: Value = serde_json::from_str(&response).unwrap();
            assert_eq!(
                response["result"],
                json!({
                    "content": [{ "type": "text", "text": envelope.to_string() }],
                    "isError": !ok,
                })
            );
        }
    }

    #[test]
    fn reports_bad_arguments_as_tool_errors() {
        for (name, arguments) in [
            ("type", json!({ "text": 42 })),
            ("type", json!({ "text": "test", "ref": "e1" })),
            ("scroll", json!({ "dx": 1 })),
            ("click", json!({})),
            ("click", json!({ "find": "x", "ref": "e1", "snapshot": "s1" })),
            ("snapshot", json!({ "max": 0 })),
        ] {
            let response = reply(json!({
                "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": { "name": name, "arguments": arguments },
            }));
            assert_eq!(response["result"]["isError"], true);
            let text = response["result"]["content"][0]["text"].as_str().unwrap();
            let envelope: Value = serde_json::from_str(text).unwrap();
            assert_eq!(envelope["error"]["code"], "INVALID_INPUT");
        }
    }

    #[test]
    fn reports_protocol_errors() {
        let response = reply(json!({ "jsonrpc": "2.0", "id": 1, "method": "other" }));
        assert_eq!(response["error"]["code"], -32601);
        let response = reply(json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": { "name": "nope" },
        }));
        assert_eq!(response["error"]["code"], -32602);
        let invalid = handle("{", |_| panic!("Unexpected desktop command")).unwrap();
        let response: Value = serde_json::from_str(&invalid).unwrap();
        assert_eq!(response["error"]["code"], -32700);
        assert_eq!(response["id"], Value::Null);
    }

    #[test]
    fn batch_validates_every_step_then_runs_them_in_order() {
        let call = |steps: Value| {
            json!({ "jsonrpc": "2.0", "id": 1, "method": "tools/call",
                "params": { "name": "batch", "arguments": { "steps": steps } } })
            .to_string()
        };
        let mut ran = Vec::new();
        let line = handle(
            &call(json!([{ "tool": "type", "text": "hi" }, { "tool": "press", "key": "Enter" }])),
            |command| {
                ran.push(command.clone());
                json!({ "ok": true, "data": ran.len() })
            },
        )
        .unwrap();
        let response: Value = serde_json::from_str(&line).unwrap();
        let envelope: Value =
            serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(envelope, json!({ "ok": true, "data": { "results": [1, 2] } }));
        assert_eq!(ran.len(), 2);

        // A bad later step stops the batch before anything runs.
        for steps in [
            json!([{ "tool": "type", "text": "hi" }, { "tool": "batch", "steps": [] }]),
            json!([{ "tool": "type", "text": "hi" }, { "tool": "press" }]),
        ] {
            let line = handle(&call(steps), |_| panic!("no step may run")).unwrap();
            let response: Value = serde_json::from_str(&line).unwrap();
            let text = response["result"]["content"][0]["text"].as_str().unwrap();
            let envelope: Value = serde_json::from_str(text).unwrap();
            assert_eq!((envelope["error"]["code"].as_str(), envelope["error"]["step"].as_u64()), (Some("INVALID_INPUT"), Some(2)));
        }

        // A failing step reports its number and what finished before it.
        let line = handle(
            &call(json!([{ "tool": "type", "text": "hi" }, { "tool": "press", "key": "Enter" }])),
            |command| match command {
                CliCommand::Type { .. } => json!({ "ok": true, "data": "typed" }),
                _ => json!({ "ok": false, "error": { "code": "STALE_REF", "message": "x" } }),
            },
        )
        .unwrap();
        let response: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(response["result"]["isError"], true);
        let envelope: Value =
            serde_json::from_str(response["result"]["content"][0]["text"].as_str().unwrap()).unwrap();
        assert_eq!(envelope["error"]["step"], 2);
        assert_eq!(envelope["data"]["results"], json!(["typed"]));
    }

    #[test]
    fn open_passes_the_app_positionally() {
        let request = json!({
            "jsonrpc": "2.0", "id": 1, "method": "tools/call",
            "params": { "name": "open", "arguments": { "app": "chrome" } },
        });
        let mut seen = None;
        handle(&request.to_string(), |command| {
            seen = Some(command.clone());
            json!({ "ok": true })
        });
        assert_eq!(seen, Some(CliCommand::Open { app: "chrome".into() }));
    }
}

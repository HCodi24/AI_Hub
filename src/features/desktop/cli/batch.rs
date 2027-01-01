use std::io::Read;

use serde_json::{json, Value};

use super::args::parse_args;
use super::http::{execute_http, resolve_base_url};
use super::{error_envelope, CliCommand};
use crate::features::desktop::DesktopError;

pub(in crate::features::desktop) const MAX_BATCH_STEPS: usize = 20;

pub(super) fn run_batch(args: &[String]) -> (Value, i32) {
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
pub(in crate::features::desktop) fn run_steps(
    commands: &[CliCommand],
    mut execute: impl FnMut(&CliCommand) -> Value,
) -> Value {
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

pub(in crate::features::desktop) fn batch_input_error(
    message: String,
    step: Option<usize>,
) -> Value {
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

pub(super) fn parse_batch(input: &str) -> Result<Vec<CliCommand>, Value> {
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

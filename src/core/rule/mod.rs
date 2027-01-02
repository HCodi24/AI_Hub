//! Fixed rules for AI providers. One file per rule; each exposes `RULE`.
pub mod bounded_checks;
pub mod cad;
pub mod chat_questions;
pub mod component_preview;
pub mod codegraph;
pub mod deepseek;
pub mod deepseek_flash;
pub mod diagrams;
pub mod english_rules;
pub mod keep_features;
pub mod mutis_checker;
pub mod mutis_delegation;
pub mod plan_files;
pub mod preview;
pub mod project_guides;
pub mod report_unfinished;
pub mod stay_in_folder;
pub mod task_list;
pub mod test_before_done;
pub mod utf8;
pub mod write_tests;

#[cfg(test)]
mod tests;

/// Default text of `mutis.worker_rules`: every rule above, one per line.
pub fn worker_defaults() -> String {
    [
        utf8::RULE,
        keep_features::RULE,
        report_unfinished::RULE,
        bounded_checks::RULE,
        write_tests::RULE,
    ]
    .join("\n")
}

/// CodeGraph instruction and index status checked by the MutiS app itself.
pub fn codegraph_status_rule(indexed: bool, synced: bool) -> String {
    let status = if indexed { "HAS" } else { "DOES NOT HAVE" };
    let freshness = match (indexed, synced) {
        (true, true) => " The app just synced the index with the current code; do not ask to rebuild it.",
        (true, false) => " The app could not sync the index, so it may be out of date.",
        _ => " The app tried to build it and could not; tell the user.",
    };
    format!(
        "{}\nStatus checked by the MutiS app itself (not stated by the user; no need to run a command to check again): the project {status} a .codegraph folder.{freshness}",
        codegraph::RULE,
    )
}

/// First-request rules independent of whether CodeGraph is enabled.
pub fn base_first_request_rules() -> String {
    [
        test_before_done::RULE,
        stay_in_folder::RULE,
        preview::RULE,
        component_preview::RULE,
    ]
    .join("\n")
}

/// Rules attached to the first coding request of a session.
/// `codegraph`: `Some((indexed, synced))` when CodeGraph is enabled, `None` when disabled.
pub fn first_request_rules_for(codegraph: Option<(bool, bool)>) -> String {
    match codegraph {
        Some((indexed, synced)) => format!(
            "{}\n{}",
            codegraph_status_rule(indexed, synced),
            base_first_request_rules()
        ),
        None => base_first_request_rules(),
    }
}

/// Rules attached to the first coding request of a session when CodeGraph is enabled.
#[cfg(test)]
pub fn first_request_rules(indexed: bool, synced: bool) -> String {
    first_request_rules_for(Some((indexed, synced)))
}

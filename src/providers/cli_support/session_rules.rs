//! Per-session rule delivery tracker for stateful CLI providers (`codex_cli`, `antigravity_cli`).
//! Avoids repeating static `system_rules` on every turn of a resumed thread while ensuring rules are
//! re-injected on new sessions, after compaction, when rules change, or periodically.
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
};

pub const REFRESH_EVERY_TURNS: u32 = 10;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
struct Entry {
    hash: u64,
    turns_since_injection: u32,
}

fn store() -> &'static Mutex<HashMap<String, Entry>> {
    static STORE: OnceLock<Mutex<HashMap<String, Entry>>> = OnceLock::new();
    STORE.get_or_init(Mutex::default)
}

fn hash_rules(rules: &str) -> u64 {
    let mut hash: u64 = 0xcbf29ce484222325;
    for byte in rules.as_bytes() {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x100000001b3);
    }
    hash
}

/// Decides whether `rules` should be injected for this turn and updates the session tracker.
///
/// Injects full `rules` when:
/// 1. New session (`session_id.is_none()`),
/// 2. Session was just compacted or has not been seen yet,
/// 3. The rules hash changed (e.g., user toggled settings),
/// 4. At least `refresh_every` turns have passed since the last injection.
pub fn rules_for_turn_with_interval<'a>(
    session_id: Option<&str>,
    rules: Option<&'a str>,
    refresh_every: u32,
) -> Option<&'a str> {
    let rules = rules.filter(|r| !r.trim().is_empty())?;
    let hash = hash_rules(rules);
    let Some(id) = session_id else {
        return Some(rules);
    };
    let mut map = store().lock().unwrap_or_else(|e| e.into_inner());
    let refresh_every = refresh_every.max(1);
    match map.get_mut(id) {
        Some(entry) if entry.hash == hash && entry.turns_since_injection + 1 < refresh_every => {
            entry.turns_since_injection += 1;
            None
        }
        _ => {
            map.insert(
                id.to_owned(),
                Entry {
                    hash,
                    turns_since_injection: 0,
                },
            );
            Some(rules)
        }
    }
}

/// Convenience wrapper using `REFRESH_EVERY_TURNS`.
pub fn rules_for_turn<'a>(session_id: Option<&str>, rules: Option<&'a str>) -> Option<&'a str> {
    rules_for_turn_with_interval(session_id, rules, REFRESH_EVERY_TURNS)
}

/// Records that `rules` were delivered to a newly created session once its native `session_id` is known.
pub fn record_injected(session_id: &str, rules: &str) {
    if session_id.is_empty() || rules.trim().is_empty() {
        return;
    }
    store().lock().unwrap_or_else(|e| e.into_inner()).insert(
        session_id.to_owned(),
        Entry {
            hash: hash_rules(rules),
            turns_since_injection: 0,
        },
    );
}

/// Resets rule delivery state for a compacted session so the next turn re-injects full rules.
pub fn note_compacted(session_id: &str) {
    store()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(session_id);
}

/// Prepends `rules` (when present) in front of `prompt` separated by a blank line.
pub fn prepend_rules(prompt: String, rules: Option<&str>) -> String {
    match rules {
        Some(rules) if !rules.trim().is_empty() => format!("{rules}\n\n{prompt}"),
        _ => prompt,
    }
}

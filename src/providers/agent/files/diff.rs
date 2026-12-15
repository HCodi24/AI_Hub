use std::{collections::BTreeMap, fs, path::Path};

pub(in crate::providers::agent) fn line_counts(before: &str, after: &str) -> (usize, usize) {
    fn frequencies(text: &str) -> BTreeMap<&str, usize> {
        let mut counts = BTreeMap::new();
        for line in text.lines() {
            *counts.entry(line).or_insert(0) += 1;
        }
        counts
    }
    let old = frequencies(before);
    let new = frequencies(after);
    let added = new
        .iter()
        .map(|(line, count)| count.saturating_sub(old.get(line).copied().unwrap_or(0)))
        .sum();
    let removed = old
        .iter()
        .map(|(line, count)| count.saturating_sub(new.get(line).copied().unwrap_or(0)))
        .sum();
    (added, removed)
}

/// Unified diff of the files this run touched: the coordinator only reads the first few thousand characters,
/// so unchanged lines must not be in it.
pub(in crate::providers::agent) fn make_diff(root: &Path, snapshots: &BTreeMap<String, Option<String>>) -> String {
    let mut out = String::new();
    for (path, before) in snapshots {
        let after = fs::read_to_string(root.join(path)).ok();
        if *before == after {
            continue;
        }
        crate::providers::delegate::diff_section(&mut out, path, before.as_deref().map(str::as_bytes), after.as_deref().map(str::as_bytes));
        if out.len() > 20 * 1024 {
            let mut end = 20 * 1024;
            while !out.is_char_boundary(end) {
                end -= 1;
            }
            out.truncate(end);
            out.push_str("\n...[diff truncated at 20 KB]\n");
            break;
        }
    }
    out
}

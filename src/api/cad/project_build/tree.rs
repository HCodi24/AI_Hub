//! View-only grouping for older drawings. Never change the assembly or saved folders.
use serde_json::Value;
use std::collections::HashMap;

fn name(part: &Value) -> &str {
    part["name"].as_str().unwrap_or("").trim()
}

fn series(label: &str) -> Option<&str> {
    let stem = label.trim_end_matches(|c: char| c.is_ascii_digit());
    if stem.len() == label.len() || !stem.ends_with([' ', '-', '_']) {
        return None;
    }
    let stem = stem.trim_end_matches([' ', '-', '_']);
    (!stem.is_empty()).then_some(stem)
}

fn category(label: &str) -> Option<&'static str> {
    let label = label.to_lowercase();
    let words: Vec<_> = label.split(|c: char| !c.is_alphanumeric()).collect();
    let has = |terms: &[&str]| terms.iter().any(|term| words.contains(term));
    if has(&["focus", "knurl", "knurls"]) || label.contains("chỉnh nét") {
        Some("Chỉnh nét")
    } else if has(&["button", "buttons", "keys", "power", "play", "menu", "nút"]) {
        Some("Nút điều khiển")
    } else if has(&["ir", "infrared", "receiver", "sensor"]) || label.contains("cảm biến") {
        Some("Cảm biến")
    } else if has(&[
        "lens",
        "barrel",
        "objective",
        "optical",
        "aperture",
        "glass",
        "coating",
    ]) || label.contains("ống kính")
        || label.contains("retaining ring")
    {
        Some("Ống kính")
    } else if has(&["hinge", "pivot", "knob"])
        || label.contains("khớp xoay")
        || label.contains("bản lề")
    {
        Some("Khớp xoay")
    } else if has(&["stand", "foot", "feet", "pads", "support", "arm", "đế"]) {
        Some("Chân đế")
    } else if has(&["bezel", "fascia", "acoustic", "speaker", "grille", "loa"])
        || label.contains("mặt trước")
        || label.contains("front panel")
        || label.contains("front rim")
    {
        Some("Mặt trước")
    } else if has(&["housing", "body", "shell", "ventilation", "enclosure", "vỏ"]) {
        Some("Thân máy")
    } else {
        None
    }
}

pub(super) fn paths(parts: &[Value], parents: &[Option<usize>]) -> Vec<Vec<String>> {
    let optics = parts.iter().any(|p| category(name(p)) == Some("Ống kính"));
    let mut counts = HashMap::new();
    for stem in parts.iter().filter_map(|p| series(name(p))) {
        *counts.entry(stem).or_insert(0) += 1;
    }
    let mut paths: Vec<_> = parts
        .iter()
        .enumerate()
        .map(|(i, p)| {
            let mut path = Vec::new();
            let folder = p["folder"].as_str().unwrap_or("").trim();
            if !folder.is_empty() {
                path.push(folder);
            } else if parents[i].is_some() || parents.contains(&Some(i)) {
                // A broken cycle can still be present in a draft.
                let mut root = i;
                for _ in 0..parts.len() {
                    let Some(parent) = parents[root] else { break };
                    root = parent;
                }
                if parents[root].is_none() {
                    let folder = parts[root]["folder"].as_str().unwrap_or("").trim();
                    path.push(if folder.is_empty() {
                        name(&parts[root])
                    } else {
                        folder
                    });
                }
            } else if optics {
                path.extend(category(name(p)));
            }
            if let Some(stem) = series(name(p)).filter(|s| counts[s] >= 3) {
                if path.last() != Some(&stem) {
                    path.push(stem);
                }
            }
            path
        })
        .collect();
    if paths.iter().any(|p| !p.is_empty()) {
        for path in &mut paths {
            if path.is_empty() {
                path.push("Chi tiết khác");
            }
        }
    }
    paths
        .into_iter()
        .map(|path| path.into_iter().map(str::to_owned).collect())
        .collect()
}

// Explicit assembly membership takes precedence over display-only folders and guesses.
pub(super) fn assembly_paths(parts: &[Value], groups: &[Value], paths: &mut [Vec<String>]) -> Option<()> {
    if groups.is_empty() { return Some(()); }
    if groups.len() > 100 { return None; }
    let mut parents = HashMap::new();
    for g in groups {
        let id = g["id"].as_str()?;
        if id.is_empty() || id.len() > 80 || parents.insert(id, g["parent"].as_str()).is_some() {
            return None;
        }
    }
    for (p, path) in parts.iter().zip(paths) {
        let Some(mut id) = p["group"].as_str() else { continue };
        path.clear();
        loop {
            if path.len() >= groups.len() { return None; }
            path.push(id.to_owned());
            let Some(parent) = parents.get(id)? else { break };
            id = parent;
        }
        path.reverse();
    }
    Some(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn folders_mounts_and_series_are_display_only() {
        let parts = vec![
            json!({"name":"Lens","folder":"Camera"}),
            json!({"name":"Body"}),
            json!({"name":"Focus grip 01"}),
            json!({"name":"Focus grip 02"}),
            json!({"name":"Focus grip 03"}),
            json!({"name":"IR receiver"}),
            json!({"name":"Power bezel"}),
            json!({"name":"Lens barrel"}),
        ];
        let mut parents = vec![None; parts.len()];
        parents[1] = Some(0);
        let paths = paths(&parts, &parents);
        assert_eq!(paths[0], ["Camera"]);
        assert_eq!(paths[1], paths[0]);
        assert_eq!(paths[2], ["Chỉnh nét", "Focus grip"]);
        assert_eq!(paths[4], paths[2]);
        assert_eq!(paths[5], ["Cảm biến"]);
        assert_eq!(paths[6], ["Nút điều khiển"]);
        assert_eq!(paths[7], ["Ống kính"]);
    }
}

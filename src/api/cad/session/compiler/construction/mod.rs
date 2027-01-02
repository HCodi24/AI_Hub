use super::*;
mod fits;
mod profiles;
mod tray;
#[cfg(test)]
mod tests;

pub(in crate::api::cad::session) use fits::rebind;
pub(super) use fits::attach_fits;
pub(super) use profiles::{attach_profiles, check_views, OutlineIssue};

pub(super) fn requested(cmd: &V) -> bool {
    cmd.get("construction").is_some()
        || cmd["parts"]
            .as_array()
            .is_some_and(|parts| parts.iter().any(|p| p.get("openTray").is_some()))
}

pub(super) fn labels<'a>(plan: &'a V, key: &str) -> Result<Vec<&'a str>> {
    let items = plan.get(key).with_context(|| format!("{key}: missing required list"))?
        .as_array().with_context(|| format!("{key}: expected an array of strings"))?;
    ensure!(items.len() <= 100, "{key}: too many labels");
    ensure!(key != "sequence" || !items.is_empty(), "{key}: expected at least one step");
    items
        .iter()
        .enumerate()
        .map(|(i, x)| {
            x.as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.chars().count() <= 200)
                .with_context(|| format!("{key}[{i}]: expected a nonempty string up to 200 characters"))
        })
        .collect()
}

pub(super) fn normalize_names(cmd: &mut V) -> Result<()> {
    let key = |s: &str| s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase();
    let mut exact = HashSet::new();
    let mut aliases = HashMap::new();
    for part in list(&cmd["parts"])? {
        if let Some(name) = part["name"].as_str().map(str::trim) {
            exact.insert(name.to_owned());
            aliases.entry(key(name)).and_modify(|v| *v = None).or_insert(Some(name.to_owned()));
        }
    }
    let resolve = |value: &mut V| {
        if let Some(name) = value.as_str() {
            if exact.contains(name.trim()) {
                *value = json!(name.trim());
            } else if let Some(Some(unique)) = aliases.get(&key(name)) {
                *value = json!(unique);
            }
        }
    };
    let plan = &mut cmd["construction"];
    if let Some(body) = plan.get_mut("body") {
        resolve(body);
    }
    for field in ["separate", "integral"] {
        if let Some(items) = plan.get_mut(field).and_then(V::as_array_mut) {
            for item in items {
                resolve(item);
            }
        }
    }
    if let Some(fits) = plan["fits"].as_array_mut() {
        for fit in fits {
            for field in ["part", "host"] {
                if let Some(value) = fit.get_mut(field) {
                    resolve(value);
                }
            }
        }
    }
    Ok(())
}

pub(super) fn repair_names(cmd: &mut V, patch: &V) -> Result<()> {
    fields(patch, "op body separate integral names", "$.constructionRepair")?;
    ensure!(patch["op"] == "constructionRepair", "Expected constructionRepair");
    normalize_names(cmd)?;
    let mut counts = HashMap::new();
    for part in list(&cmd["parts"])? {
        let name = part["name"].as_str().unwrap_or_default().trim();
        *counts.entry(name.to_owned()).or_insert(0usize) += 1;
    }
    if patch.get("names").is_some() {
        let names = labels(patch, "names")?;
        let parts = cmd["parts"].as_array_mut().context("Missing parts")?;
        ensure!(names.len() == parts.len(), "Expected one name per part");
        for (part, name) in parts.iter_mut().zip(names) {
            let old = part["name"].as_str().unwrap_or_default().trim();
            ensure!(part.is_object() && part.get("id").is_none(), "Expected new part");
            if old != name {
                ensure!(old.is_empty() || counts[old] > 1, "Cannot rename {old}");
                part["name"] = json!(name);
            }
        }
    }
    let plan = &mut cmd["construction"];
    let body = plan["body"].as_str().unwrap_or_default().trim();
    if !body.is_empty() && counts.get(body) == Some(&1) {
        ensure!(patch["body"] == body, "Cannot replace body {body}");
    }
    for key in ["separate", "integral"] {
        let updated = labels(patch, key)?;
        for name in labels(plan, key)? {
            if name != body && counts.get(name) == Some(&1) {
                ensure!(updated.contains(&name), "Cannot change {key} role of {name}");
            }
        }
    }
    for key in ["body", "separate", "integral"] {
        plan[key] = patch.get(key).context("Incomplete name repair")?.clone();
    }
    Ok(())
}

fn fits_only(plan: &V) -> bool {
    plan.as_object().is_some_and(|p| p.len() == 1)
        && plan["fits"].as_array().is_some_and(|fits| !fits.is_empty())
}

fn check_plan(plan: &V, parts: &[V]) -> Result<()> {
    labeled_fields(
        plan,
        "body integral separate uncertain sequence views fits name",
        "$.construction",
    )?;
    let body = plan["body"].as_str().unwrap_or_default().trim();
    let lists = ["separate", "integral", "uncertain", "sequence"]
        .map(|key| labels(plan, key));
    let errors: Vec<_> = lists.iter().filter_map(|r| r.as_ref().err())
        .map(|e| format!("$.construction.{e}")).collect();
    ensure!(errors.is_empty(), "{}", errors.join("; "));
    let [separate, integral, _, _] = lists;
    let (separate, integral) = (separate?, integral?);
    use std::collections::BTreeSet;
    let mut names = BTreeSet::new();
    let mut errors = Vec::new();
    for (i, part) in parts.iter().enumerate() {
        let name = part["name"].as_str().unwrap_or_default().trim();
        if name.is_empty() {
            errors.push(format!("missing parts[{i}].name"));
        } else if !names.insert(name) {
            errors.push(format!("duplicate parts[{i}].name {name:?}"));
        }
    }
    if body.is_empty() {
        errors.push("missing body".to_owned());
    }
    let mut declared = BTreeSet::new();
    // Integral labels can describe features without their own CAD part.
    for name in std::iter::once(body).chain(separate).chain(integral.into_iter().filter(|n| names.contains(n))) {
        if !declared.insert(name) {
            errors.push(format!("duplicate declaration {name:?}"));
        }
    }
    for name in names.difference(&declared) {
        errors.push(format!("missing {name:?}"));
    }
    for name in declared.difference(&names) {
        errors.push(format!("extra {name:?}"));
    }
    ensure!(errors.is_empty(), "$.construction.names: {}", errors.join("; "));
    let main = parts
        .iter()
        .find(|p| p["name"].as_str().map(str::trim) == Some(body))
        .context("Missing body")?;
    ensure!(
        parts
            .iter()
            .all(|p| p.get("openTray").is_none() || p["name"] == main["name"]),
        "openTray must be the main body"
    );
    ensure!(
        main.get("repeat").is_none_or(|r| r == 1),
        "Expected one main body"
    );
    Ok(())
}

pub(super) fn prepare(doc: &V, cmd: &mut V) -> Result<()> {
    let parts = list(&cmd["parts"])?;
    if let Some(plan) = cmd.get("construction") {
        if fits_only(plan) && !parts.is_empty() && parts.iter().all(|p| p["id"].is_string()) {
            let mut names = HashSet::new();
            for part in parts {
                let name = part["name"].as_str().unwrap_or_default().trim();
                ensure!(!name.is_empty() && names.insert(name), "Expected unique part names");
            }
        } else {
            check_plan(plan, parts)?;
        }
    }
    ensure!(
        parts.iter().filter(|p| p.get("openTray").is_some()).count() <= 1,
        "Only one openTray body is supported"
    );
    cmd.as_object_mut()
        .context("Invalid program")?
        .remove("construction");
    tray::expand_tray(doc, cmd)
}

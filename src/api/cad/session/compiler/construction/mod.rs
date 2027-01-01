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

fn check_plan(plan: &V, parts: &[V]) -> Result<()> {
    labeled_fields(
        plan,
        "body integral separate uncertain sequence views fits name",
        "$.construction",
    )?;
    let body = plan["body"].as_str().context("Missing body")?.trim();
    let lists = ["separate", "integral", "uncertain", "sequence"]
        .map(|key| labels(plan, key));
    let errors: Vec<_> = lists.iter().filter_map(|r| r.as_ref().err())
        .map(|e| format!("$.construction.{e}")).collect();
    ensure!(errors.is_empty(), "{}", errors.join("; "));
    let [separate, integral, _, _] = lists;
    let (separate, integral) = (separate?, integral?);
    let names: HashSet<_> = parts
        .iter()
        .filter_map(|p| p["name"].as_str().map(str::trim))
        .collect();
    let mut declared: HashSet<_> = separate.iter().copied().chain([body]).collect();
    ensure!(
        integral.iter().all(|name| *name != body && !separate.contains(name)),
        "Integral features cannot also be the body or a separate part"
    );
    let unique = declared.len() == separate.len() + 1;
    // A curved handle or spout cannot be an extruded fuse: it stays its own part, see attach_fits.
    declared.extend(integral.iter().copied().filter(|name| names.contains(name)));
    ensure!(
        !body.is_empty() && unique && names == declared && names.len() == parts.len(),
        "Construction must name the body and every separate part once"
    );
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
        check_plan(plan, parts)?;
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

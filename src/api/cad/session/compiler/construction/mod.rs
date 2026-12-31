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

fn labels<'a>(plan: &'a V, key: &str) -> Result<Vec<&'a str>> {
    let items = plan[key].as_array().context("Missing construction list")?;
    ensure!(items.len() <= 100, "Construction list too long");
    items
        .iter()
        .map(|x| {
            x.as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.chars().count() <= 200)
                .context("Invalid construction label")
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
    let separate = labels(plan, "separate")?;
    let integral = labels(plan, "integral")?;
    labels(plan, "uncertain")?;
    ensure!(
        !labels(plan, "sequence")?.is_empty(),
        "Missing build sequence"
    );
    let names: HashSet<_> = parts
        .iter()
        .filter_map(|p| p["name"].as_str().map(str::trim))
        .collect();
    let declared: HashSet<_> = separate.iter().copied().chain([body]).collect();
    ensure!(
        !body.is_empty()
            && names == declared
            && names.len() == parts.len()
            && declared.len() == separate.len() + 1,
        "Construction must name the body and every separate part once"
    );
    ensure!(
        integral.iter().all(|name| !names.contains(name)),
        "Integral features must be fused with the body, not separate parts"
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

use super::*;

// Resolve names after the compiler expands repeats and openTray. Keep IDs for later edits.
pub(in super::super) fn attach_fits(cmd: &V, doc: &mut V) -> Result<()> {
    let plan = &cmd["construction"];
    if plan.is_null() {
        return Ok(());
    }
    let fits = list(&plan["fits"])?;
    let (separate, mut embedded) = if fits_only(plan) {
        (vec![], vec![])
    } else {
        (labels(plan, "separate")?, labels(plan, "integral")?)
    };
    ensure!(fits.len() <= 100, "Too many fits");
    for name in &separate {
        ensure!(
            fits.iter().any(|f| f["part"] == *name),
            "Missing construction.fits for {name}"
        );
    }
    let parts = list(&cmd["parts"])?;
    embedded.retain(|name| parts.iter().any(|p| p["name"].as_str().map(str::trim) == Some(*name)));
    if fits.is_empty() && embedded.is_empty() {
        return Ok(());
    }
    let mut ranges = HashMap::new();
    let mut end = doc["parts"].as_array().context("Missing parts")?.len();
    for raw in parts.iter().rev() {
        let name = raw["name"].as_str().context("Missing part name")?.trim();
        if let Some(id) = raw.get("id") {
            let i = list(&doc["parts"])?.iter().position(|p| p["id"] == *id)
                .context("Unknown project ID")?;
            ranges.insert(name, i..i + 1);
            ensure!(!embedded.contains(&name), "Declare fits only on new parts");
            let mut restated = fits.iter().filter(|f| f["part"] == name).peekable();
            if restated.peek().is_some() {
                ensure!(
                    restated.all(|f| f["kind"] == "contact")
                        && list(&doc["parts"][i]["fits"])?.iter()
                            .all(|f| f["kind"] == "contact" || f["kind"] == "opening"),
                    "Declare fits only on new parts"
                );
                doc["parts"][i]["fits"] = json!([]);
                doc["bindings"].as_array_mut().context("Missing bindings")?.retain(|b| {
                    b["id"] != *id || !b["field"].as_str().is_some_and(|s| s.starts_with("fits."))
                });
            }
            continue;
        }
        let start = end
            .checked_sub(raw["repeat"].as_u64().unwrap_or(1) as usize)
            .context("Invalid repeat")?;
        ranges.insert(name, start..end);
        end = start;
    }
    // Integral parts sink into the body on purpose, so the assembly check allows that overlap.
    if !embedded.is_empty() {
        let body = plan["body"].as_str().context("Missing body")?.trim();
        let host = doc["parts"][ranges.get(body).context("Missing body")?.start]["id"].clone();
        for name in embedded {
            for i in ranges.get(name).context("Missing integral part")?.clone() {
                doc["parts"][i]["fits"] = json!([{"kind":"embed","host":host}]);
            }
        }
    }
    let mut bindings = Bindings {
        vars: doc["parameters"].as_object().cloned().unwrap_or_default(),
        ..Default::default()
    };
    for (index, f) in fits.iter().enumerate() {
        fields(
            f,
            "part host kind feature depth clearance angle ventCuts slideAxis travel",
            &format!("$.construction.fits[{index}]"),
        )?;
        let name = f["part"].as_str().context("Missing fit part")?;
        let host = f["host"].as_str().context("Missing fit host")?;
        ensure!(
            (fits_only(plan) || separate.contains(&name)) && ranges.contains_key(name) && name != host,
            "Invalid fit part {name}"
        );
        let parent = ranges
            .get(host)
            .filter(|r| r.len() == 1)
            .context("Expected one receiving host")?
            .start;
        let receiver = &doc["parts"][parent];
        let host_id = receiver["id"].clone();
        for (instance, i) in ranges[name].clone().enumerate() {
            let mut resolved = f.clone();
            let id = doc["parts"][i]["id"].as_str().context("Missing part id")?;
            let slot = list(&doc["parts"][i]["fits"])?.len();
            for key in ["depth", "clearance", "travel"] {
                if let Some(value) = resolved.get_mut(key) {
                    bindings.resolve(value, id, &format!("fits.{slot}.{key}"), instance, false)?;
                }
            }
            let f = &resolved;
            let mut fit = f.clone();
            fit.as_object_mut().unwrap().remove("part");
            fit["host"] = host_id.clone();
            let kind = f["kind"].as_str().context("Missing fit kind")?;
            if kind == "contact" {
                fields(f, "part host kind", "contact")?;
            } else {
                ensure!(
                    matches!(
                        kind,
                        "through" | "clearance" | "slot" | "latch" | "opening" | "hinge"
                    ),
                    "Unknown fit kind"
                );
                let step = f["feature"]
                    .as_u64()
                    .and_then(|n| n.checked_sub(1))
                    .context("Missing receiving cut")? as usize;
                let cut = &doc["parts"][parent]["features"][step];
                ensure!(
                    cut["kind"] == "cut" && cut["sketch"].is_string(),
                    "{host} needs a receiving cut at step {}{}",
                    step + 1,
                    if cut["kind"] == "revolvecut" {
                        ": a revolvecut cannot receive a fit, use {\"kind\":\"contact\"} for a part resting on its rim"
                    } else {
                        ""
                    }
                );
                fit["sketch"] = cut["sketch"].clone();
                ensure!(
                    f["depth"].as_f64().is_some_and(|d| d > 0. && d <= 1e6),
                    "Invalid receiving depth"
                );
                if let Some(c) = f.get("clearance") {
                    ensure!(
                        c.as_f64().is_some_and(|d| (0.0..=1e6).contains(&d)),
                        "Invalid clearance"
                    );
                }
                if f.get("travel").is_some() || f.get("slideAxis").is_some() {
                    ensure!(
                        kind == "latch"
                            && matches!(f["slideAxis"].as_str(), Some("X" | "Y" | "Z"))
                            && f["travel"]
                                .as_f64()
                                .is_some_and(|d| (0.001..=1000.).contains(&d.abs())),
                        "Expected latch slideAxis and signed travel in mm"
                    );
                }
                if kind == "hinge" {
                    ensure!(
                        f["angle"]
                            .as_f64()
                            .is_some_and(|a| a != 0. && a.abs() <= 360.),
                        "Missing hinge travel"
                    );
                } else {
                    ensure!(f.get("angle").is_none(), "Only hinges have travel");
                }
            }
            let p = &mut doc["parts"][i];
            if let Some(raw) = f.get("ventCuts") {
                let vents = raw.as_array().context("Expected ventCuts list")?;
                let mut seen = HashSet::new();
                ensure!(
                    kind == "opening"
                        && (1..=32).contains(&vents.len())
                        && vents
                            .iter()
                            .all(|v| v.as_u64().is_some_and(|n| (1..=32).contains(&n)
                                && seen.insert(n)
                                && p["features"][n as usize - 1]["kind"] == "cut")),
                    "ventCuts must name distinct cuts on the covering part"
                );
            }
            if p.get("fits").is_none() {
                p["fits"] = json!([])
            }
            let entries = p["fits"].as_array_mut().context("Invalid fits")?;
            ensure!(
                entries.len() < 16 && !entries.contains(&fit),
                "Duplicate or excessive fit"
            );
            entries.push(fit.clone());
        }
    }
    let existing = doc["bindings"].as_array_mut().context("Missing bindings")?;
    ensure!(
        existing.len() + bindings.next.len() <= 3000,
        "Too many bindings"
    );
    existing.extend(bindings.next);
    Ok(())
}

// A cut's sketch UUID survives feature insertions. Never guess between
// repeated uses of the same sketch or silently retarget a deleted cut.
pub(in crate::api::cad::session) fn rebind(old: &V, new: &mut V) -> Result<()> {
    let parts = list(&new["parts"])?;
    let mut changes = vec![];
    for (i, p) in parts.iter().enumerate() {
        let Some(prior) = list(&old["parts"])?
            .iter()
            .find(|item| item["id"] == p["id"])
        else {
            continue;
        };
        for (j, fit) in list(&p["fits"])?.iter().enumerate() {
            let previous = &prior["fits"][j];
            if previous["host"] != fit["host"] || previous["sketch"] != fit["sketch"] {
                continue;
            }
            let resolve = |id: &V, n: &V, expected: Option<&V>| -> Result<V> {
                let before = list(&old["parts"])?
                    .iter()
                    .find(|v| v["id"] == *id)
                    .context("Missing original host")?;
                let after = parts
                    .iter()
                    .find(|v| v["id"] == *id)
                    .context("Missing host")?;
                if before["features"] == after["features"] {
                    return Ok(n.clone());
                }
                let idx = n
                    .as_u64()
                    .and_then(|k| k.checked_sub(1))
                    .context("Invalid cut index")? as usize;
                let cut = &before["features"][idx];
                ensure!(
                    cut["kind"] == "cut"
                        && cut["sketch"].is_string()
                        && expected.is_none_or(|s| *s == cut["sketch"]),
                    "Invalid original cut"
                );
                let matches = |v: &V| v["kind"] == "cut" && v["sketch"] == cut["sketch"];
                let mut hits = list(&after["features"])?
                    .iter()
                    .enumerate()
                    .filter(|(_, v)| matches(v));
                let (k, _) = hits.next().context("Receiving cut removed")?;
                ensure!(
                    hits.next().is_none()
                        && list(&before["features"])?
                            .iter()
                            .filter(|v| matches(v))
                            .count()
                            == 1,
                    "Ambiguous receiving cut"
                );
                Ok(json!(k + 1))
            };
            let mut updated = fit.clone();
            if let Some(n) = fit.get("feature") {
                updated["feature"] = resolve(&fit["host"], n, fit.get("sketch"))?;
            }
            if let Some(vents) = fit.get("ventCuts") {
                updated["ventCuts"] = V::Array(
                    list(vents)?
                        .iter()
                        .map(|n| resolve(&p["id"], n, None))
                        .collect::<Result<_>>()?,
                );
            }
            if updated != *fit {
                changes.push((i, j, updated))
            }
        }
    }
    for (i, j, fit) in changes {
        new["parts"][i]["fits"][j] = fit;
    }
    Ok(())
}

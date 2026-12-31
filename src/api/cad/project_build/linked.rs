use super::*;

fn point(v: &Value) -> Option<[f64; 2]> {
    serde_json::from_value(v.clone()).ok()
}

// Prepare all changed solids before emitting any frame. Dropping the trial
// discards every edit, including shared sketches and their generated meshes.
pub(super) async fn repair(input: &Input) -> Option<HashMap<usize, Solid>> {
    let mut hosts = HashMap::new();
    for (pin, p) in input.parts.iter().enumerate() {
        for fit in list(&p["fits"]) {
            if !matches!(
                fit["kind"].as_str(),
                Some("hinge" | "clearance" | "through")
            ) {
                continue;
            }
            let i = input.parts.iter().position(|h| h["id"] == fit["host"])?;
            hosts.entry(i).or_insert_with(Vec::new).push((pin, fit));
        }
    }
    if hosts.is_empty() {
        return None;
    }
    let mut group = HashMap::new();
    for (i, fits) in hosts {
        if input.cached[i] {
            continue;
        }
        let Err(error) = run(input.request(i).ok()?).await else {
            continue;
        };
        if assembly::profile_failure(&error) {
            continue;
        }
        if error["code"] != "CUT_NO_EFFECT" {
            return None;
        }
        let step = error["step"].as_u64()? as usize;
        let mut matches = fits.into_iter().filter(|(_, f)| f["feature"] == step);
        let (pin, fit) = matches.next()?;
        let p = &input.parts[i];
        let f = list(&p["features"]).get(step.checked_sub(1)?)?;
        let s = input.sketch(&f["sketch"])?;
        let strokes = list(&s["strokes"]);
        // Native stroke numbers are one-based. editable() rules out expanded grids
        // and skipped construction strokes, so this index maps directly to the sketch.
        let index = if strokes.len() == 1 {
            0
        } else {
            (error["stroke"].as_u64()? as usize).checked_sub(1)?
        };
        let circle = strokes.get(index)?;
        if matches.next().is_some()
            || pin == i
            || f["kind"] != "cut"
            || fit["sketch"] != s["id"]
            || strokes.len() > 16
            || strokes.iter().any(|stroke| stroke["kind"] != "circle")
            || !input.editable(s)
            || input.bound(&p["id"])
            || p["mount"]["fixed"] == true
            || !(f["support"].is_null() || f["support"] == "fixed" || f["support"] == "through")
        {
            return None;
        }
        group.insert(i, (step, pin, fit, s, circle, index));
    }
    if group.is_empty() {
        return None;
    }
    let mut trial = input.clone();
    let mut centers = HashMap::<String, (usize, [f64; 2])>::new();
    let mut axis: Option<[f64; 8]> = None;
    for (&i, &(step, pin, fit, s, circle, index)) in &group {
        let id = s["id"].as_str()?;
        // Every consumer must be the exact failed operation in this transaction.
        for (j, p) in input.parts.iter().enumerate() {
            for (k, f) in list(&p["features"]).iter().enumerate() {
                if f["second"] == id || (f["sketch"] == id && group.get(&j)?.0 != k + 1) {
                    return None;
                }
            }
        }
        let a = point(&circle["a"])?;
        let b = point(&circle["b"])?;
        let radius = (b[0] - a[0]).hypot(b[1] - a[1]);
        let request = |j| serde_json::from_value(input.request(j).ok()?).ok();
        let measured = native_step::bore_center(
            request(i)?,
            step,
            request(pin)?,
            group.get(&pin).map(|v| v.0 - 1),
            radius,
            fit.get("clearance").map_or(Some(0.), Value::as_f64)?,
        )
        .await?;
        let reference = axis.get_or_insert(measured);
        let dot: f64 = (5..8).map(|k| reference[k] * measured[k]).sum();
        let axial: f64 = (2..5)
            .map(|k| (measured[k] - reference[k]) * reference[k + 3])
            .sum();
        if dot.abs() < 0.99999999
            || (2..5).any(|k| (measured[k] - reference[k] - axial * reference[k + 3]).abs() > 1e-5)
        {
            return None;
        }
        let center = [measured[0], measured[1]];
        if let Some(previous) = centers.insert(id.to_owned(), (index, center)) {
            if previous != (index, center) {
                return None;
            }
        }
        let end = [center[0] + (b[0] - a[0]), center[1] + (b[1] - a[1])];
        if end.iter().any(|x| x.abs() > 1e7) {
            return None;
        }
        let sketch = trial.sketches.iter_mut().find(|v| v["id"] == id)?;
        sketch["strokes"][index]["a"] = json!(center);
        sketch["strokes"][index]["b"] = json!(end);
    }
    let mut solids = HashMap::new();
    for (i, (step, _, fit, s, _, index)) in group {
        let req = trial.request(i).ok()?;
        let removed = native_step::cut_volume(
            serde_json::from_value(req.clone()).ok()?,
            step,
            fit["depth"].as_f64()?,
        )
        .await?;
        let mut solid = run(req).await.ok()?;
        // The entire trial is verified below before publishing any sketch.
        let stroke = &trial.sketch(&s["id"])?["strokes"][index];
        solid.meta["cutCorrection"] = json!({"step":step,"id":s["id"],"method":"linked","strokeIndex":index,
            "center":stroke["a"],"end":stroke["b"],"origin":s["plane"]["origin"],
            "value":input.parts[i]["features"][step-1]["value"],"removedMm3":removed});
        solids.insert(i, solid);
    }
    let required: Vec<_> = solids.keys().copied().collect();
    assembly::verify_cut_trial(&trial, &required).await?;
    Some(solids)
}

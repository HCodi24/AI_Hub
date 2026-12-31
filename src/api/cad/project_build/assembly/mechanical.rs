use super::*;

fn movable(input: &Input, issue: &Value) -> Option<usize> {
    let i = input
        .parts
        .iter()
        .position(|p| p["id"] == issue["partId"])?;
    let p = &input.parts[i];
    (issue["locked"] == false
        && (issue["code"] == "INVALID_FIT"
            || (issue["code"] == "SOLID_OVERLAP"
                && list(&issue["fitErrors"])
                    .iter()
                    .any(|e| e["reason"] == "NO_ENTRY")
                && list(&issue["fitErrors"])
                    .iter()
                    .any(|e| e["reason"] == "CLEARANCE")))
        && p["mount"].is_null()
        && !input
            .parts
            .iter()
            .any(|q| list(&q["fits"]).iter().any(|f| f["host"] == p["id"])))
    .then_some(i)
}

fn shifted(v: &Value, delta: [f64; 3]) -> Option<Value> {
    let mut xyz: [f64; 3] = serde_json::from_value(v.clone()).ok()?;
    for k in 0..3 {
        xyz[k] += delta[k];
        if !xyz[k].is_finite() || xyz[k].abs() > 1e7 {
            return None;
        }
    }
    Some(json!(xyz))
}

// Stage independent latch movements before evaluating the door against the new obstacles.
pub(super) async fn repair(input: &Input, report: &Value) -> Option<Vec<Value>> {
    let issues = list(&report["issues"]);
    if issues.is_empty() || issues.len() > 8 {
        return None;
    }
    let mut trial = input.clone();
    let mut fixes = vec![];
    for issue in issues {
        let errors = list(&issue["fitErrors"]);
        if errors.iter().any(|e| e["reason"] == "TRAVEL") {
            continue;
        }
        let hit = errors
            .iter()
            .find(|e| e["reason"] == "DEPTH" || e["reason"] == "NO_ENTRY")?;
        if errors.iter().filter(|e| e["reason"] != "CLEARANCE").count() != 1 {
            return None;
        }
        let i = movable(input, issue)?;
        let p = &input.parts[i];
        let fit = list(&p["fits"]).get(hit["index"].as_u64()? as usize)?;
        if fit["kind"] != "latch" {
            return None;
        }
        let k = match fit["slideAxis"].as_str()? {
            "X" => 0,
            "Y" => 1,
            "Z" => 2,
            _ => return None,
        };
        let mut delta = [0.; 3];
        let travel = fit["travel"].as_f64()?;
        let missing = fit["depth"].as_f64()?
            - if hit["reason"] == "NO_ENTRY" {
                0.
            } else {
                hit["engagementMm"].as_f64()?
            };
        if missing <= 0. || missing > travel.abs() + 1e-6 {
            return None;
        }
        if hit["reason"] == "NO_ENTRY" || errors.len() > 1 {
            // The nearest material need not be the receiver. Verify each candidate
            // against the complete assembly, including the entire signed stroke.
            if issues.len() != 1 {
                return None;
            }
            let mut last = 0.;
            for distance in [
                missing,
                missing + hit["gapMm"].as_f64().unwrap_or(0.),
                (missing + travel.abs()) / 2.,
                travel.abs(),
            ] {
                if distance <= last + 1e-6 || distance > travel.abs() + 1e-6 {
                    continue;
                }
                last = distance;
                delta[k] = -travel.signum() * distance;
                let target = shifted(&p["xyz"], delta)?;
                trial.parts[i]["xyz"] = target.clone();
                let checked = check(&trial, false).await.ok()?;
                if list(&checked["issues"]).is_empty() && profiles_valid(&trial).await {
                    return Some(vec![json!({"partId":p["id"],"latchPosition":target})]);
                }
            }
            return None;
        }
        delta[k] = -travel.signum() * missing;
        let target = shifted(&p["xyz"], delta)?;
        trial.parts[i]["xyz"] = target.clone();
        fixes.push(json!({"partId":p["id"],"latchPosition":target}));
    }
    let updated;
    let current = if fixes.is_empty() {
        report
    } else {
        updated = check(&trial, true).await.ok()?;
        &updated
    };
    if list(&current["issues"]).is_empty() {
        return profiles_valid(&trial).await.then_some(fixes);
    }
    let [issue] = list(&current["issues"]) else {
        return None;
    };
    let errors = list(&issue["fitErrors"]);
    let hit = errors.iter().find(|e| e["reason"] == "TRAVEL")?;
    let i = movable(&trial, issue)?;
    if errors.len() == 2 {
        let seat = errors.iter().find(|e| e["reason"] == "CONTACT")?;
        let fit = list(&trial.parts[i]["fits"]).get(seat["index"].as_u64()? as usize)?;
        let host = trial.parts.iter().find(|q| q["id"] == fit["host"])?;
        if fit["kind"] != "opening"
            || fit["clearance"].as_f64().unwrap_or(0.) != 0.
            || !host["mount"].is_null()
            || host["yaw"].as_f64()? != 0.
        {
            return None;
        }
        let gap = seat["gapMm"].as_f64()?;
        if !(0.05..=1.).contains(&gap) {
            return None;
        }
        let sketch = trial.sketch(&fit["sketch"])?;
        let n: [f64; 3] = serde_json::from_value(sketch["plane"]["normal"].clone()).ok()?;
        if (n.iter().map(|v| v * v).sum::<f64>() - 1.).abs() > 1e-5 {
            return None;
        }
        fixes.push(move_axis(&trial, i, Some(n.map(|v| v * gap))).await?);
        return Some(fixes);
    }
    if errors.len() != 1 {
        return None;
    }
    if hit["reverseClear"] == true {
        if fixes.is_empty() {
            return None;
        }
        let [reverse] = list(&current["corrections"]) else {
            return None;
        };
        if reverse["reverseHinges"] != true || reverse["partId"] != issue["partId"] {
            return None;
        }
        flip(&mut trial.parts[i])?;
        if !list(&check(&trial, false).await.ok()?["issues"]).is_empty()
            || !profiles_valid(&trial).await
        {
            return None;
        }
        fixes.push(reverse.clone());
    } else {
        let fix = match try_axial_gap(&trial, current).await {
            Some(f) => f,
            None if hit.get("reverseShift").is_some() => move_axis(&trial, i, None).await?,
            None => return None,
        };
        fixes.push(fix);
    }
    Some(fixes)
}

fn flip(p: &mut Value) -> Option<()> {
    for f in p["fits"].as_array_mut()? {
        if f["kind"] == "hinge" {
            f["angle"] = json!(-f["angle"].as_f64()?);
        }
    }
    Some(())
}

// Move the leaf and every receiving bore together. Only unrotated host frames
// admit a direct world-to-sketch-origin translation.
async fn move_axis(input: &Input, i: usize, seat: Option<[f64; 3]>) -> Option<Value> {
    let p = &input.parts[i];
    if !p["shape"].is_null() {
        return None;
    }
    let mut holes = vec![];
    let mut seen_sketches: Vec<&Value> = vec![];
    let mut allow_reverse = true;
    for f in list(&p["fits"]) {
        if f["kind"] == "opening" || f["kind"] == "contact" {
            continue;
        }
        if matches!(f["kind"].as_str(), Some("latch" | "slot")) && !is_sliding_fit(f) {
            allow_reverse = false;
            continue;
        }
        if f["kind"] != "hinge" {
            return None;
        }
        let j = input.parts.iter().position(|q| q["id"] == f["host"])?;
        let host = &input.parts[j];
        let s = input.sketch(&f["sketch"])?;
        let strokes = list(&s["strokes"]);
        if !host["mount"].is_null()
            || host["yaw"].as_f64()? != 0.
            || input.bound(&host["id"])
            || !input.unique(&s["id"])
            || !input.editable(s)
            || strokes.is_empty()
            || !strokes.iter().all(|st| st["kind"] == "circle")
        {
            return None;
        }
        let normal: [f64; 3] = serde_json::from_value(s["plane"]["normal"].clone()).ok()?;
        let len = (normal[0] * normal[0] + normal[1] * normal[1] + normal[2] * normal[2]).sqrt();
        if len <= 1e-8 {
            return None;
        }
        let unit = normal.map(|v| v / len);
        let dedup = !seen_sketches.contains(&&s["id"]);
        if dedup {
            seen_sketches.push(&s["id"]);
        }
        holes.push((j, f, s, unit, dedup));
    }
    let normal = holes.first()?.3;
    let mut candidates: Vec<[f64; 3]> = Vec::new();
    let mut push_unique = |delta: [f64; 3]| {
        if !candidates.iter().any(|c| {
            (0..3)
                .map(|k| (c[k] - delta[k]).powi(2))
                .sum::<f64>()
                .sqrt()
                < 1e-6
        }) {
            candidates.push(delta);
        }
    };
    if let Some(d) = seat {
        push_unique(d);
        push_unique(d.map(|x| -x));
    } else {
        // When an opening lies on an inclined plane, sliding along the tangent of that plane
        // perpendicular to the hinge axis keeps the door flush on the aperture while clearing grazes.
        if let Some((n_open, open_clearance)) = list(&p["fits"]).iter().find_map(|f| {
            if f["kind"] != "opening" {
                return None;
            }
            let s = input.sketch(&f["sketch"])?;
            let n: [f64; 3] = serde_json::from_value(s["plane"]["normal"].clone()).ok()?;
            let len = (n[0] * n[0] + n[1] * n[1] + n[2] * n[2]).sqrt();
            (len > 1e-8).then(|| (n.map(|v| v / len), f["clearance"].as_f64().unwrap_or(0.)))
        }) {
            let t = [
                normal[1] * n_open[2] - normal[2] * n_open[1],
                normal[2] * n_open[0] - normal[0] * n_open[2],
                normal[0] * n_open[1] - normal[1] * n_open[0],
            ];
            let t_len = (t[0] * t[0] + t[1] * t[1] + t[2] * t[2]).sqrt();
            if t_len > 1e-6 {
                let dir = t.map(|v| v / t_len);
                for distance in [0.2, -0.2, 0.5, -0.5, 1., -1.] {
                    push_unique(dir.map(|v| v * distance));
                }
            }
            let normal_steps: &[f64] = if open_clearance > 0. {
                &[0.2, -0.2, 0.5, -0.5, 1., -1.]
            } else {
                &[0.04, -0.04]
            };
            for &distance in normal_steps {
                push_unique(n_open.map(|v| v * distance));
            }
        }
        for k in 0..3 {
            if normal[k].abs() > 1e-8 {
                continue;
            }
            for distance in [0.5, -0.5, 1., -1., 0.2, -0.2] {
                let mut delta = [0.; 3];
                delta[k] = distance;
                push_unique(delta);
            }
        }
    }
    let reverse_modes: &[bool] = if allow_reverse { &[false, true] } else { &[false] };
    for delta in candidates {
        let mut trial = input.clone();
        let target = shifted(&p["xyz"], delta)?;
        trial.parts[i]["xyz"] = target.clone();
        let mut bores = vec![];
        for &(_, _, s, n, dedup) in &holes {
            if !dedup {
                continue;
            }
            // Only the transverse displacement moves a bore. Keep its cutting depth fixed.
            let dot = (0..3).map(|k| n[k] * delta[k]).sum::<f64>();
            let offset = std::array::from_fn(|k| delta[k] - dot * n[k]);
            let origin = shifted(&s["plane"]["origin"], offset)?;
            trial.sketches.iter_mut().find(|q| q["id"] == s["id"])?["plane"]["origin"] =
                origin.clone();
            bores.push(json!({"id":s["id"],"origin":origin}));
        }
        for &reverse in reverse_modes {
            if reverse {
                flip(&mut trial.parts[i])?
            }
            let Ok(r) = check(&trial, false).await else {
                continue;
            };
            if !list(&r["issues"]).is_empty() || !profiles_valid(&trial).await {
                continue;
            }
            for &(j, f, _, _, _) in &holes {
                native_step::cut_volume(
                    serde_json::from_value(trial.request(j).ok()?).ok()?,
                    f["feature"].as_u64()? as usize,
                    f["depth"].as_f64()?,
                )
                .await?;
            }
            return Some(
                json!({"partId":p["id"],"hingePosition":target,"reverseHinges":reverse,"bores":bores}),
            );
        }
    }
    None
}

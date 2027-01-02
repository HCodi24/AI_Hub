use super::*;

pub(super) fn failed(e: &Value) -> bool {
    matches!(
        e["code"].as_str(),
        Some("NO_MATCHING_EDGE" | "FILLET_FAILED" | "CHAMFER_FAILED")
    )
}

async fn volume(mut req: Value, len: usize) -> Option<f64> {
    req["features"].as_array_mut()?.truncate(len);
    run(req).await.ok()?.meta["volume"].as_f64()
}

// Moving a terminal operation changes step numbers. Never shift referenced
// steps, and require the entire volume removed by the finish to survive.
pub(super) async fn earlier(req: &Value, start: usize, end: usize) -> Option<Solid> {
    let mut trial = req.clone();
    trial["features"].as_array_mut()?[start..=end].rotate_right(1);
    let solid = run(trial.clone()).await.ok()?;
    let removed = volume(req.clone(), start).await? - volume(trial, start + 1).await?;
    let actual = volume(req.clone(), end).await? - solid.meta["volume"].as_f64()?;
    (removed > 1e-6 && (removed - actual).abs() < 1e-6 * removed.max(1.)).then_some(solid)
}

pub(super) async fn recover(
    input: &Input,
    i: usize,
    mut req: Value,
    mut error: Value,
) -> Option<Solid> {
    let part = &input.parts[i];
    let mut fixes = Vec::new();
    let mut attempts = 0;
    loop {
        let step = error["step"].as_u64()? as usize;
        let end = step.checked_sub(1)?;
        let fs = list(&req["features"]);
        let f = fs.get(end)?;
        if !failed(&error)
            || !matches!(f["kind"].as_str(), Some("fillet" | "chamfer"))
            || input.bindings.iter().any(|b| {
                b["id"] == part["id"]
                    && b["field"]
                        .as_str()
                        .is_some_and(|v| v.starts_with(&format!("features.{end}.")))
            })
        {
            return None;
        }
        let corners = f["edges"].as_array().is_some_and(|a| {
            a.len() == 2
                || a.first()
                    .and_then(Value::as_str)
                    .is_some_and(|s| s.split('|').all(|g| g.contains('+')))
        });
        let mut start = end;
        while start > 0 && matches!(fs[start - 1]["kind"].as_str(), Some("cut" | "fuse")) {
            start -= 1
        }
        if corners && start < end && attempts < 4 && f.get("edgeBase").is_none() {
            attempts += 1;
            let before = start + 1;
            if error["code"] == "NO_MATCHING_EDGE" {
                let mut trial = req.clone();
                trial["features"][end]["edgeBase"] = json!(before);
                match run(trial.clone()).await {
                    Ok(mut solid) => {
                        fixes.push(json!({"step":step,"method":"reference","before":before}));
                        solid.meta["finishCorrections"] = json!(fixes);
                        return Some(solid);
                    }
                    Err(e) if failed(&e) && e["step"].as_u64()? > step as u64 => {
                        fixes.push(json!({"step":step,"method":"reference","before":before}));
                        req = trial;
                        error = e;
                        continue;
                    }
                    _ => {}
                }
            }
            if step == fs.len()
                && !input.bindings.iter().any(|b| b["id"] == part["id"])
                && !input
                    .parts
                    .iter()
                    .any(|p| list(&p["fits"]).iter().any(|fit| fit["host"] == part["id"]))
                && part.get("profileLocks").is_none()
            {
                if let Some(mut solid) = earlier(&req, start, end).await {
                    fixes.push(json!({"step":step,"method":"move","before":before}));
                    solid.meta["finishCorrections"] = json!(fixes);
                    return Some(solid);
                }
            }
        }
        if f["optional"] != true || f["suppressed"] == true
            || !list(&part["profileLocks"]).is_empty()
            || input.parts.iter().enumerate().any(|(j, p)| {
                list(&p["fits"]).iter().any(|fit| {
                    (j == i || fit["host"] == part["id"]) && fit["kind"] != "contact"
                })
            })
        {
            return None;
        }
        req["features"][end]["suppressed"] = json!(true);
        fixes.push(json!({"step":step,"method":"suppress"}));
        match run(req.clone()).await {
            Ok(mut solid) => {
                solid.meta["finishCorrections"] = json!(fixes);
                return Some(solid);
            }
            Err(e) if e["step"].as_u64()? > step as u64 => error = e,
            _ => return None,
        }
    }
}

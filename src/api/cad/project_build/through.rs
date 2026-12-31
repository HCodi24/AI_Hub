use super::{json, list, run, Input, Solid, Value};

// Signed distances along the sketch normal before assembly transforms.
// Only a straight extrusion followed by cuts has a known stock interval.
fn interval(input: &Input, part: &Value, index: usize) -> Option<[f64; 2]> {
    let features = list(&part["features"]);
    let base = features.first()?;
    let cut = features.get(index)?;
    if !part["shape"].is_null()
        || base["kind"] != "extrude"
        || cut["kind"] != "cut"
        || features[1..index].iter().any(|f| f["kind"] != "cut")
        || ![base, cut]
            .iter()
            .all(|f| f["support"].is_null() || f["support"] == "fixed")
    {
        return None;
    }
    let a = &input.sketch(&base["sketch"])?["plane"];
    let b = &input.sketch(&cut["sketch"])?["plane"];
    if a["normal"] != b["normal"] {
        return None;
    }
    let vector = |v: &Value| serde_json::from_value::<[f64; 3]>(v.clone()).ok();
    let (n, x, y) = (
        vector(&a["normal"])?,
        vector(&a["origin"])?,
        vector(&b["origin"])?,
    );
    if (n.iter().map(|v| v * v).sum::<f64>() - 1.).abs() > 1e-8 {
        return None;
    }
    let start: f64 = (0..3).map(|k| (x[k] - y[k]) * n[k]).sum();
    let end = start + base["value"].as_f64()?;
    Some([start.min(end), start.max(end)])
}

pub(super) async fn recover(
    input: &Input,
    i: usize,
    step: usize,
    error: &mut Value,
) -> Option<Solid> {
    let part = &input.parts[i];
    let mut index = step.checked_sub(1)?;
    let features = list(&part["features"]);
    let span = interval(input, part, index)?;
    error["stockAlongNormalMm"] = json!(span);
    if !part["mount"].is_null()
        || input.bound(&part["id"])
        || !list(&part["fits"]).is_empty()
        || !list(&part["profileLocks"]).is_empty()
        || input
            .parts
            .iter()
            .any(|q| list(&q["fits"]).iter().any(|f| f["host"] == part["id"]))
    {
        return None;
    }
    let mut request = input.request(i).ok()?;
    let mut changes = vec![];
    // Bound replay cost and commit only when all later features also build.
    for _ in 0..4 {
        let cut = features.get(index)?;
        let s = input.sketch(&cut["sketch"])?;
        let [lo, hi] = interval(input, part, index)?;
        let value = cut["value"].as_f64()?;
        let thickness = hi - lo;
        if !input.editable(s)
            || !input.unique(&s["id"])
            || cut["suppressed"] == true
            || thickness < 0.001
            || (value.abs() - thickness).abs() > 1e-6
        {
            return None;
        }
        // The sketch must be on or outside an end face. Do not infer blind depths.
        let travel = if lo >= -1e-6 {
            hi
        } else if hi <= 1e-6 {
            lo
        } else {
            return None;
        };
        if travel.abs() > 2. * thickness + 1e-6 || (travel - value).abs() < 1e-6 {
            return None;
        }
        let mut prefix = request.clone();
        prefix["features"].as_array_mut()?.truncate(index);
        let before = run(prefix).await.ok()?.meta["volume"].as_f64()?;
        request["features"][index]["value"] = json!(travel);
        let mut prefix = request.clone();
        prefix["features"].as_array_mut()?.truncate(index + 1);
        let after = run(prefix).await.ok()?;
        let removed = before - after.meta["volume"].as_f64()?;
        if removed <= 1e-6 || removed >= before {
            return None;
        }
        let method = if travel.signum() != value.signum() {
            "reverse"
        } else {
            "extend"
        };
        changes.push(json!({"step":index+1,"id":s["id"],"method":method,
            "origin":s["plane"]["origin"],"value":travel,"removedMm3":removed}));
        let result = if index + 1 == features.len() {
            Ok(after)
        } else {
            run(request.clone()).await
        };
        match result {
            Ok(mut solid) => {
                solid.meta["cutCorrections"] = Value::Array(changes);
                return Some(solid);
            }
            Err(next) if next["code"] == "CUT_NO_EFFECT" => {
                let next_index = (next["step"].as_u64()? as usize).checked_sub(1)?;
                if next_index <= index {
                    return None;
                }
                index = next_index;
            }
            Err(_) => return None,
        }
    }
    None
}

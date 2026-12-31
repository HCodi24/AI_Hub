use super::{json, list, run, Bytes, Input, Solid, Value};

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn reversed_through_cuts_are_atomic() {
    let sketch = |id: &str, x: f64, size: f64| {
        json!({"id":id,
        "plane":{"label":"XZ","normal":[0,-1,0],"origin":[0,10,0]},
        "strokes":[{"kind":"rect","a":[x,x],"b":[x+size,x+size],"width":1,"sides":6,"sweep":90}]})
    };
    let mut input: Input = serde_json::from_value(json!({"repair":true,
        "sketches":[sketch("base",0.,20.),sketch("a",2.,3.),sketch("b",10.,4.)],
        "parts":[{"id":"p","xyz":[0,0,0],"yaw":0,"features":[
            {"kind":"extrude","sketch":"base","value":10},
            {"kind":"cut","sketch":"a","value":-10},
            {"kind":"cut","sketch":"b","value":-10}]}]}))
    .unwrap();
    async fn build(v: &Input) -> Result<Solid, Value> {
        super::build_part(v, 0).await
    }
    let solid = build(&input).await.unwrap();
    assert_eq!(list(&solid.meta["cutCorrections"]).len(), 2);
    assert!((solid.meta["volume"].as_f64().unwrap() - 3750.).abs() < 1e-5);
    input.repair = false;
    assert_eq!(build(&input).await.err().unwrap()["code"], "CUT_NO_EFFECT");
    input.repair = true;
    input.sketches[1]["plane"]["origin"][1] = json!(11);
    let extended = build(&input).await.unwrap();
    assert_eq!(extended.meta["cutCorrections"][0]["value"], 11.);
    input.bindings.push(json!({"id":"b"}));
    assert_eq!(build(&input).await.err().unwrap()["step"], 2);
    input.bindings.clear();
    input.parts[0]["features"][1]["value"] = json!(-2);
    assert_eq!(build(&input).await.err().unwrap()["code"], "CUT_NO_EFFECT");
}

// A failed part never becomes ready. Send only the mesh, never its STEP archive.
pub(super) async fn prefix(input: &Input, i: usize, error: &Value) -> Option<(Value, Bytes)> {
    let step = (error["step"].as_u64()? as usize).checked_sub(1)?;
    let mut trial = input.clone();
    let part = &mut trial.parts[i];
    if step == 0 && part["shape"].is_null() {
        return None;
    }
    let features = part["features"].as_array_mut()?;
    if step >= features.len() {
        return None;
    }
    features.truncate(step);
    let solid = run(trial.request(i).ok()?).await.ok()?;
    let start = solid.meta["stepSize"].as_u64()? as usize;
    let meta = json!({"step":step,"bounds":solid.meta["bounds"],"volume":solid.meta["volume"]});
    (start < solid.data.len()).then(|| (meta, solid.data.slice(start..)))
}

pub(super) fn apply(input: &mut Input, i: usize, change: &Value) {
    input.parts[i]["features"] = change["features"].clone();
    for s in list(&change["sketches"]) {
        if let Some(old) = input.sketches.iter_mut().find(|v| v["id"] == s["id"]) {
            *old = s.clone();
        } else {
            input.sketches.push(s.clone());
        }
    }
}

fn overlaps(a: &Value, b: &Value) -> Option<bool> {
    for k in 0..2 {
        let (x, y) = (a["a"][k].as_f64()?, a["b"][k].as_f64()?);
        let (u, v) = (b["a"][k].as_f64()?, b["b"][k].as_f64()?);
        if x.max(y) < u.min(v) || u.max(v) < x.min(y) {
            return Some(false);
        }
    }
    Some(true)
}

// Only split the last, independent shallow cut. Never renumber a downstream feature.
pub(super) async fn groove(input: &Input, i: usize, step: usize, error: &Value) -> Option<Solid> {
    let p = &input.parts[i];
    let mut features = list(&p["features"]).to_vec();
    let cut = features.last()?.clone();
    let depth = cut["value"].as_f64()?.abs();
    let s = input.sketch(&cut["sketch"])?;
    if step != features.len()
        || cut["kind"] != "cut"
        || depth == 0.
        || depth > 1.
        || !(cut["support"].is_null() || cut["support"] == "fixed")
        || !p["mount"].is_null()
        || input.bound(&p["id"])
        || !input.editable(s)
        || !input.unique(&s["id"])
        || !list(&p["fits"]).is_empty()
        || !list(&p["profileLocks"]).is_empty()
        || input
            .parts
            .iter()
            .any(|q| list(&q["fits"]).iter().any(|f| f["host"] == p["id"]))
    {
        return None;
    }
    let mut strokes = list(&s["strokes"]).to_vec();
    let index = (error["stroke"].as_u64()? as usize).checked_sub(1)?;
    if index >= strokes.len() || strokes.iter().any(|r| r["kind"] != "rect") {
        return None;
    }
    let target = strokes.remove(index);
    // A missed decorative line should not be moved onto a different surface.
    // Never discard a successful contour in the same sketch.
    if cut["optional"] == true && strokes.is_empty() {
        let mut request = input.request(i).ok()?;
        request["features"][step - 1]["suppressed"] = json!(true);
        let mut solid = run(request).await.ok()?;
        solid.meta["finishCorrections"] = json!([{"step":step,"method":"suppress"}]);
        solid.meta["warnings"] = json!([{"step":step,"code":"COSMETIC_CUT_SKIPPED"}]);
        return Some(solid);
    }
    // Nested rectangles can define islands. Splitting them changes the cut.
    if strokes.iter().any(|r| overlaps(r, &target) != Some(false)) {
        return None;
    }
    let vector = |v: &Value| serde_json::from_value::<[f64; 3]>(v.clone()).ok();
    let normal = vector(&s["plane"]["normal"])?;
    let delta = vector(&error["nearest"]["delta"])?;
    let mut origin = vector(&s["plane"]["origin"])?;
    let dot = |a: [f64; 3], b: [f64; 3]| (0..3).map(|k| a[k] * b[k]).sum::<f64>();
    let gap = dot(delta, delta).sqrt();
    let axial = dot(normal, delta);
    if !(1e-6..=1.).contains(&gap)
        || axial.abs() < 0.9 * gap
        || (dot(normal, normal) - 1.).abs() > 1e-5
    {
        return None;
    }
    // Intersect the cutter axis with the tangent plane at the nearest point.
    let shift = gap * gap / axial + axial.signum() * depth;
    for k in 0..3 {
        origin[k] += normal[k] * shift;
        if origin[k].abs() > 1e7 {
            return None;
        }
    }
    let mut moved = s.clone();
    moved["plane"]["origin"] = json!(origin);
    moved["strokes"] = json!([target]);
    let mut sketches = vec![];
    if !strokes.is_empty() {
        if features.len() >= 32 || input.sketches.len() >= 100 {
            return None;
        }
        let mut kept = s.clone();
        kept["strokes"] = Value::Array(strokes);
        sketches.push(kept);
        moved["id"] = json!(uuid::Uuid::new_v4());
        let mut extra = cut.clone();
        extra["sketch"] = moved["id"].clone();
        features.push(extra);
    }
    sketches.push(moved);
    let change = json!({"step":step,"id":s["id"],"features":features,"sketches":sketches});
    let mut trial = input.clone();
    apply(&mut trial, i, &change);
    // A single native replay must validate every cut, including the isolated groove.
    let mut solid = run(trial.request(i).ok()?).await.ok()?;
    solid.meta["grooveCorrection"] = change;
    Some(solid)
}

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn cosmetic_cut_requires_explicit_opt_in_and_no_functional_links() {
    let mut input: Input = serde_json::from_value(json!({"repair":true,
        "parts":[{"id":"body","xyz":[0,0,0],"yaw":0,"shape":{"kind":"box","length":40,"width":30,"height":5},
          "features":[{"kind":"cut","value":0.2,"sketch":"seam"}]}],
        "sketches":[{"id":"seam","plane":{"origin":[0,0,8],"normal":[0,0,1]},
          "strokes":[{"kind":"rect","a":[1,2],"b":[35,2.5],"width":1,"sides":6,"sweep":90}]}]})).unwrap();
    let build = super::build_part;
    assert_eq!(
        build(&input, 0).await.err().unwrap()["code"],
        "CUT_NO_EFFECT"
    );
    input.parts[0]["features"][0]["optional"] = json!(true);
    let solid = build(&input, 0).await.unwrap();
    assert_eq!(solid.meta["warnings"][0]["code"], "COSMETIC_CUT_SKIPPED");
    assert!((solid.meta["volume"].as_f64().unwrap() - 6000.).abs() < 1e-5);
    input.parts[0]["fits"] = json!([{"kind":"contact","host":"base"}]);
    assert_eq!(
        build(&input, 0).await.err().unwrap()["code"],
        "CUT_NO_EFFECT"
    );
}

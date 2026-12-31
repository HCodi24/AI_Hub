use super::*;

/// "rod": a member between two points with its own radius at each end (splayed or tapered legs, struts, handles).
/// Stored as two round sketches and a loft, so it stays editable. `web/src/lib/cad/cad-program/compiler.ts` mirrors this.
pub(super) fn rod(
    b: &mut Bindings,
    data: &mut V,
    parts: &[V],
    prior: Option<usize>,
    sketches: &mut Vec<V>,
    index: usize,
    title: &str,
) -> Result<()> {
    let spec = data["rod"].clone();
    let moved = data["xyz"]
        .as_array()
        .is_some_and(|a| a.iter().any(|v| v.as_f64() != Some(0.0)));
    ensure!(
        !data["shape"].is_object() && !moved && data["yaw"].as_f64().is_none_or(|y| y == 0.0),
        "Thanh (rod) đặt bằng from/to, không dùng shape, xyz hay yaw."
    );
    let num = |v: &V| -> Result<f64> {
        match v.as_str() {
            Some(expr) => evaluate(expr, &b.vars, index),
            None => v.as_f64().context("Invalid rod number"),
        }
    };
    let point = |v: &V| -> Result<Vec<f64>> {
        let p = list(v)?.iter().map(num).collect::<Result<Vec<_>>>()?;
        ensure!(p.len() == 3, "Invalid rod point");
        Ok(p)
    };
    let (from, to) = (point(&spec["from"])?, point(&spec["to"])?);
    let axis: Vec<f64> = to.iter().zip(&from).map(|(a, b)| a - b).collect();
    let length = axis.iter().map(|v| v * v).sum::<f64>().sqrt();
    ensure!(length >= 0.001, "Hai đầu thanh phải ở hai chỗ khác nhau.");
    // Within 20° of a world axis the ends are cut flat to it, so splayed feet stand flat.
    let flat = 20f64.to_radians().cos();
    let normal: Vec<f64> = match axis.iter().position(|v| v.abs() / length >= flat) {
        Some(main) => (0..3).map(|k| if k == main { 1.0 } else { 0.0 }).collect(),
        None => axis.iter().map(|v| v / length).collect(),
    };
    let wide = spec.get("radius2").unwrap_or(&spec["radius"]).clone();
    ensure!(
        num(&spec["radius"])? > 0.0 && num(&wide)? > 0.0,
        "Bán kính thanh phải lớn hơn 0."
    );
    let old = prior
        .and_then(|p| parts[p]["features"].as_array())
        .filter(|f| f.first().is_some_and(|x| x["kind"] == "loft"))
        .cloned()
        .unwrap_or_default();
    let mut ends = Vec::new();
    for (key, end, radius, number) in [
        ("sketch", "from", spec["radius"].clone(), 1),
        ("second", "to", wide, 2),
    ] {
        let found = old
            .first()
            .and_then(|f| f[key].as_str())
            .filter(|id| {
                !parts.iter().enumerate().any(|(n, p)| {
                    Some(n) != prior
                        && p["features"].as_array().is_some_and(|fs| {
                            fs.iter().any(|f| f["sketch"] == **id || f["second"] == **id)
                        })
                })
            })
            .and_then(|id| sketches.iter().position(|s| s["id"] == id));
        ensure!(
            found.is_some() || sketches.len() < 100,
            "Mỗi thanh dùng 2 Sketch, tối đa 100 Sketch: hãy bớt thanh."
        );
        let label = display_name(&json!(format!("{title} · đầu {number}")));
        let mut section = json!({"name":label,
            "plane":{"label":"Đầu thanh","origin":spec[end],"normal":normal},
            "strokes":[{"kind":"circle","a":[0,0],"b":[radius,0],"construction":false,"sides":6,"width":1,"sweep":90}]});
        let id = match found {
            Some(at) => sketches[at]["id"].as_str().context("id")?.to_owned(),
            None => Uuid::new_v4().to_string(),
        };
        b.next.retain(|x| x["id"] != id);
        b.resolve(&mut section, &id, "", index, false)?;
        b.touched.insert(id.clone());
        match found {
            Some(at) => {
                let sketch = sketches[at].as_object_mut().context("Invalid sketch")?;
                sketch.remove("constraints");
                sketch.remove("outline");
                merge(&mut sketches[at], &section)?;
            }
            None => {
                section["id"] = json!(id);
                sketches.push(section);
            }
        }
        ends.push(id);
    }
    // Operations given with the rod (or kept from before) apply after the loft.
    let mut features = vec![json!({"kind":"loft","sketch":ends[0],"second":ends[1]})];
    match data.get("features") {
        Some(more) => features.extend_from_slice(list(more)?),
        None => features.extend(old.into_iter().skip(1)),
    }
    data["features"] = V::Array(features);
    data["shape"] = V::Null;
    let map = data.as_object_mut().context("Invalid part")?;
    for key in ["rod", "xyz", "yaw"] {
        map.remove(key);
    }
    Ok(())
}

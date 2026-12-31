use super::*;

pub(super) fn allowed(part: &V) -> Result<&'static str> {
    Ok(match part["op"].as_str() {
        Some("box") => "op center axis size depth repeat name color folder group append",
        Some("cylinder") => "op center axis radius depth repeat name color folder group append",
        Some("ring") => "op center axis outer inner depth repeat name color folder group append",
        _ => bail!("Expected box, cylinder or ring"),
    })
}

fn plane(label: &V, offset: &V) -> Result<V> {
    let (origin, normal) = match label.as_str() {
        Some("XY") => (json!([0, 0, offset]), [0, 0, 1]),
        Some("XZ") => (json!([0, offset, 0]), [0, -1, 0]),
        Some("YZ") => (json!([offset, 0, 0]), [1, 0, 0]),
        _ => bail!("Expected XY, XZ or YZ"),
    };
    Ok(json!({"label":label,"origin":origin,"normal":normal}))
}

pub(super) fn prepare(cmd: &V) -> Result<V> {
    let mut out = cmd.clone();
    let map = out.as_object_mut().context("Expected program")?;
    let templates = map.remove("templates").unwrap_or_else(|| json!({}));
    let templates = templates.as_object().context("Invalid templates")?;
    ensure!(templates.len() <= 100, "Too many templates");
    for t in templates.values() {
        let keys = if t.get("op").is_some() { allowed(t)? } else { "color folder" };
        fields(t, keys, "template")?;
    }
    let mut budget = 512000usize - cmd.to_string().len();
    if let Some(parts) = out["parts"].as_array_mut() {
        for part in parts {
            if let Some(key) = part.get("use") {
                let t = templates
                    .get(key.as_str().context("Invalid template")?)
                    .context("Unknown template")?;
                budget = budget
                    .checked_sub(t.to_string().len())
                    .context("Expanded program too large")?;
                let mut expanded = t.clone();
                part.as_object_mut().unwrap().remove("use");
                merge(&mut expanded, part)?;
                *part = expanded;
            }
        }
    }
    let default = out.as_object_mut().unwrap().remove("defaultPlane");
    if let Some(label) = &default {
        plane(label, &json!(0))?;
    }
    if let Some(sketches) = out["sketches"].as_array_mut() {
        for s in sketches {
            let label = s.get("plane").or_else(|| {
                if s.get("id").is_none() {
                    default.as_ref()
                } else {
                    None
                }
            });
            if label.is_some_and(V::is_string) || s.get("offset").is_some() {
                ensure!(
                    label.is_some() || s.get("id").is_none(),
                    "Specify plane when editing offset"
                );
                let p = plane(
                    label.unwrap_or(&json!("XY")),
                    s.get("offset").unwrap_or(&json!(0)),
                )?;
                s.as_object_mut().unwrap().remove("offset");
                s["plane"] = p;
            }
        }
    }
    Ok(out)
}

fn scaled(x: &V, factor: f64) -> Result<V> {
    if let Some(n) = x.as_f64() {
        return Ok(json!(n * factor));
    }
    let expr = x
        .as_str()
        .and_then(|v| v.strip_prefix('='))
        .context("Expected dimension")?;
    Ok(json!(format!("=({expr})*{factor}")))
}

// Use the regular binding paths so parameter changes survive saving and reopening.
pub(super) fn build(b: &mut Bindings, data: &mut V, sketches: &mut Vec<V>, i: usize) -> Result<()> {
    ensure!(sketches.len() < 100, "Too many sketches");
    let label = match data.get("axis").unwrap_or(&json!("Z")).as_str() {
        Some("X") => "YZ",
        Some("Y") => "XZ",
        Some("Z") => "XY",
        _ => bail!("Invalid primitive axis"),
    };
    let mut p = plane(&json!(label), &json!(0))?;
    if let Some(center) = data.get("center") {
        ensure!(list(center)?.len() == 3, "Expected XYZ center");
        p["origin"] = center.clone();
    }
    let number = |v: &V| -> Result<f64> {
        if let Some(n) = v.as_f64() {
            return Ok(n);
        }
        evaluate(
            v.as_str().context("Missing primitive dimension")?,
            &b.vars,
            i,
        )
    };
    ensure!(number(&data["depth"])?.abs() >= 0.001, "Invalid depth");
    let depth = if label == "XZ" {
        scaled(&data["depth"], -1.)?
    } else {
        data["depth"].clone()
    };
    let mut strokes = vec![];
    if data["op"] == "box" {
        let size = list(&data["size"])?;
        ensure!(
            size.len() == 2 && number(&size[0])? >= 0.001 && number(&size[1])? >= 0.001,
            "Expected positive box size"
        );
        let corner = |f| -> Result<V> { Ok(json!([scaled(&size[0], f)?, scaled(&size[1], f)?])) };
        strokes.push(json!({"kind":"rect","a":corner(-0.5)?,"b":corner(0.5)?}));
    } else {
        let radii: &[&str] = if data["op"] == "ring" {
            &["outer", "inner"]
        } else {
            &["radius"]
        };
        let mut previous = f64::INFINITY;
        for &key in radii {
            let r = number(&data[key])?;
            ensure!(
                r >= 0.001 && r < previous,
                "Expected positive descending radii"
            );
            previous = r;
            strokes.push(json!({"kind":"circle","a":[0,0],"b":[data[key],0]}));
        }
    }
    for s in &mut strokes {
        merge(
            s,
            &json!({"construction":false,"sides":6,"width":1,"sweep":90}),
        )?;
    }
    let id = Uuid::new_v4().to_string();
    let mut sketch =
        json!({"id":id,"name":format!("Sketch {}",sketches.len()+1),"plane":p,"strokes":strokes});
    b.resolve(&mut sketch, &id, "", i, false)?;
    sketches.push(sketch);
    data.as_object_mut()
        .unwrap()
        .retain(|k, _| matches!(k.as_str(), "name" | "color" | "folder" | "group" | "append"));
    data["features"] = json!([{"kind":"extrude","sketch":id,"value":depth}]);
    Ok(())
}

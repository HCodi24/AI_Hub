use super::{evaluate, fields, list, Map, Result, V};
use anyhow::{ensure, Context};
use serde_json::json;
mod path;

// Keep generated coordinates as expressions until Bindings::resolve assigns final paths.
fn term(v: &V) -> Result<String> {
    if let Some(x) = v.as_str().and_then(|s| s.strip_prefix('=')) {
        ensure!(!x.is_empty() && x.len() < 128, "Invalid dimension");
        return Ok(format!("({x})"));
    }
    let n = v.as_f64().context("Expected a dimension or =expression")?;
    ensure!(n.abs() <= 1e7, "Dimension out of range");
    Ok(format!("{n}"))
}

fn calc(a: &V, op: char, b: &V) -> Result<V> {
    if let (Some(x), Some(y)) = (a.as_f64(), b.as_f64()) {
        let n = match op {
            '+' => x + y,
            '-' => x - y,
            '*' => x * y,
            _ => unreachable!(),
        };
        ensure!(n.abs() <= 1e7, "Dimension out of range");
        return Ok(json!(n));
    }
    Ok(json!(format!("={}{op}{}", term(a)?, term(b)?)))
}

fn number(v: &V, vars: &Map<String, V>) -> Result<f64> {
    if let Some(n) = v.as_f64() {
        return Ok(n);
    }
    evaluate(v.as_str().context("Expected dimension")?, vars, 0)
}

fn rounded(s: &V, vars: &Map<String, V>) -> Result<Vec<V>> {
    fields(s, "kind a b radius", "roundedRect")?;
    ensure!(
        list(&s["a"])?.len() == 2 && list(&s["b"])?.len() == 2,
        "Expected two corners"
    );
    let (x, y, w, h, r) = (&s["a"][0], &s["a"][1], &s["b"][0], &s["b"][1], &s["radius"]);
    let radius = number(r, vars)?;
    ensure!(
        radius >= 0.001
            && number(w, vars)? - number(x, vars)? >= 2. * radius + 0.001
            && number(h, vars)? - number(y, vars)? >= 2. * radius + 0.001,
        "roundedRect requires ordered corners and 2R smaller than each side"
    );
    let (l, b, right, t) = (
        calc(x, '+', r)?,
        calc(y, '+', r)?,
        calc(w, '-', r)?,
        calc(h, '-', r)?,
    );
    // Each CCW quarter arc starts at the end of the preceding tangent.
    let mut out = vec![];
    for (start, end, center) in [
        (json!([l, y]), json!([right, y]), json!([right, b])),
        (json!([w, b]), json!([w, t]), json!([right, t])),
        (json!([right, h]), json!([l, h]), json!([l, t])),
        (json!([x, t]), json!([x, b]), json!([l, b])),
    ] {
        out.push(json!({"kind":"line","a":start,"b":end}));
        out.push(json!({"kind":"arc","a":center,"b":end,"sweep":90}));
    }
    Ok(out)
}

pub(super) fn expand(strokes: &mut Vec<V>, vars: &Map<String, V>, constrained: bool) -> Result<()> {
    if strokes.iter().any(path::command) {
        ensure!(!constrained, "Use explicit contours with sketch constraints");
        *strokes = path::expand(strokes)?;
    }
    if !strokes.iter().any(|s| {
        s["kind"] == "hole"
            || s["kind"] == "roundedRect"
            || ["stagger", "mirrorU", "mirrorV"]
                .iter()
                .any(|k| s.get(*k).is_some())
    }) {
        return Ok(());
    }
    ensure!(
        !constrained,
        "Use explicit contours with sketch constraints"
    );
    for mut s in std::mem::take(strokes) {
        if s["kind"] == "roundedRect" {
            strokes.extend(rounded(&s, vars)?);
            continue;
        }
        let hole = s["kind"] == "hole";
        if !hole
            && s.get("stagger").is_none()
            && s.get("mirrorU").is_none()
            && s.get("mirrorV").is_none()
        {
            strokes.push(s);
            continue;
        }
        ensure!(list(&s["a"])?.len() == 2, "Expected a 2D start");
        if hole {
            fields(&s, "kind a diameter grid stagger mirrorU mirrorV", "hole")?;
            ensure!(
                number(&s["diameter"], vars)? >= 0.002,
                "Invalid hole diameter"
            );
            let r = calc(&s["diameter"], '*', &json!(0.5))?;
            s["kind"] = json!("circle");
            s["b"] = json!([calc(&s["a"][0], '+', &r)?, s["a"][1]]);
            s.as_object_mut().unwrap().remove("diameter");
        }
        ensure!(
            matches!(s["kind"].as_str(), Some("circle" | "slot" | "rect"))
                && list(&s["b"])?.len() == 2,
            "Only circles, rectangles and slots can use a compact pattern"
        );
        let obj = s.as_object_mut().unwrap();
        let stagger = obj.remove("stagger");
        let mirrors = [obj.remove("mirrorU"), obj.remove("mirrorV")];
        let mut group = vec![];
        if let Some(offset) = stagger {
            ensure!(list(&s["grid"])?.len() == 4, "stagger requires grid");
            let rows = s["grid"][1]
                .as_u64()
                .filter(|n| (2..=100).contains(n))
                .context("stagger requires 2..100 literal rows")?;
            let pitch = s["grid"][3].clone();
            s["grid"][3] = calc(&pitch, '*', &json!(2))?;
            let mut odd = s.clone();
            for key in ["a", "b"] {
                odd[key][0] = calc(&s[key][0], '+', &offset)?;
                odd[key][1] = calc(&s[key][1], '+', &pitch)?;
            }
            s["grid"][1] = json!(rows.div_ceil(2));
            odd["grid"][1] = json!(rows / 2);
            group.push(s);
            group.push(odd);
        } else {
            group.push(s)
        }
        for (k, axis) in mirrors.into_iter().enumerate() {
            let Some(axis) = axis else { continue };
            let twice = calc(&axis, '*', &json!(2))?;
            for i in 0..group.len() {
                let mut copy = group[i].clone();
                for key in ["a", "b"] {
                    copy[key][k] = calc(&twice, '-', &copy[key][k])?;
                }
                if !copy["grid"].is_null() {
                    ensure!(list(&copy["grid"])?.len() == 4, "Invalid grid");
                    copy["grid"][k + 2] = calc(&json!(0), '-', &copy["grid"][k + 2])?;
                }
                group.push(copy);
            }
        }
        strokes.extend(group);
    }
    let mut total = 0;
    for item in strokes.iter() {
        let grid = list(&item["grid"])?;
        ensure!(item["grid"].is_null() || grid.len() == 4, "Invalid grid");
        let mut count = 1;
        for n in grid.iter().take(2) {
            let n = number(n, vars)?;
            ensure!(
                (1.0..=100.).contains(&n) && n.fract() == 0.,
                "Invalid grid count"
            );
            count *= n as usize;
        }
        total += count;
        ensure!(total <= 1000, "Too many pattern instances");
    }
    Ok(())
}

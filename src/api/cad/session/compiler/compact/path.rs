use super::{fields, V};
use anyhow::{ensure, Context, Result};
use serde_json::json;

type Point = [f64; 2];

pub(super) fn command(s: &V) -> bool {
    matches!(
        s["kind"].as_str(),
        Some("moveTo" | "lineTo" | "threePointArc" | "bezierTo" | "close")
    )
}

fn point(v: &V, i: usize) -> Result<Point> {
    let p: Point = serde_json::from_value(v.clone())
        .with_context(|| format!("Stroke {i}: expected numeric [x,y]"))?;
    ensure!(
        p.iter().all(|n| n.abs() <= 1e7),
        "Stroke {i}: point out of range"
    );
    Ok(p)
}

fn arc(start: Point, mid: Point, end: Point, i: usize) -> Result<V> {
    // Solve in coordinates relative to start to avoid squaring world offsets.
    let [x, y] = start;
    let (u, v) = (mid[0] - x, mid[1] - y);
    let (a, b) = (end[0] - x, end[1] - y);
    let cross = u * b - v * a;
    ensure!(
        cross.abs() > 1e-10 * u.hypot(v) * a.hypot(b),
        "Stroke {i}: threePointArc needs three distinct non-collinear points"
    );
    let (m, n) = (u * u + v * v, a * a + b * b);
    let cx = (m * b - n * v) / (2. * cross);
    let cy = (n * u - m * a) / (2. * cross);
    let center = [x + cx, y + cy];
    ensure!(
        center.iter().all(|n| n.abs() <= 1e7),
        "Stroke {i}: arc center out of range"
    );
    // Orientation through mid selects the correct sweep, including major arcs.
    let delta = (b - cy).atan2(a - cx) - (-cy).atan2(-cx);
    let sign = cross.signum();
    let sweep = sign * (sign * delta.to_degrees()).rem_euclid(360.);
    ensure!(
        sweep.abs() > 0. && sweep.abs() < 360.,
        "Stroke {i}: degenerate arc"
    );
    Ok(json!({"kind":"arc","a":center,"b":start,"sweep":sweep}))
}

pub(super) fn expand(input: &[V]) -> Result<Vec<V>> {
    let mut out = Vec::new();
    let mut path: Option<(Point, Point, usize)> = None;
    for (index, s) in input.iter().enumerate() {
        let i = index + 1;
        if !command(s) {
            ensure!(
                path.is_none(),
                "Stroke {i}: close the path before explicit strokes"
            );
            out.push(s.clone());
            continue;
        }
        let kind = s["kind"].as_str().unwrap();
        fields(
            s,
            match kind {
                "close" => "kind",
                "threePointArc" => "kind via to",
                "bezierTo" => "kind controls to",
                _ => "kind to",
            },
            kind,
        )?;
        if kind == "moveTo" {
            ensure!(path.is_none(), "Stroke {i}: close the previous path first");
            let p = point(&s["to"], i)?;
            path = Some((p, p, out.len()));
            continue;
        }
        let (first, start, base) =
            path.with_context(|| format!("Stroke {i}: {kind} requires moveTo"))?;
        let end = if kind == "close" {
            ensure!(out.len() > base, "Stroke {i}: empty path");
            path = None;
            if start == first {
                continue;
            }
            first
        } else {
            // A packed cubic carries [control1, control2, endpoint]. Never
            // override an explicit endpoint, even when it is malformed.
            let target = if kind == "bezierTo" && s.get("to").is_none() {
                let packed = s["controls"].as_array().filter(|c| c.len() == 3)
                    .with_context(|| format!("Stroke {i}: missing bezierTo.to endpoint"))?;
                &packed[2]
            } else {
                &s["to"]
            };
            let p = point(target, i)?;
            path = Some((first, p, base));
            p
        };
        ensure!(start != end, "Stroke {i}: coincident endpoints");
        out.push(if kind == "threePointArc" {
            arc(start, point(&s["via"], i)?, end, i)?
        } else if kind == "bezierTo" {
            let controls = s["controls"]
                .as_array()
                .with_context(|| format!("Stroke {i}: bezierTo needs two control points"))?;
            // Some exporters append the endpoint to the cubic control polygon.
            ensure!(
                controls.len() == 2 || (controls.len() == 3 && point(&controls[2], i)? == end),
                "Stroke {i}: bezierTo needs two control points, put the endpoint in to"
            );
            let c = [point(&controls[0], i)?, point(&controls[1], i)?];
            json!({"kind":"bezier","a":start,"b":end,"controls":c})
        } else {
            json!({"kind":"line","a":start,"b":end})
        });
    }
    if let Some((_, _, base)) = path {
        ensure!(out.len() > base, "Empty path after moveTo");
    }
    Ok(out)
}

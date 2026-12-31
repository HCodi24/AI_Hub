use super::*;
use anyhow::{ensure, Context, Result};
use serde_json::json;
use std::collections::{HashMap, HashSet};

// Free mounts use XYZ angles in degrees. At a vertical pitch, fold roll into yaw.
fn angles([x, y, z, w]: Q) -> V {
    let sin = 2. * (w * y - z * x);
    let a = 1. - 2. * (y * y + z * z);
    let b = 2. * (w * z + x * y);
    let cos = a.hypot(b);
    let (roll, yaw) = if cos < 1e-12 {
        (0., 2. * z.atan2(w))
    } else {
        (
            (2. * (w * x + y * z)).atan2(1. - 2. * (x * x + y * y)),
            b.atan2(a),
        )
    };
    [roll, sin.atan2(cos), yaw].map(f64::to_degrees)
}

fn frames(doc: &Value) -> Result<HashMap<&str, Frame>> {
    let empty = serde_json::Map::new();
    let vars = doc["parameters"].as_object().unwrap_or(&empty);
    let number = |v: &Value| -> Result<f64> {
        if let Some(expr) = v.as_str() {
            return super::super::session::expression::evaluate(expr, vars, 0);
        }
        v.as_f64()
            .filter(|x| x.abs() <= 1e7)
            .context("Invalid group dimension")
    };
    let mut pending = HashMap::new();
    if let Some(groups) = doc.get("groups") {
        let groups = groups.as_array().context("Invalid groups")?;
        ensure!(groups.len() <= 100, "Too many groups");
        for g in groups {
            let id = g["id"].as_str().context("Missing group id")?;
            ensure!(
                !id.trim().is_empty() && id.len() <= 80 && !id.starts_with('='),
                "Invalid group id"
            );
            ensure!(
                g.as_object()
                    .unwrap()
                    .keys()
                    .all(|k| matches!(k.as_str(), "id" | "parent" | "xyz" | "rotation" | "hinge")),
                "Unknown group field"
            );
            let parent = g
                .get("parent")
                .map(|p| p.as_str().context("Invalid parent"))
                .transpose()?;
            let vec = |k: &str| -> Result<V> {
                let Some(v) = g.get(k) else {
                    return Ok([0.; 3]);
                };
                let [x, y, z] = v.as_array().context("Invalid group vector")?.as_slice() else {
                    anyhow::bail!("Expected three group coordinates")
                };
                Ok([number(x)?, number(y)?, number(z)?])
            };
            let mut q = orientation(vec("rotation")?);
            if let Some(h) = g.get("hinge") {
                let axis = ["X", "Y", "Z"]
                    .iter()
                    .position(|a| h["axis"] == *a)
                    .context("Invalid hinge axis")?;
                let min = h["min"].as_f64().context("Missing minimum angle")?;
                let max = h["max"].as_f64().context("Missing maximum angle")?;
                let angle = number(&h["angle"])?;
                ensure!(
                    h.as_object().unwrap().len() == 4
                        && min >= -360.
                        && max <= 360.
                        && min < max
                        && (min..=max).contains(&angle),
                    "Invalid hinge range or angle"
                );
                // The group origin is the pivot. Apply the hinge in its local frame.
                q = mul(q, rot(axis, angle.to_radians()));
            }
            let local = (vec("xyz")?, q);
            ensure!(
                pending.insert(id, (parent, local)).is_none(),
                "Duplicate group {id}"
            );
        }
    }
    for (parent, _) in pending.values() {
        if let Some(id) = parent {
            ensure!(pending.contains_key(id), "Unknown parent {id}");
        }
    }
    let mut frames = HashMap::new();
    while !pending.is_empty() {
        let before = pending.len();
        pending.retain(|&id, &mut (parent, local)| {
            let frame = match parent {
                None => local,
                Some(p) => match frames.get(p) {
                    Some(&base) => compose(base, local),
                    None => return true,
                },
            };
            frames.insert(id, frame);
            false
        });
        ensure!(pending.len() < before, "Group cycle");
    }
    Ok(frames)
}

pub(in crate::api::cad) fn validate(doc: &Value) -> Result<()> {
    let frames = frames(doc)?;
    for part in doc["parts"].as_array().into_iter().flatten() {
        if let Some(id) = part.get("group") {
            ensure!(
                frames.contains_key(id.as_str().context("Invalid group")?),
                "Unknown part group"
            );
        }
    }
    Ok(())
}

pub(in crate::api::cad) fn resolve(doc: &mut Value, touched: &mut HashSet<String>) -> Result<()> {
    let frames = frames(doc)?;
    let sketches = doc["sketches"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    let mut updates = Vec::new();
    for (i, p) in doc["parts"]
        .as_array()
        .context("Invalid parts")?
        .iter()
        .enumerate()
    {
        let Some(group) = p.get("group") else {
            continue;
        };
        let base = *frames
            .get(group.as_str().context("Invalid group")?)
            .context("Unknown part group")?;
        ensure!(
            p["mount"].is_null() || (p["mount"]["kind"] == "free" && p["mount"]["fixed"] == false),
            "Conflicting mount"
        );
        // Local placement stays in xyz/yaw and sketches. Never reuse the previous world mount.
        let mut local = frame(p, sketches).context("Invalid local frame")?;
        if p["shape"].is_null() {
            local = compose(
                (
                    vector(&p["xyz"]).context("Invalid xyz")?,
                    rot(2, p["yaw"].as_f64().context("Invalid yaw")?),
                ),
                local,
            );
        }
        let (offset, q) = compose(base, local);
        ensure!(
            offset.iter().all(|x| x.abs() <= 1e7),
            "Group placement out of range"
        );
        let mount =
            json!({"kind":"free","fixed":false,"value":0,"offset":offset,"rotation":angles(q)});
        if p["mount"] != mount {
            touched.insert(p["id"].as_str().context("Missing part id")?.into());
            updates.push((i, mount));
        }
    }
    for (i, mount) in updates {
        doc["parts"][i]["mount"] = mount;
    }
    Ok(())
}

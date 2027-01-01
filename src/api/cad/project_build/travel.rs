use super::*;
use crate::api::cad::mates::groups;
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Travel {
    doc: Value,
    group: String,
    steps: usize,
}

// Sample both limits. A clear sample does not certify the interval between poses.
pub(crate) async fn group_travel(
    Json(Travel {
        mut doc,
        group,
        steps,
    }): Json<Travel>,
) -> Result<Json<Value>, StatusCode> {
    let bad = StatusCode::UNPROCESSABLE_ENTITY;
    let parts = list(&doc["parts"]);
    let n = parts.len();
    let mut ids = HashSet::new();
    if !(1..=72).contains(&steps)
        || !(2..=100).contains(&n)
        || n * (steps + 1) > 2000
        || list(&doc["sketches"]).len() > 100
        || parts.iter().any(|p| {
            p["id"]
                .as_str()
                .is_none_or(|id| id.is_empty() || id.len() > 80 || !ids.insert(id))
                || list(&p["features"]).len() > 32
        })
    {
        return Err(bad);
    }
    groups::validate(&doc).map_err(|_| bad)?;
    let nodes = list(&doc["groups"]);
    let index = nodes.iter().position(|g| g["id"] == group).ok_or(bad)?;
    let hinge = &nodes[index]["hinge"];
    let min = hinge["min"].as_f64().ok_or(bad)?;
    let max = hinge["max"].as_f64().ok_or(bad)?;
    let mut branch = HashSet::from([group.as_str()]);
    loop {
        let before = branch.len();
        for g in nodes {
            if g["parent"].as_str().is_some_and(|p| branch.contains(p)) {
                branch.insert(g["id"].as_str().ok_or(bad)?);
            }
        }
        if before == branch.len() {
            break;
        }
    }
    let mut moving: Vec<bool> = parts
        .iter()
        .map(|p| p["group"].as_str().is_some_and(|g| branch.contains(g)))
        .collect();
    // Existing mates below a moving component also belong to the rigid branch.
    loop {
        let mut changed = false;
        for (i, p) in parts.iter().enumerate() {
            let m = &p["mount"];
            if !moving[i]
                && m["kind"] != "free"
                && parts
                    .iter()
                    .enumerate()
                    .any(|(j, q)| moving[j] && q["id"] == m["parent"])
            {
                moving[i] = true;
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    if !moving.contains(&true) || !moving.contains(&false) {
        return Err(bad);
    }
    let mut hits = vec![];
    let mut input: Input = serde_json::from_value(doc.clone()).map_err(|_| bad)?;
    for k in 0..=steps {
        let angle = if k == steps {
            max
        } else {
            min + (max - min) * k as f64 / steps as f64
        };
        doc["groups"][index]["hinge"]["angle"] = json!(angle);
        groups::resolve(&mut doc, &mut HashSet::new()).map_err(|_| bad)?;
        input.parts.clone_from(doc["parts"].as_array().ok_or(bad)?);
        let requests = (0..n)
            .map(|i| serde_json::from_value(input.request(i).map_err(|_| bad)?).map_err(|_| bad))
            .collect::<Result<Vec<_>, _>>()?;
        let (_, contacts, ..) = native_step::contacts(requests, vec![]).await?;
        for i in 0..n {
            if !moving[i] {
                continue;
            }
            for j in 0..n {
                if !moving[j] && contacts[i * n + j] == 2 {
                    hits.push(json!({"partId":input.parts[i]["id"],"otherId":input.parts[j]["id"],"angle":angle}));
                }
            }
        }
    }
    Ok(Json(
        json!({"group":group,"min":min,"max":max,"samples":steps+1,"hits":hits}),
    ))
}

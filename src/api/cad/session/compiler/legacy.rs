use super::*;

pub(super) fn legacy(doc: &V, cmd: &V, selected: Option<Uuid>) -> Result<V> {
    match cmd["op"].as_str() {
        Some("plate") => {
            fields(cmd, "op name length width thickness diameter margin radius", "$")?;
            let dimension = |key: &str| {
                cmd[key]
                    .as_f64()
                    .filter(|n| (0.001..=1e6).contains(n))
                    .context("Invalid dimension")
            };
            let (l, w, t) = (
                dimension("length")?,
                dimension("width")?,
                dimension("thickness")?,
            );
            let r = if cmd.get("radius").is_some() {
                dimension("radius")?
            } else {
                0.
            };
            let half = l.min(w) / 2.;
            ensure!(r < half, "Invalid radius");
            let mut sketches = vec![];
            let mut features = vec![];
            let mut add = |x: f64, y: f64, d: f64| {
                let hole = d > 0.;
                let key = format!("profile{}", sketches.len());
                let end = if hole { [x + d / 2., y] } else { [l, w] };
                sketches.push(json!({"key":key,"plane":{"label":"XY","normal":[0,0,1],"origin":[0,0,if hole{t}else{0.}]},
                    "strokes":[{"kind":if hole{"circle"}else{"rect"},"a":[x,y],"b":end}]}));
                features.push(json!({"kind":if hole{"cut"}else{"extrude"},"value":if hole{-t}else{t},"support":if hole{"through"}else{"fixed"},"sketch":key}));
            };
            add(0., 0., 0.);
            if cmd.get("diameter").is_some() || cmd.get("margin").is_some() {
                let (m, d) = (dimension("margin")?, dimension("diameter")?);
                ensure!(
                    m > d / 2.
                        && m + d / 2. < half
                        && (m >= r || std::f64::consts::SQRT_2 * (r - m) + d / 2. < r),
                    "Invalid hole clearance"
                );
                for x in [m, l - m] {
                    for y in [m, w - m] {
                        add(x, y, d)
                    }
                }
            }
            if r > 0. {
                features.push(json!({"kind":"fillet","vertical":true,"value":r}));
            }
            Ok(
                json!({"op":"program","sketches":sketches,"parts":[{"name":cmd["name"],"color":"#a6b0bb","features":features}]}),
            )
        }
        Some("edit") => {
            fields(cmd, "op changes name color dimensions", "$")?;
            let uid = selected.context("Select a part")?;
            ensure!(contains(doc, uid), "Unknown part");
            let p = list(&doc["parts"])?
                .iter()
                .find(|p| p["id"] == uid.to_string())
                .unwrap();
            let mut patch = json!({"id":uid});
            for key in ["name", "color"] {
                if let Some(v) = cmd.get(key) {
                    patch[key] = v.clone();
                }
            }
            if let Some(d) = cmd.get("dimensions") {
                fields(d, "length width height radius", "$.dimensions")?;
                for (key, n) in d.as_object().unwrap() {
                    ensure!(
                        p["shape"].get(key).is_some() && n.as_f64().is_some_and(|x| x > 0.),
                        "Invalid shape dimension"
                    );
                }
                patch["shape"] = d.clone();
            }
            if cmd.get("changes").is_some() {
                let mut features = list(&p["features"])?.to_vec();
                for (pos, c) in list(&cmd["changes"])?.iter().enumerate() {
                    labeled_fields(c, "step count value name", &format!("$.changes[{pos}]"))?;
                    let i = c["step"]
                        .as_u64()
                        .and_then(|x| x.checked_sub(1))
                        .context("Invalid step")?;
                    let f = features.get_mut(i as usize).context("Unknown feature")?;
                    if let Some(n) = c.get("count") {
                        ensure!(f["kind"] == "pattern", "Not a pattern");
                        f["count"] = n.clone();
                    }
                    if let Some(n) = c.get("value") {
                        ensure!(
                            n.is_number()
                                && f["support"] != "through"
                                && !matches!(
                                    f["kind"].as_str(),
                                    Some("mirror" | "symmetry" | "loft" | "sweep" | "curvedrod" | "curvedcut")
                                ),
                            "Invalid value"
                        );
                        f["value"] = n.clone();
                    }
                }
                patch["features"] = V::Array(features);
            }
            Ok(json!({"op":"program","parts":[patch]}))
        }
        Some("error") => bail!("{}", cmd["message"].as_str().unwrap_or("CAD error")),
        _ => bail!("Unsupported operation"),
    }
}

use super::*;
use std::collections::HashSet;

const BAD: StatusCode = StatusCode::UNPROCESSABLE_ENTITY;
const EPS: f64 = 0.05;
type Bounds = [f64; 6];

fn names(p: &Value, terms: &[&str]) -> bool {
    let name = p["name"].as_str().unwrap_or("").to_lowercase();
    terms.iter().any(|s| name.contains(s))
}
fn filter(p: &Value) -> bool {
    names(
        p,
        &[
            "lưới lọc",
            "lưới chắn",
            "lưới thoát",
            "nắp lọc",
            "strainer",
            "grille",
            "filter mesh",
            "drain screen",
        ],
    )
}
fn pipe(p: &Value) -> bool {
    !filter(p)
        && names(
            p,
            &[
                "ống thoát",
                "ống tràn",
                "ống xả",
                "ống đứng",
                "drain",
                "overflow",
                "standpipe",
            ],
        )
}
fn center(b: &Bounds, k: usize) -> f64 {
    (b[k] + b[k + 3]) * 0.5
}
fn span(b: &Bounds, k: usize) -> f64 {
    b[k + 3] - b[k]
}
fn area(b: &Bounds) -> f64 {
    span(b, 0) * span(b, 1) * span(b, 2)
}
fn coaxial(a: &Bounds, b: &Bounds) -> bool {
    (center(a, 0) - center(b, 0)).hypot(center(a, 1) - center(b, 1)) <= EPS
}
// Automatic mounts require an upright circular base whose local origin is the axis.
// A name or a square bounding box alone cannot establish that.
fn upright(input: &Input, i: usize, b: &Bounds) -> bool {
    let p = &input.parts[i];
    if !p["mount"].is_null() || (span(b, 0) - span(b, 1)).abs() > EPS {
        return false;
    }
    let origin = if p["shape"]["kind"] == "cylinder" {
        &p["xyz"]
    } else {
        let f = &p["features"][0];
        if f["kind"] != "extrude" {
            return false;
        }
        let Some(s) = input.sketch(&f["sketch"]) else {
            return false;
        };
        if s["plane"]["normal"][2]
            .as_f64()
            .is_none_or(|z| z.abs() < 0.9999999)
            || !list(&s["strokes"]).iter().any(|v| {
                v["kind"] == "circle"
                    && v["a"][0].as_f64() == Some(0.)
                    && v["a"][1].as_f64() == Some(0.)
            })
        {
            return false;
        }
        if p["yaw"].as_f64() != Some(0.) {
            return false;
        }
        return (0..2).all(|k| {
            s["plane"]["origin"][k]
                .as_f64()
                .zip(p["xyz"][k].as_f64())
                .is_some_and(|(x, shift)| (x + shift - center(b, k)).abs() <= EPS)
        });
    };
    (0..2).all(|k| {
        origin[k]
            .as_f64()
            .is_some_and(|x| (x - center(b, k)).abs() <= EPS)
    })
}

// Only infer a seat from one nearby circular cut crossing the seating plane.
fn drain_offset(input: &Input, base: usize, b: &Bounds) -> Option<f64> {
    let p = &input.parts[base];
    if !p["mount"].is_null()
        || p["yaw"].as_f64() != Some(0.)
        || !(0..3).all(|k| p["xyz"][k].as_f64() == Some(0.))
    {
        return None;
    }
    let mut nearby = list(&p["features"])
        .iter()
        .filter_map(|f| {
            if f["kind"] != "cut" {
                return None;
            }
            let s = input.sketch(&f["sketch"])?;
            if s["plane"]["normal"][2].as_f64()? != 1. {
                return None;
            }
            if f["support"] != "through" {
                if f["support"] == "end" {
                    return None;
                }
                let z = s["plane"]["origin"][2].as_f64()?;
                let end = z + f["value"].as_f64()?;
                if b[2] < z.min(end) - EPS || b[2] > z.max(end) + EPS {
                    return None;
                }
            }
            Some(s)
        })
        .flat_map(|s| {
            list(&s["strokes"]).iter().filter_map(move |c| {
                if c["kind"] != "circle" || !c["grid"].is_null() || c["construction"] == true {
                    return None;
                }
                let delta = |k: usize| {
                    Some(s["plane"]["origin"][k].as_f64()? + c["a"][k].as_f64()? - center(b, k))
                };
                let distance = delta(0)?.hypot(delta(1)?);
                (distance < span(b, 0) * 0.5).then_some(distance)
            })
        });
    let distance = nearby.next()?;
    nearby.next().is_none().then_some(distance)
}

#[cfg(feature = "native-step")]
async fn panel_mount(input: &Input, base: usize, child: usize) -> Option<Value> {
    let part = &input.parts[child];
    let parent = &input.parts[base];
    let original = |i| {
        let mut req = input.request(i).ok()?;
        if i == child {
            req["transform"] = Value::Null;
        }
        serde_json::from_value(req).ok()
    };
    let panels = native_step::panel_planes(original(child)?).await?;
    let seats = native_step::panel_planes(original(base)?).await?;
    let largest = panels.iter().map(|p| p[8]).fold(0., f64::max);
    let mut choice: Option<([f64; 3], f64, f64)> = None;
    for panel in panels.iter().filter(|p| p[8] >= largest * 0.5) {
        let pivot = std::array::from_fn(|k| (panel[k] + panel[k + 3]) * 0.5);
        let height = panel[5] - panel[2];
        let width = panel[3] - panel[0];
        if height <= EPS || width <= EPS {
            continue;
        }
        for face in &seats {
            let normal = [0., face[6], face[7]];
            let dot = -(panel[6] * face[6] + panel[7] * face[7]);
            let angle = (panel[7] * face[6] - panel[6] * face[7]).atan2(dot);
            if angle.abs() > 5_f64.to_radians() {
                continue;
            }
            // Both surfaces are parallel to X, so the bounding-box centre
            // lies on the plane even for a trimmed frame with a large opening.
            let gap = (pivot[1] - (face[1] + face[4]) * 0.5) * face[6]
                + (pivot[2] - (face[2] + face[5]) * 0.5) * face[7];
            let overlap = |k: usize| panel[k + 3].min(face[k + 3]) - panel[k].max(face[k]);
            if gap < -EPS
                || gap > 5_f64.min(height * 0.05)
                || overlap(0) < EPS
                || overlap(2) < EPS
                || (overlap(0) < 0.4 * width && overlap(2) < 0.4 * height)
            {
                continue;
            }
            let offset = super::super::mates::panel_offset(
                &input.parts,
                &input.sketches,
                base,
                child,
                pivot,
                normal,
                gap,
                angle,
            )?;
            if let Some((prev, a, _)) = choice {
                if (a - angle).abs() > 1e-6 || (0..3).any(|k| (prev[k] - offset[k]).abs() > 1e-4) {
                    return None;
                }
            }
            choice = Some((offset, angle, gap));
        }
    }
    let (offset, angle, gap) = choice?;
    Some(
        json!({"partId":part["id"],"gapMm":gap,"mount":{"kind":"angle","parent":parent["id"],
        "offset":offset,"rotation":[0,0,0],"value":angle.to_degrees(),"fixed":false}}),
    )
}

pub(crate) async fn inspect(Json(mut input): Json<Input>) -> Result<Json<Value>, StatusCode> {
    let mut result = check(&input, true).await?;
    let fixes = list(&result["corrections"]);
    if !fixes.is_empty() {
        for fix in fixes {
            let p = input
                .parts
                .iter_mut()
                .find(|p| p["id"] == fix["partId"])
                .ok_or(BAD)?;
            p["mount"] = fix["mount"].clone();
        }
        let verified = check(&input, false).await?;
        if list(&verified["issues"]).iter().any(|v| {
            v["code"] == "SOLID_OVERLAP"
                || fixes.iter().any(|f| f["partId"] == v["partId"])
                || !list(&result["issues"])
                    .iter()
                    .any(|old| old["partId"] == v["partId"])
        }) {
            result["corrections"] = json!([]);
        }
    }
    Ok(Json(result))
}
// Only grant a non-contact connection when the declared receiver can be measured.
fn fits(
    input: &Input,
    i: usize,
    j: usize,
    f: &Value,
    bounds: &[Bounds],
    gap: f64,
    bores: &[Bounds],
) -> Option<bool> {
    let host = &input.parts[j];
    let child = &input.parts[i];
    let kind = f["kind"].as_str()?;
    if kind == "contact" {
        return Some(gap <= EPS);
    }
    let cut = list(&host["features"]).get(f["feature"].as_u64()?.checked_sub(1)? as usize)?;
    if cut["kind"] != "cut" || cut["sketch"] != f["sketch"] {
        return Some(false);
    }
    let s = input.sketch(&cut["sketch"])?;
    let depth = f["depth"].as_f64()?;
    let clearance = f.get("clearance").map_or(Some(0.), Value::as_f64)?;
    if depth <= 0. || clearance < 0. || gap + 1e-6 < clearance {
        return Some(false);
    }
    if !host["mount"].is_null()
        || host["yaw"].as_f64()? != 0.
        || s["plane"]["normal"][2].as_f64()?.abs() != 1.
    {
        return None;
    }
    let origin = |k: usize| Some(host["xyz"][k].as_f64()? + s["plane"]["origin"][k].as_f64()?);
    let b = &bounds[i];
    let h = &bounds[j];
    let mut strokes = list(&s["strokes"])
        .iter()
        .filter(|v| v["construction"] != true);
    let stroke = strokes.next()?;
    if strokes.next().is_some() || !stroke["grid"].is_null() {
        return None;
    }
    let point = |key: &str, k: usize| Some(origin(k)? + stroke[key][k].as_f64()?);
    let (x, y, u, v) = (
        point("a", 0)?,
        point("a", 1)?,
        point("b", 0)?,
        point("b", 1)?,
    );
    if stroke["kind"] == "rect" && matches!(kind, "slot" | "opening") {
        let (mut lo, mut hi) = (h[2], h[5]);
        if cut["support"] != "through" {
            if cut["support"] == "end" || kind == "opening" {
                return None;
            }
            let z = origin(2)?;
            let end = z + cut["value"].as_f64()? * s["plane"]["normal"][2].as_f64()?;
            lo = lo.max(z.min(end));
            hi = hi.min(z.max(end));
        }
        if kind == "opening" {
            return Some(
                gap <= EPS
                    && hi - lo + EPS >= depth
                    && b[0] <= x.min(u) + EPS
                    && b[3] >= x.max(u) - EPS
                    && b[1] <= y.min(v) + EPS
                    && b[4] >= y.max(v) - EPS,
            );
        }
        return Some(
            b[5].min(hi) - b[2].max(lo) + 1e-6 >= depth
                && b[0] >= x.min(u) + clearance - 1e-6
                && b[3] <= x.max(u) - clearance + 1e-6
                && b[1] >= y.min(v) + clearance - 1e-6
                && b[4] <= y.max(v) - clearance + 1e-6,
        );
    }
    if stroke["kind"] != "circle"
        || !matches!(kind, "through" | "clearance" | "hinge")
        || child["shape"]["kind"] != "cylinder"
        || !list(&child["features"]).is_empty()
    {
        return None;
    }
    if kind == "hinge"
        && (clearance <= 0. || f["angle"].as_f64()? == 0. || f["angle"].as_f64()?.abs() > 360.)
    {
        return Some(false);
    }
    // A plain coaxial pin occupies the same volume throughout its rotation.
    let r = child["shape"]["radius"].as_f64()?;
    let offset = (center(b, 0) - x).hypot(center(b, 1) - y);
    let radius = (u - x).hypot(v - y);
    Some(
        offset <= EPS
            && radius - r - offset + 1e-6 >= clearance
            && (span(b, 0) - 2. * r).abs() < 1e-5
            && (span(b, 1) - 2. * r).abs() < 1e-5
            && (span(b, 2) - child["shape"]["height"].as_f64()?).abs() < 1e-5
            && bores.iter().any(|a| {
                a[0] == j as f64
                    && (a[1] - x).hypot(a[2] - y) < 1e-5
                    && (a[3] - radius).abs() < 1e-5
                    && b[5].min(a[5]) - b[2].max(a[4]) + 1e-6 >= depth
                    && (kind != "through"
                        || (cut["support"] == "through"
                            && b[2] <= a[4] + EPS
                            && b[5] >= a[5] - EPS))
            }),
    )
}

pub(super) async fn check(input: &Input, suggest: bool) -> Result<Value, StatusCode> {
    let parts = &input.parts;
    let n = parts.len();
    let mut ids = HashSet::new();
    if n == 0
        || n > 100
        || input.sketches.len() > 100
        || parts.iter().any(|p| {
            p["id"]
                .as_str()
                .is_none_or(|id| id.is_empty() || !ids.insert(id))
                || list(&p["features"]).len() > 32
        })
    {
        return Err(BAD);
    }
    if n == 1 && parts[0]["mount"]["parent"].is_null() && parts[0]["fits"].is_null() {
        return Ok(json!({"issues":[],"corrections":[]}));
    }
    let requests = (0..n)
        .map(|i| serde_json::from_value(input.request(i).map_err(|_| BAD)?).map_err(|_| BAD))
        .collect::<Result<Vec<_>, _>>()?;
    let mut pairs = vec![];
    let mut invalid = vec![None; n];
    for (i, p) in parts.iter().enumerate() {
        if !p["fits"].is_null() && (!p["fits"].is_array() || list(&p["fits"]).len() > 16) {
            return Err(BAD);
        }
        for f in list(&p["fits"]) {
            if let Some(j) = parts
                .iter()
                .position(|q| q["id"] == f["host"])
                .filter(|&j| j != i)
            {
                pairs.push((i, j, f));
            } else {
                invalid[i] = Some("INVALID_FIT")
            }
        }
    }
    let (bounds, links, gaps, bores) =
        native_step::contacts(requests, pairs.iter().map(|&(i, j, _)| (i, j)).collect()).await?;
    let mut seated = vec![false; n * n];
    for (i, j, f) in pairs {
        match fits(input, i, j, f, &bounds, gaps[i * n + j], &bores) {
            Some(true) if links[i * n + j] != 2 => {
                seated[i * n + j] = true;
                seated[j * n + i] = true;
            }
            None => invalid[i] = Some("UNVERIFIED_FIT"),
            _ => invalid[i] = Some("INVALID_FIT"),
        }
    }
    let touches = |i: usize, j: usize| links[i * n + j] != 0 || seated[i * n + j];
    let main = (0..n)
        .max_by(|&i, &j| area(&bounds[i]).total_cmp(&area(&bounds[j])))
        .ok_or(BAD)?;
    let mut connected = vec![false; n];
    connected[main] = true;
    let mut todo = vec![main];
    while let Some(i) = todo.pop() {
        for j in 0..n {
            if !connected[j] && touches(i, j) {
                connected[j] = true;
                todo.push(j)
            }
        }
    }
    let mut issues = vec![];
    let mut corrections: Vec<Value> = vec![];
    let pipes: Vec<_> = (0..n).filter(|&j| pipe(&parts[j])).collect();
    let mut reserved = std::collections::HashMap::new();
    for (i, p) in parts.iter().enumerate() {
        let b = &bounds[i];
        let parent = parts.iter().position(|q| q["id"] == p["mount"]["parent"]);
        let broken = parent.is_some_and(|j| !touches(i, j));
        let seat =
            (i != main && (pipe(p) || filter(p)) && touches(i, main) && upright(input, i, b))
                .then(|| drain_offset(input, main, b))
                .flatten();
        let is_filter = filter(p) && !pipes.is_empty() && seat.is_none();
        let wrong = is_filter
            && !parent.is_some_and(|j| {
                pipes.contains(&j)
                    && touches(i, j)
                    && coaxial(b, &bounds[j])
                    && p["mount"]["kind"] == "concentric"
            });
        // OCCT reports 1 for contact and 2 for positive common volume.
        // Report each pair on the smaller component, even when it is mounted.
        let overlaps = |j: usize| links[i * n + j] == 2;
        let collision = (0..n).any(|j| {
            overlaps(j) && (area(b) < area(&bounds[j]) || (area(b) == area(&bounds[j]) && i < j))
        });
        let off_axis = seat.is_some_and(|d| d > EPS);
        if connected[i] && !broken && !wrong && !collision && !off_axis && invalid[i].is_none() {
            continue;
        }
        let outside =
            (0..3).any(|k| b[k] < bounds[main][k] - EPS || b[k + 3] > bounds[main][k + 3] + EPS);
        let locked = p["mount"]["fixed"] == true
            || input.bound(&p["id"])
            || parts.iter().any(|q| q["mount"]["parent"] == p["id"]);
        #[cfg(feature = "native-step")]
        if suggest
            && i != main
            && !locked
            && !collision
            && !connected[i]
            && names(p, &["door", "cửa", "panel", "nắp", "lid", "cover"])
            && (p["mount"].is_null()
                || (parent == Some(main)
                    && broken
                    && matches!(
                        p["mount"]["kind"].as_str(),
                        Some("plane" | "angle" | "distance")
                    )
                    && (p["mount"]["kind"] != "distance"
                        || p["mount"]["value"].as_f64() == Some(0.))))
        {
            if let Some(fix) = panel_mount(input, main, i).await {
                corrections.push(fix);
            }
        }
        let mut seats = vec![];
        if is_filter && !locked && upright(input, i, b) {
            for &j in &pipes {
                let t = &bounds[j];
                if !connected[j] || !upright(input, j, t) || (span(t, 0) - span(b, 0)).abs() > EPS {
                    continue;
                }
                for (side, z) in [(0, t[2] - b[5]), (1, t[5] - b[2])] {
                    if z.abs() > EPS {
                        continue;
                    }
                    if parts.iter().enumerate().any(|(k, q)| {
                        k != i
                            && filter(q)
                            && touches(k, j)
                            && coaxial(&bounds[k], t)
                            && (center(&bounds[k], 2) > center(t, 2)) == (side == 1)
                    }) {
                        continue;
                    }
                    seats.push((j, side, z));
                }
            }
        }
        if suggest
            && seats.len() == 1
            && (!connected[i] || (touches(i, seats[0].0) && coaxial(b, &bounds[seats[0].0])))
            && p["mount"].is_null()
        {
            let (j, side, z) = seats[0];
            let origin = |part: &Value| -> Option<f64> {
                if !part["shape"].is_null() {
                    part["xyz"][2].as_f64()
                } else {
                    Some(
                        input.sketch(&part["features"][0]["sketch"])?["plane"]["origin"][2]
                            .as_f64()?
                            + part["xyz"][2].as_f64()?,
                    )
                }
            };
            let dz = origin(p).ok_or(BAD)? + z - origin(&parts[j]).ok_or(BAD)?;
            let yaw = |p: &Value| {
                if p["shape"].is_null() {
                    0.
                } else {
                    p["yaw"].as_f64().unwrap_or(0.)
                }
            };
            let mount = json!({"kind":"concentric","parent":parts[j]["id"],"offset":[0,0,dz],
                "rotation":[0,0,(yaw(p)-yaw(&parts[j])).to_degrees()],"value":0,"fixed":false});
            reserved
                .entry((j, side))
                .and_modify(|v| *v = None)
                .or_insert(Some(json!({"partId":p["id"],"mount":mount})));
        }
        let code = if collision {
            "SOLID_OVERLAP"
        } else if let Some(reason) = invalid[i] {
            reason
        } else if off_axis {
            "OFF_AXIS"
        } else if wrong {
            "UNSEATED_FILTER"
        } else if broken {
            "INVALID_ATTACHMENT"
        } else if outside {
            "OUTSIDE_ASSEMBLY"
        } else {
            "DETACHED_PART"
        };
        let targets: Vec<_> = (0..n)
            .filter(|&j| {
                j != i
                    && if collision {
                        overlaps(j)
                    } else if off_axis {
                        j == main
                    } else {
                        connected[j] && (!is_filter || pipe(&parts[j]))
                    }
            })
            .map(|j| {
                json!({"id":parts[j]["id"],"name":parts[j]["name"],"bounds":bounds[j],
                "xyz":parts[j]["xyz"],"yaw":parts[j]["yaw"],"mount":parts[j]["mount"]})
            })
            .collect();
        issues.push(json!({"partId":p["id"],"code":code,"bounds":b,"outside":outside,"locked":locked,"targets":targets}));
    }
    corrections.extend(reserved.into_values().flatten());
    Ok(json!({"issues":issues,"corrections":corrections}))
}

#[cfg(all(test, feature = "native-step"))]
mod tests {
    use super::*;
    fn part(id: &str, name: &str, x: f64, z: f64) -> Value {
        json!({"id":id,"name":name,"xyz":[x,20,z],"yaw":0,
            "shape":{"kind":"cylinder","radius":5,"height":10}})
    }
    #[tokio::test]
    async fn receiving_fits_use_actual_gap_and_bore() {
        let mut doc = json!({"parts":[{"id":"body","name":"Base","xyz":[0,0,0],"yaw":0,
            "features":[{"kind":"extrude","value":5,"sketch":"floor"},
            {"kind":"cut","support":"through","value":10,"sketch":"hole"}]},
            part("pin","Pin",20.,-2.)],
            "sketches":[{"id":"hole","plane":{"origin":[0,0,0],"normal":[0,0,1]},
            "strokes":[{"kind":"circle","a":[20,20],"b":[26,20],"width":1,"sides":6,"sweep":90}]},
            {"id":"floor","plane":{"origin":[0,0,0],"normal":[0,0,1]},
            "strokes":[{"kind":"rect","a":[0,0],"b":[100,50],"width":1,"sides":6,"sweep":90}]}]});
        doc["parts"][1]["fits"] = json!([{"host":"body","kind":"through","feature":2,"sketch":"hole","depth":5,"clearance":1}]);
        let verify = |d: Value| async move {
            check(&serde_json::from_value(d).unwrap(), false)
                .await
                .unwrap()["issues"]
                .clone()
        };
        assert_eq!(verify(doc.clone()).await, json!([]));
        for (key, value) in [
            ("depth", json!(6)),
            ("clearance", json!(1.1)),
            ("feature", json!(1)),
            ("kind", json!("contact")),
        ] {
            let mut bad = doc.clone();
            bad["parts"][1]["fits"][0][key] = value;
            assert_eq!(verify(bad).await[0]["code"], "INVALID_FIT", "{key}");
        }
        doc["parts"][1]["fits"][0]["clearance"] = json!(0.2);
        doc["parts"][1]["fits"][0]["kind"] = json!("hinge");
        doc["parts"][1]["fits"][0]["angle"] = json!(90);
        assert_eq!(verify(doc.clone()).await, json!([]));
        doc["parts"][1]["xyz"][0] = json!(20.5);
        assert_eq!(verify(doc.clone()).await[0]["code"], "INVALID_FIT");
        doc["sketches"][0]["strokes"][0]["kind"] = json!("rect");
        doc["sketches"][0]["strokes"][0]["a"] = json!([14, 14]);
        doc["sketches"][0]["strokes"][0]["b"] = json!([26, 26]);
        doc["parts"][1]["fits"][0] = json!({"host":"body","kind":"slot","feature":2,"sketch":"hole","depth":5,"clearance":0.2});
        assert_eq!(verify(doc.clone()).await, json!([]));
        doc["parts"][1]["fits"][0]["depth"] = json!(6);
        assert_eq!(verify(doc.clone()).await[0]["code"], "INVALID_FIT");
        doc["parts"][1]["fits"][0] =
            json!({"host":"body","kind":"opening","feature":2,"sketch":"hole","depth":5});
        doc["parts"][1]["shape"] = json!({"kind":"box","length":16,"width":16,"height":2});
        doc["parts"][1]["xyz"] = json!([12, 12, 5]);
        assert_eq!(verify(doc.clone()).await, json!([]));
        doc["parts"][1]["xyz"][0] = json!(16);
        assert_eq!(verify(doc).await[0]["code"], "INVALID_FIT");
    }
    #[tokio::test]
    async fn inclined_door_uses_real_faces_and_preserves_locked_clearance() {
        let mut doc = json!({"parts":[
        {"id":"base","name":"Body","xyz":[0,0,0],"yaw":0,"features":[{"kind":"extrude","sketch":"side","value":120}]},
        {"id":"door","name":"Cửa trắng","xyz":[0,0,0],"yaw":0,"features":[{"kind":"extrude","sketch":"panel","value":3}]}],
        "sketches":[
            {"id":"side","plane":{"origin":[0,0,0],"normal":[1,0,0]},"strokes":[]},
            {"id":"panel","plane":{"origin":[10,-1,10],"normal":[0,-1,0]},"strokes":[]}
        ]});
        for (i, points) in [
            (0, [[0, 0], [80, 0], [80, 100], [2, 100]]),
            (1, [[0, 0], [100, 0], [100, 80], [0, 80]]),
        ] {
            doc["sketches"][i]["strokes"] = json!((0..4)
                .map(|j| json!({"kind":"line","a":points[j],"b":points[(j+1)%4],
                "width":1,"sides":6,"sweep":90,"construction":false}))
                .collect::<Vec<_>>());
        }
        let analyze = |v: Value| async move {
            inspect(Json(serde_json::from_value(v).unwrap()))
                .await
                .unwrap()
                .0
        };
        let report = analyze(doc.clone()).await;
        let mount = &report["corrections"][0]["mount"];
        assert_eq!(mount["kind"], "angle", "{report}");
        assert!((mount["value"].as_f64().unwrap() + 0.02_f64.atan().to_degrees()).abs() < 0.001);
        let mut fixed = doc.clone();
        fixed["parts"][1]["mount"] = mount.clone();
        assert_eq!(analyze(fixed).await["issues"], json!([]));
        let mut broken = doc.clone();
        broken["parts"][1]["mount"] = json!({"kind":"angle","parent":"base","offset":[0,-30,0],"rotation":[0,0,0],"value":0,"fixed":false});
        let retry = analyze(broken.clone()).await;
        assert_eq!(retry["issues"][0]["code"], "INVALID_ATTACHMENT");
        assert_eq!(retry["corrections"][0]["mount"], *mount);
        broken["parts"][1]["mount"]["kind"] = json!("distance");
        broken["parts"][1]["mount"]["value"] = json!(1);
        assert_eq!(analyze(broken).await["corrections"], json!([]));
        let mut blocked = doc.clone();
        blocked["parts"]
            .as_array_mut()
            .unwrap()
            .push(json!({"id":"stop","name":"Stop","xyz":[40,-0.8,35],"yaw":0,
            "shape":{"kind":"box","length":5,"width":0.5,"height":5}}));
        assert_eq!(analyze(blocked.clone()).await["corrections"], json!([]));
        blocked["parts"][1]["mount"] = mount.clone();
        assert!(list(&analyze(blocked).await["issues"])
            .iter()
            .any(|v| v["code"] == "SOLID_OVERLAP"));
        let mut locked = doc.clone();
        locked["parts"][1]["mount"] =
            json!({"kind":"free","fixed":true,"offset":[10,-1,10],"rotation":[0,0,0],"value":0});
        assert_eq!(analyze(locked).await["corrections"], json!([]));
        doc["parts"][1]["xyz"] = json!([0, -30, 0]);
        assert_eq!(analyze(doc).await["corrections"], json!([]));
    }

    #[tokio::test]
    async fn partial_cut_reports_positions_and_floor_filter_uses_its_own_hole() {
        let mut doc = json!({"repair":true,"parts":[
            {"id":"base","name":"Base","xyz":[0,0,0],"yaw":0,
             "shape":{"kind":"box","length":100,"width":50,"height":5},
             "features":[{"kind":"cut","value":-8,"sketch":"holes"}]},
             part("mesh","Lưới thoát đáy",20.,5.),part("pipe","Ống thoát đứng",70.,5.)],
             "sketches":[{"id":"holes","plane":{"origin":[0,0,6],"normal":[0,0,1]},
             "strokes":[{"kind":"circle","a":[20,20],"b":[23,20],"width":1,"sides":6,"sweep":90},
                        {"kind":"circle","a":[105,20],"b":[107,20],"width":1,"sides":6,"sweep":90}]}]});
        let input: Input = serde_json::from_value(doc.clone()).unwrap();
        let error = build_part(&input, 0).await.err().unwrap();
        assert_eq!(error["code"], "CUT_NO_EFFECT");
        assert_eq!(error["stroke"], 2);
        assert_eq!(error["partialPositions"][1]["id"], "pipe");
        assert_eq!(error["partialPositions"][1]["overlaps"], json!([]));
        doc["sketches"][0]["strokes"][1]["a"] = json!([70, 20]);
        doc["sketches"][0]["strokes"][1]["b"] = json!([72, 20]);
        let report = check(&serde_json::from_value(doc).unwrap(), false)
            .await
            .unwrap();
        assert_eq!(report["issues"], json!([]));
    }
    #[tokio::test]
    async fn overlap_gap_and_drain_axis() {
        let mut doc = json!({"parts":[
            {"id":"base","name":"Base","xyz":[0,0,0],"yaw":0,
             "features":[{"kind":"extrude","value":5,"sketch":"floor"},
                         {"kind":"cut","support":"through","value":10,"sketch":"hole"}]},
            part("p","Drain",20.,5.)],
            "sketches":[{"id":"floor","plane":{"origin":[0,0,0],"normal":[0,0,1]},
            "strokes":[{"kind":"rect","a":[0,0],"b":[100,50],"width":1,"sides":6,"sweep":90}]},
            {"id":"hole","plane":{"origin":[0,0,0],"normal":[0,0,1]},
            "strokes":[{"kind":"circle","a":[20,20],"b":[23,20],"width":1,"sides":6,"sweep":90}]}]});
        for (x, z, code) in [
            (20., 5., ""),
            (21., 5., "OFF_AXIS"),
            (20., 4., "SOLID_OVERLAP"),
            (20., 5.1, "OUTSIDE_ASSEMBLY"),
        ] {
            doc["parts"][1]["xyz"] = json!([x, 20, z]);
            let report = check(&serde_json::from_value(doc.clone()).unwrap(), false)
                .await
                .unwrap();
            assert_eq!(
                report["issues"][0]["code"].as_str().unwrap_or(""),
                code,
                "{report}"
            );
        }
    }
    #[tokio::test]
    async fn separate_inside_and_outside_and_unique_mount() {
        let base = json!({"id":"body","name":"Base","xyz":[0,0,0],"yaw":0,
            "shape":{"kind":"box","length":100,"width":50,"height":5}});
        let mut doc =
            json!({"parts":[base,part("a","Ống thoát",20.,5.),part("f","Lưới lọc đáy",0.,15.)]});
        let analyze = |doc: Value| async move {
            inspect(Json(serde_json::from_value(doc).unwrap()))
                .await
                .unwrap()
                .0
        };
        let result = analyze(doc.clone()).await;
        assert_eq!(result["issues"][0]["code"], "UNSEATED_FILTER");
        assert_eq!(result["corrections"][0]["mount"]["parent"], "a");
        assert!(super::super::verify(&json!({"doc":doc})).await.is_err());
        let mut aligned = doc.clone();
        aligned["parts"][2]["mount"] = result["corrections"][0]["mount"].clone();
        super::super::verify(&json!({"doc":aligned,"expected":[100,50,25]}))
            .await
            .unwrap();
        doc["parts"]
            .as_array_mut()
            .unwrap()
            .push(part("b", "Ống tràn", 70., 5.));
        let ambiguous = analyze(doc.clone()).await;
        assert_eq!(ambiguous["corrections"], json!([]));
        assert_eq!(
            ambiguous["issues"][0]["targets"].as_array().unwrap().len(),
            2
        );
        doc["parts"][2] = part("f", "Loose", 40., 8.);
        assert_eq!(analyze(doc.clone()).await["issues"][0]["partId"], "f");
        doc["parts"][2] = part("f", "Loose", 120., 8.);
        assert_eq!(
            analyze(doc.clone()).await["issues"][0]["code"],
            "OUTSIDE_ASSEMBLY"
        );
        doc["parts"][2]["mount"] = json!({"kind":"distance","parent":"a","offset":[20,0,0],"rotation":[0,0,0],"value":0,"fixed":false});
        assert_eq!(
            analyze(doc).await["issues"][0]["code"],
            "INVALID_ATTACHMENT"
        );
    }
    #[tokio::test]
    async fn competing_or_obstructed_filters_stay_in_draft() {
        let base = json!({"id":"b","name":"Base","xyz":[0,0,0],"yaw":0,"shape":{"kind":"box","length":100,"width":50,"height":5}});
        for extra in [
            part("other", "Grille", 70., 15.),
            part("block", "Cap", 20., 15.),
        ] {
            let doc =
                json!({"parts":[base,part("p","Drain",20.,5.),part("f","Grille",0.,15.),extra]});
            let result = inspect(Json(serde_json::from_value(doc).unwrap()))
                .await
                .unwrap()
                .0;
            assert_eq!(result["corrections"], json!([]));
        }
    }
}

use super::*;

#[cfg(feature = "native-step")]
pub(super) async fn panel_mount(input: &Input, base: usize, child: usize) -> Option<Value> {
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
            let offset = crate::api::cad::mates::panel_offset(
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

pub(super) async fn try_axial_gap(input:&Input,report:&Value)->Option<Value> {
    let [issue]=list(&report["issues"]) else {return None};
    let [hit]=list(&issue["fitErrors"]) else {return None};
    if issue["locked"]!=false || issue["code"]!="INVALID_FIT" || hit["reason"]!="TRAVEL"
        || hit.get("reverseShift").is_none() {return None}
    let i=input.parts.iter().position(|p|p["id"]==issue["partId"])?;
    let p=&input.parts[i];
    if !p["mount"].is_null() || !p["shape"].is_null() || p.get("profileLocks").is_some()
        || list(&p["fits"]).iter().any(|f| !is_static_door_fit(f))
        || input.parts.iter().any(|q|list(&q["fits"]).iter().any(|f|f["host"]==p["id"])) {return None}
    let allow_reverse = !list(&p["fits"])
        .iter()
        .any(|f| matches!(f["kind"].as_str(), Some("latch" | "slot")));
    let xyz:[f64;3]=serde_json::from_value(p["xyz"].clone()).ok()?;
    let mut candidates=vec![];
    for (key,reverse) in [("axialShift",false),("reverseShift",true)] {
        if reverse && !allow_reverse {continue}
        let shift:[f64;3]=serde_json::from_value(hit[key].clone()).ok()?;
        let distance=shift.iter().map(|x|x*x).sum::<f64>().sqrt();
        if distance>0. && distance<=1. {candidates.push((distance,shift,reverse));}
    }
    candidates.sort_by(|a,b|a.0.total_cmp(&b.0));
    for (_,shift,reverse) in candidates {
        for sign in [1.,-1.] {
            let target:[f64;3]=std::array::from_fn(|k|xyz[k]+sign*shift[k]);
            if target.iter().any(|x|x.abs()>1e7){continue}
            let mut trial=input.clone();
            trial.parts[i]["xyz"]=json!(target);
            if reverse {
                for f in trial.parts[i]["fits"].as_array_mut()? {
                    if f["kind"]=="hinge" { f["angle"]=json!(-f["angle"].as_f64()?); }
                }
            }
            let verified=check(&trial,false).await.ok()?;
            if verified["issues"].as_array()?.is_empty() && profiles_valid(&trial).await && run(trial.request(i).ok()?).await.is_ok(){
                return Some(json!({"partId":p["id"],"hingePosition":target,"reverseHinges":reverse}));
            }
        }
    }
    None
}

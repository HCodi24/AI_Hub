//! Aggregate the six OCCT limits returned with each solid, in assembly coordinates.
use axum::{http::StatusCode, Json};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashSet;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Input {
    parts: Vec<Part>,
    expected: Option<[f64; 3]>,
    expected_part: Option<String>,
}

type Bounds = [f64; 6];
#[derive(serde::Serialize)]
struct Edge<'a> {
    axis: &'static str,
    min: Vec<&'a str>,
    max: Vec<&'a str>,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Part {
    id: String,
    bounds: Bounds,
    model: Option<Model>,
}

#[derive(Deserialize)]
struct Model {
    shape: Option<Value>,
    yaw: f64,
    mount: Option<Value>,
    steps: usize,
    bound: bool,
}

fn plain_box(p: &Part) -> bool {
    let Some(m) = &p.model else { return false };
    let Some(s) = &m.shape else { return false };
    m.yaw == 0.
        && !m.bound
        && m.mount.is_none()
        && m.steps == 0
        && s["kind"] == "box"
        && ["length", "width", "height"]
            .iter()
            .zip(size(&p.bounds))
            .all(|(k, v)| s[*k].as_f64().is_some_and(|n| (n - v).abs() < 0.001))
}

// Offer only a unique, reversible edit. No changes to constrained parts or their parents.
fn correction(parts: &[Part], want: [f64; 3], scoped: bool) -> Option<Value> {
    if parts.iter().any(|p| p.model.is_none()) {
        return None;
    }
    if let [p] = parts {
        return (plain_box(p) && want.iter().all(|n| (0.001..=1e6).contains(n)))
            .then(|| json!({"id":p.id,"resize":want}));
    }
    if scoped {
        return None;
    }
    let mut answer = None;
    'candidate: for p in parts {
        if !plain_box(p)
            || parts.iter().any(|q| {
                q.model
                    .as_ref()
                    .and_then(|m| m.mount.as_ref())
                    .is_some_and(|m| m["parent"] == p.id)
            })
        {
            continue;
        }
        let others = || parts.iter().filter(|q| p.id != q.id);
        let mut shift = None;
        let mut moved = p.bounds;
        for i in 0..3 {
            let lo = others().map(|q| q.bounds[i]).fold(f64::INFINITY, f64::min);
            let hi = others()
                .map(|q| q.bounds[i + 3])
                .fold(f64::NEG_INFINITY, f64::max);
            let delta = (hi - want[i] - moved[i]).max(0.) - (moved[i + 3] - lo - want[i]).max(0.);
            if delta.abs() > 0.05 {
                if shift.is_some() {
                    continue 'candidate;
                }
                shift = Some((i, delta));
                moved[i] += delta;
                moved[i + 3] += delta;
            }
            if (hi.max(moved[i + 3]) - lo.min(moved[i]) - want[i]).abs() > 0.001 {
                continue 'candidate;
            }
        }
        let Some((axis, delta)) = shift else { continue };
        let mut contact = false;
        for q in others() {
            if gap(&p.bounds, &q.bounds) <= 0.05 {
                continue 'candidate;
            }
            let overlap: [f64; 3] = std::array::from_fn(|i| {
                moved[i + 3].min(q.bounds[i + 3]) - moved[i].max(q.bounds[i])
            });
            if overlap.iter().any(|v| *v < -0.001) {
                continue;
            }
            if !plain_box(q)
                || overlap[axis].abs() > 0.001
                || overlap
                    .iter()
                    .enumerate()
                    .any(|(i, v)| i != axis && *v <= 0.05)
            {
                continue 'candidate;
            }
            contact = true;
        }
        if contact {
            if answer.is_some() {
                return None;
            }
            answer = Some(json!({"id":p.id,"axis":axis,"delta":delta}));
        }
    }
    answer
}

fn size(b: &Bounds) -> [f64; 3] {
    std::array::from_fn(|i| b[i + 3] - b[i])
}

fn gap(a: &Bounds, b: &Bounds) -> f64 {
    (0..3)
        .map(|i| (a[i] - b[i + 3]).max(b[i] - a[i + 3]).max(0.).powi(2))
        .sum::<f64>()
        .sqrt()
}

pub(crate) async fn check(Json(input): Json<Input>) -> Result<Json<Value>, StatusCode> {
    let Input {
        parts,
        expected,
        expected_part,
    } = input;
    let bad = StatusCode::UNPROCESSABLE_ENTITY;
    if !(1..=100).contains(&parts.len())
        || expected.is_some_and(|v| v.iter().any(|x| *x <= 0. || *x > 1e9))
    {
        return Err(bad);
    }
    let mut ids = HashSet::new();
    let mut total = parts[0].bounds;
    for p in &parts {
        if p.id.is_empty()
            || !ids.insert(&p.id)
            || p.bounds.iter().any(|v| v.abs() > 1e9)
            || size(&p.bounds).iter().any(|v| *v <= 0.)
        {
            return Err(bad);
        }
        for i in 0..3 {
            total[i] = total[i].min(p.bounds[i]);
            total[i + 3] = total[i + 3].max(p.bounds[i + 3]);
        }
    }
    let target = match &expected_part {
        Some(id) => &parts.iter().find(|p| &p.id == id).ok_or(bad)?.bounds,
        None => &total,
    };
    let measured = size(target);
    let mut edges = Vec::new();
    let mut details = Vec::new();
    let mut deviation = 0_f64;
    let mut report = false;
    if let Some(want) = expected {
        for i in 0..3 {
            let diff = (measured[i] - want[i]).abs();
            deviation = deviation.max(diff);
            report |= diff > (want[i] * 0.0001).max(0.05);
            if diff <= (want[i] * 0.01).clamp(0.05, 2.) {
                continue;
            }
            let side = |k: usize| {
                parts
                    .iter()
                    .filter(|p| match &expected_part {
                        Some(id) => &p.id == id,
                        None => (p.bounds[k] - target[k]).abs() < 1e-6,
                    })
                    .map(|p| p.id.as_str())
                    .collect::<Vec<_>>()
            };
            edges.push(Edge {
                axis: ["X", "Y", "Z"][i],
                min: side(i),
                max: side(i + 3),
            });
        }
    }
    if !edges.is_empty() {
        for p in &parts {
            let axes: Vec<_> = edges
                .iter()
                .filter(|edge| {
                    edge.min.contains(&p.id.as_str()) || edge.max.contains(&p.id.as_str())
                })
                .map(|e| e.axis)
                .collect();
            // Overlapping boxes cannot establish contact. Report only proven clearance.
            let nearest = parts
                .iter()
                .filter(|q| q.id != p.id)
                .map(|q| gap(&p.bounds, &q.bounds))
                .reduce(f64::min)
                .unwrap_or(0.);
            if !axes.is_empty() || nearest > 0.05 {
                details.push(json!({"id":p.id,"axes":axes,"gap":nearest}));
            }
        }
    }
    let fix = expected
        .filter(|_| !edges.is_empty())
        .and_then(|want| correction(&parts, want, expected_part.is_some()));
    Ok(Json(
        json!({"status":if edges.is_empty(){"built"}else{"mismatch"},
        "correction":fix,
        "size":measured,"overall":size(&total),"edges":edges,"details":details,
        "deviation":if report{deviation}else{0.}}),
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn corrections_are_unambiguous_and_preserve_constraints() {
        let mut parts:Vec<Part>=[0,10,27].into_iter().map(|x|serde_json::from_value(json!({
            "id":x.to_string(),"bounds":[x,0,0,x+10,10,10],
            "model":{"shape":{"kind":"box","length":10,"width":10,"height":10},"yaw":0,"steps":0,"bound":false}
        })).unwrap()).collect();
        let want = [30., 10., 10.];
        assert_eq!(
            correction(&parts[..1], [12., 10., 10.], false).unwrap()["resize"][0],
            12.
        );
        assert_eq!(
            correction(&parts, want, false).unwrap(),
            json!({"id":"27","axis":0,"delta":-7.})
        );
        assert!(correction(&parts[1..], [20., 10., 10.], false).is_none());
        assert!(correction(&parts, [29., 10., 10.], false).is_none());
        assert!(correction(&parts, want, true).is_none());
        for change in [
            json!({"mount":{"fixed":true}}),
            json!({"steps":1}),
            json!({"yaw":45}),
            json!({"bound":true}),
        ] {
            let mut m = json!({"shape":{"kind":"box","length":10,"width":10,"height":10},"yaw":0,"steps":0,"bound":false});
            m.as_object_mut()
                .unwrap()
                .extend(change.as_object().unwrap().clone());
            parts[2].model = Some(serde_json::from_value(m).unwrap());
            assert!(correction(&parts, want, false).is_none());
        }
    }
    #[tokio::test]
    async fn http_limits_and_tolerance() {
        use axum::{
            body::{to_bytes, Body},
            handler::Handler,
            http::Request,
        };
        let call = |body: Value| async move {
            let req = Request::post("/api/cad/dimensions")
                .header("content-type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            check.call(req, ()).await
        };
        let part = json!({"id":"p","bounds":[-10,0,0,490,300,800]});
        for (expected, status) in [
            ([502., 300., 800.], "built"),
            ([502.1, 300., 800.], "mismatch"),
        ] {
            let response = call(json!({"parts":[part],"expected":expected})).await;
            assert_eq!(response.status(), StatusCode::OK);
            let data = to_bytes(response.into_body(), 4096).await.unwrap();
            assert_eq!(
                serde_json::from_slice::<Value>(&data).unwrap()["status"],
                status
            );
        }
        for body in [
            json!({"parts":[]}),
            json!({"parts":[part,part]}),
            json!({"parts":[part],"expected":[0,2,3]}),
            json!({"parts":[{"id":"p","bounds":[2,1,1,1,3,4]}]}),
            json!({"parts":[part],"expected":[2,3]}),
            json!({"parts":[part],"status":"built"}),
        ] {
            assert_eq!(call(body).await.status(), StatusCode::UNPROCESSABLE_ENTITY);
        }
    }
    #[tokio::test]
    async fn crab_box_scope_ties_and_clearance() {
        let mut data = json!({"expected":[320,400,170],"parts":[
            {"id":"pipe","bounds":[-14,-14,10,10,10,170]},
            {"id":"rim","bounds":[0,0,10,320,400,170]},
            {"id":"floor","bounds":[0,0,0,320,400,3]}]});
        let run = |v: Value| check(Json(serde_json::from_value(v).unwrap()));
        let result = run(data.clone()).await.unwrap().0;
        assert_eq!(result["size"], json!([334., 414., 170.]));
        assert_eq!(result["status"], "mismatch");
        assert_eq!(result["edges"][0]["max"], json!(["rim", "floor"]));
        assert_eq!(result["details"][2]["gap"], 7.);
        data["expectedPart"] = json!("rim");
        data["expected"] = json!([320, 400, 160]);
        assert_eq!(run(data.clone()).await.unwrap().0["status"], "built");
        data["expectedPart"] = json!("missing");
        assert_eq!(
            run(data).await.unwrap_err(),
            StatusCode::UNPROCESSABLE_ENTITY
        );
    }
}

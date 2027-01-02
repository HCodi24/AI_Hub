use super::super::{native_step, project_build};
use super::*;

const INVALID: &str = "Không thể giữ nguyên các bước tạo hình và lắp ghép";
const MISS: &str = "Hãy chọn phần nhô ra khỏi thân chưa được tách";
type Trial<T> = std::result::Result<T, &'static str>;

pub(super) async fn split(doc: &Value, id: Uuid, mut point: [f64; 3]) -> Trial<Value> {
    let parts = doc["parts"].as_array().ok_or(INVALID)?;
    let i = parts
        .iter()
        .position(|p| p["id"] == id.to_string())
        .ok_or(MISS)?;
    let p = &parts[i];
    if !p["group"].is_null() || !p["mount"].is_null() || p["yaw"].as_f64() != Some(0.) {
        return Err("Chưa hỗ trợ chi tiết xoay hoặc có ràng buộc vị trí");
    }
    for (j, x) in point.iter_mut().enumerate() {
        *x -= p["xyz"][j].as_f64().ok_or(INVALID)?;
    }
    let input: project_build::Input = serde_json::from_value(doc.clone()).map_err(|_| INVALID)?;
    let mut host = input.request(i).map_err(|_| INVALID)?;
    host["placement"] = json!({"xyz":[0,0,0],"yaw":0});
    // Probe individual additions against their original prefix. Keep the host
    // program intact so bindings, edge selectors and fit step numbers stay valid.
    let features = host["features"].as_array().ok_or(MISS)?;
    for (j, f) in features.iter().enumerate().rev() {
        if !matches!(f["kind"].as_str(), Some("fuse" | "curvedrod"))
            || (j == 0 && p["shape"].is_null())
        {
            continue;
        }
        let mut base = host.clone();
        base["features"] = json!(&features[..j]);
        let mut start = f.clone();
        if f["kind"] == "fuse" {
            start["kind"] = json!("extrude");
        }
        let strokes = f["sketch"]["strokes"].as_array();
        let mut candidates = vec![];
        if let Some(ss) = strokes.filter(|s| {
            s.len() > 1
                && s.iter().all(|a| {
                    matches!(
                        a["kind"].as_str(),
                        Some("circle" | "rect" | "polygon" | "slot")
                    )
                })
        }) {
            for s in ss {
                let mut single = start.clone();
                single["sketch"]["strokes"] = json!([s]);
                single["sketch"]["constraints"] = json!([]);
                candidates.push(single);
            }
        } else {
            candidates.push(start);
        }
        for start in candidates {
            let mut limb = vec![start];
            if let Some(edge) = features
                .get(j + 1)
                .filter(|e| matches!(e["kind"].as_str(), Some("fillet" | "chamfer")))
            {
                limb.push(edge.clone());
            }
            let parse = |v: Value| serde_json::from_value(v).map_err(|_| INVALID);
            let mut hint = 0.;
            if f["kind"] == "curvedrod" {
                let mut longest = 0.;
                for k in 0..3 {
                    let d = f["points"][1][k].as_f64().ok_or(INVALID)?
                        - f["points"][0][k].as_f64().ok_or(INVALID)?;
                    if d.abs() > longest {
                        longest = d.abs();
                        hint = d.signum() * (k + 1) as f64;
                    }
                }
            }
            let recessed = strokes.is_some_and(|ss| {
                ss.iter().any(|s| s["kind"] == "line") && ss.iter().any(|s| s["kind"] == "circle")
            });
            let Some((status, b)) = native_step::joint(
                parse(base.clone())?,
                parse(json!({"features":limb}))?,
                parse(host.clone())?,
                [point[0], point[1], point[2], hint, recessed as u8 as f64],
            )
            .await
            else {
                continue;
            };
            match status {
                0 => continue,
                -1 => return Err("Chi tiết quá mỏng để chừa thành 1 mm quanh khớp"),
                1 => (),
                _ => return Err(INVALID),
            }
            let mut next = doc.clone();
            if next["sketches"].is_null() {
                next["sketches"] = json!([]);
            }
            let sketches = next["sketches"].as_array_mut().ok_or(INVALID)?;
            let name = format!(
                "Khớp {}",
                1 + parts
                    .iter()
                    .filter(|p| p["name"].as_str().is_some_and(|s| s.starts_with("Khớp ")))
                    .count()
            );
            let mut sketch = |mut s: Value| {
                let key = Uuid::new_v4();
                s["id"] = json!(key);
                s["name"] = json!(name);
                sketches.push(s);
                key
            };
            if f["kind"] == "fuse" {
                limb[0]["sketch"] = json!(sketch(limb[0]["sketch"].clone()));
            }
            // Sketch frame (u, v) for each positive world axis. XZ faces -Y.
            let (bounds, signed_axis, seat, width, tool) =
                (&b[..6], b[6], &b[7..10], b[10], &b[11..]);
            let axis = signed_axis.abs() as usize - 1;
            let (u, v, label, normal) = [
                (1, 2, "YZ", [1, 0, 0]),
                (0, 2, "XZ", [0, -1, 0]),
                (0, 1, "XY", [0, 0, 1]),
            ][axis];
            let dir = signed_axis.signum() * normal[axis] as f64;
            let mut rect = |a: [f64; 2], z: [f64; 2]| {
                sketch(
                    json!({"plane":{"label":label,"normal":normal,"origin":seat},
                "strokes":[{"kind":"rect","construction":false,"a":a,"b":z,"width":1,"sides":6,"sweep":90}]}),
                )
            };
            // Trim the copy inward and the host outward at the same plane.
            // The host tool hugs the exposed end to avoid neighbouring features.
            let mut outline = |bounds: &[f64]| {
                rect(
                    [bounds[u] - seat[u], bounds[v] - seat[v]],
                    [bounds[u + 3] - seat[u], bounds[v + 3] - seat[v]],
                )
            };
            let trim = outline(bounds);
            let remove = outline(tool);
            let peg = rect([-width / 2.; 2], [width / 2.; 2]);
            let feature = |kind: &str, key: Uuid, value: f64| json!({"kind":kind,"sketch":key,"value":value,"axis":0,"count":2});
            limb.push(feature(
                "cut",
                trim,
                -dir * (seat[axis] - bounds[axis]).max(bounds[axis + 3] - seat[axis]),
            ));
            limb.push(feature("fuse", peg, -dir * 3.5));
            let cuts = next["parts"][i]["features"].as_array_mut().ok_or(INVALID)?;
            cuts.push(feature("cut", remove, dir * (tool[axis + 3] - tool[axis])));
            let mut socket = feature("cut", peg, -dir * 3.5);
            socket["grow"] = json!(0.15);
            cuts.push(socket);
            let key = Uuid::new_v4();
            next["parts"].as_array_mut().unwrap().push(json!({
                "id":key,"name":name,"shape":null,"folder":p["folder"].as_str().unwrap_or(""),
                "color":p["color"],"xyz":p["xyz"],"yaw":0,"features":limb,
                "fits":[{"kind":"contact","host":id}]
            }));
            validate(&next).map_err(|_| INVALID)?;
            compiler::rebind(doc, &mut next).map_err(|_| INVALID)?;
            let quality = project_build::verify(&json!({"doc":next}))
                .await
                .map_err(|_| INVALID)?;
            if [id, key]
                .iter()
                .any(|k| quality.solids.get(&k.to_string()) != Some(&1))
            {
                return Err(INVALID);
            }
            return Ok(next);
        }
    }
    Err(MISS)
}

#[tokio::test]
async fn side_pin_splits_and_undo_restores_stock() {
    let id = Uuid::new_v4();
    let circle = Uuid::new_v4();
    let original = json!({"name":"Test","parts":[{"id":id,"name":"Box","color":"#445566","xyz":[0,0,0],"yaw":0,
      "shape":{"kind":"box","length":20,"width":16,"height":16},
      "features":[{"kind":"fuse","sketch":circle,"value":12,"axis":0,"count":2}]}],
      "sketches":[{"id":circle,"name":"Pin","plane":{"label":"YZ","origin":[18,0,0],"normal":[1,0,0]},
      "strokes":[{"kind":"circle","a":[8,8],"b":[12,8],"width":1,"sides":6,"sweep":90}]}]});
    assert_eq!(split(&original, id, [0., 8., 8.]).await.unwrap_err(), MISS);
    let mut thin = original.clone();
    thin["sketches"][0]["strokes"][0]["b"] = json!([9., 8.]);
    assert!(
        split(&thin, id, [30., 8., 8.])
            .await
            .unwrap_err()
            .contains("1 mm")
    );
    let project = Uuid::new_v4();
    let root = std::env::temp_dir().join(format!("cad-joint-{project}"));
    let input = |revision, action| Input {
        project,
        revision,
        action,
        chat: None,
    };
    let history = History {
        past: vec![],
        current: original.clone(),
        future: vec![],
    };
    let opened = transact(&root, input(None, Action::Open { history })).unwrap();
    let revision = |v: &Value| Some(serde_json::from_value(v["revision"].clone()).unwrap());
    let saved = split_colors::save(
        root.clone(),
        input(
            revision(&opened),
            // The second pick is on the limb the first one takes: one split, one undo step.
            Action::SplitJoint {
                picks: vec![
                    JointPick { part: id, point: [30., 8., 8.] },
                    JointPick { part: id, point: [28., 8., 8.] },
                ],
            },
        ),
    )
    .await
    .unwrap()
    .0;
    assert_eq!(saved["split"]["count"], 1, "{}", saved["split"]);
    let doc = &saved["history"]["current"];
    let parts = doc["parts"].as_array().unwrap();
    assert_eq!(parts.len(), 2);
    let socket = &parts[0]["features"][2];
    let peg = &parts[1]["features"][2];
    assert_eq!(socket["sketch"], peg["sketch"]);
    assert_eq!(socket["grow"], 0.15);
    assert_eq!(socket["value"], peg["value"]);
    let model: project_build::Input = serde_json::from_value(doc.clone()).unwrap();
    let req = |i| serde_json::from_value(model.request(i).unwrap()).unwrap();
    assert!(
        native_step::overlap(Json([req(0), req(1)]))
            .await
            .unwrap()
            .0
            < 1e-6
    );
    let persisted = transact(&root, input(revision(&saved), Action::SplitColors)).unwrap();
    let again = split_colors::save(
        root.clone(),
        input(
            revision(&saved),
            Action::SplitJoint {
                picks: vec![JointPick {
                    part: serde_json::from_value(parts[1]["id"].clone()).unwrap(),
                    point: [30., 8., 8.],
                }],
            },
        ),
    )
    .await
    .unwrap()
    .0;
    assert_eq!(again["revision"], saved["revision"]);
    assert_eq!(again["history"], persisted["history"]);
    let undo = transact(&root, input(revision(&saved), Action::Undo { chat: false })).unwrap();
    assert_eq!(undo["history"]["current"], original);
    std::fs::remove_dir_all(root).unwrap();
}

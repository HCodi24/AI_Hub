use super::super::{native_step, project_build};
use super::*;

pub(super) async fn save(root: std::path::PathBuf, mut input: Input) -> Result<Json<Value>> {
    let dir = root.clone();
    let read = Input {
        project: input.project,
        chat: input.chat,
        revision: input.revision,
        action: Action::SplitColors,
    };
    let mut session = tokio::task::spawn_blocking(move || transact(&dir, read))
        .await
        .map_err(|_| IO)??;
    let mut doc = session["history"]["current"].clone();
    let (count, skipped) = if let Action::SplitJoint { picks } = &input.action {
        // Every pick costs several solid builds.
        if picks.len() > 16 {
            return Err(BAD);
        }
        let (mut count, mut skipped) = (0, vec![]);
        for pick in picks {
            match super::split_joint::split(&doc, pick.part, pick.point).await {
                Ok(next) => {
                    doc = next;
                    count += 1;
                }
                Err(reason) => skipped.push(reason.to_owned()),
            }
        }
        (count, skipped)
    } else {
        split(&mut doc).await
    };
    if count > 0 {
        let selected = serde_json::from_value(session["selected"].clone()).map_err(|_| IO)?;
        input.action = Action::Change { doc, selected };
        session = tokio::task::spawn_blocking(move || transact(&root, input))
            .await
            .map_err(|_| IO)??;
    }
    session["split"] = json!({"count":count,"skipped":skipped});
    Ok(Json(session))
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}

async fn split(doc: &mut Value) -> (usize, Vec<String>) {
    let n = list(&doc["parts"]).len();
    let mut pending: Vec<_> = (0..n).collect();
    // Retry after a parent has gained enough thickness to receive a child.
    loop {
        let mut failed = vec![];
        let mut skipped = vec![];
        for &i in &pending {
            match trial(doc, i).await {
                Ok(next) => *doc = next,
                Err(reason) => {
                    failed.push(i);
                    skipped.push(format!(
                        "{} – {reason}",
                        doc["parts"][i]["name"].as_str().unwrap_or("?")
                    ));
                }
            }
        }
        if failed.len() == pending.len() {
            // A base carries other parts and sits on none: not a colour insert to report.
            let parts = list(&doc["parts"]);
            let base = |p: &Value| {
                list(&p["fits"]).is_empty()
                    && parts
                        .iter()
                        .any(|q| list(&q["fits"]).iter().any(|f| f["host"] == p["id"]))
            };
            // Nor is a joint limb: it sits on a host of its own colour.
            let limb = |p: &Value| {
                parts
                    .iter()
                    .any(|h| h["id"] == p["fits"][0]["host"] && h["color"] == p["color"])
            };
            let skipped = failed
                .iter()
                .zip(skipped)
                .filter(|(&i, _)| !base(&parts[i]) && !limb(&parts[i]))
                .map(|(_, reason)| reason)
                .collect();
            return (n - failed.len(), skipped);
        }
        pending = failed;
    }
}

async fn trial(doc: &Value, i: usize) -> std::result::Result<Value, &'static str> {
    let parts = list(&doc["parts"]);
    let p = &parts[i];
    let features = list(&p["features"]);
    let base = &p["features"][0];
    if !p["shape"].is_null()
        || base["kind"] != "extrude"
        || features
            .iter()
            .skip(1)
            .any(|f| !matches!(f["kind"].as_str(), Some("fillet" | "chamfer" | "cut")))
    {
        return Err("chỉ hỗ trợ đùn biên kín và hoàn thiện");
    }
    let fits = list(&p["fits"]);
    let fit = &p["fits"][0];
    let invalid = "liên kết không được hỗ trợ";
    if fits.len() > 1
        || (!fits.is_empty() && !matches!(fit["kind"].as_str(), Some("opening" | "contact")))
    {
        return Err(invalid);
    }
    let input: project_build::Input = serde_json::from_value(doc.clone()).map_err(|_| invalid)?;
    let request =
        |j| serde_json::from_value(input.request(j).map_err(|_| invalid)?).map_err(|_| invalid);
    let color = |j: usize| parts[j]["color"].as_str().unwrap_or("");
    let mut hosts = vec![];
    for (j, h) in parts.iter().enumerate() {
        if j == i || color(i).eq_ignore_ascii_case(color(j)) {
            continue;
        }
        if !fits.is_empty() {
            if h["id"] == fit["host"] {
                hosts.push(j)
            }
        } else if native_step::contacts(vec![request(i)?, request(j)?], vec![])
            .await
            .map_err(|_| invalid)?
            .1[1]
            == 1
        {
            hosts.push(j)
        }
    }
    // A middle layer can touch both its support and decorations on its front.
    // Only the support intersects a short extrusion behind the sketch.
    let height = base["value"].as_f64().ok_or(invalid)?;
    if hosts.len() > 1 {
        let mut back = input.request(i).map_err(|_| invalid)?;
        back["features"] = json!([back["features"][0]]);
        back["features"][0]["value"] = json!(-height.signum() * 0.1);
        let mut requests = vec![serde_json::from_value(back).map_err(|_| invalid)?];
        for &host in &hosts {
            requests.push(request(host)?);
        }
        let (_, links, _, _) = native_step::contacts(requests, vec![])
            .await
            .map_err(|_| invalid)?;
        hosts = hosts
            .into_iter()
            .zip(&links[1..])
            .filter_map(|(host, link)| (*link == 2).then_some(host))
            .collect();
    }
    let &[j] = hosts.as_slice() else {
        return Err("không xác định được một chi tiết đỡ khác màu");
    };
    let h = &parts[j];
    if [p, h]
        .iter()
        .any(|v| !v["mount"].is_null() || v["yaw"].as_f64() != Some(0.))
    {
        return Err("vị trí lắp hoặc góc xoay chưa hỗ trợ");
    }
    let opening = fit["kind"] == "opening";
    let sketch = |id: &Value| list(&doc["sketches"]).iter().find(|s| s["id"] == *id);
    let source = sketch(&base["sketch"]).ok_or("thiếu biên kín")?;
    let vector = |v: &Value| serde_json::from_value::<[f64; 3]>(v.clone()).map_err(|_| invalid);
    let normal = vector(&source["plane"]["normal"])?;
    let origin = vector(&source["plane"]["origin"])?;
    let xyz = vector(&p["xyz"])?;
    // Primitive placement is baked into the stock before feature replay.
    let offset = if h["shape"].is_null() {
        vector(&h["xyz"])?
    } else {
        [0.; 3]
    };
    let mouth: [f64; 3] = std::array::from_fn(|k| origin[k] + xyz[k] - offset[k]);
    let depth = if opening {
        let step = fit["feature"]
            .as_u64()
            .and_then(|v| v.checked_sub(1))
            .ok_or(invalid)? as usize;
        let cut = &h["features"][step];
        let d = fit["depth"].as_f64().ok_or(invalid)?;
        if d <= 0.
            || cut["kind"] != "cut"
            || cut["sketch"] != fit["sketch"]
            || cut["value"].as_f64().map(f64::abs) != Some(d)
        {
            return Err(invalid);
        }
        let pocket = sketch(&fit["sketch"]).ok_or(invalid)?;
        let start = vector(&pocket["plane"]["origin"])?;
        let axis = vector(&pocket["plane"]["normal"])?;
        let distance = cut["value"].as_f64().ok_or(invalid)?;
        let delta = -height.signum() * d;
        let gap: f64 = (0..3).map(|k| (start[k] - mouth[k]) * normal[k]).sum();
        if gap.abs() > 1e-6 || (0..3).any(|k| (axis[k] * distance - normal[k] * delta).abs() > 1e-6)
        {
            return Err("rãnh không cùng mặt hoặc hướng");
        }
        d
    } else {
        1.5
    };
    let delta = -height.signum() * depth;
    for cut in list(&h["features"]) {
        if cut["kind"] != "cut" || cut["grow"] != 0.15 {
            continue;
        }
        if let Some(s) = sketch(&cut["sketch"]) {
            let start = vector(&s["plane"]["origin"])?;
            let distance = cut["value"].as_f64().ok_or(invalid)?;
            if s["strokes"] == source["strokes"]
                && s["plane"]["normal"] == source["plane"]["normal"]
                && (0..3).all(|k| (start[k] + distance * normal[k] - mouth[k]).abs() < 1e-6)
            {
                return Err("đã tách màu");
            }
        }
    }
    let mut next = doc.clone();
    let mut add_sketch = |position: [f64; 3]| {
        let mut s = source.clone();
        let id = Uuid::new_v4();
        s["id"] = json!(id);
        s["plane"]["origin"] = json!(position);
        next["sketches"].as_array_mut().unwrap().push(s);
        id
    };
    let outline = add_sketch(mouth);
    let bottom = add_sketch(std::array::from_fn(|k| origin[k] + delta * normal[k]));
    let insert = &mut next["parts"][i];
    insert["features"][0]["sketch"] = json!(bottom);
    insert["features"][0]["value"] = json!(height - delta);
    insert["fits"] = json!([{"kind":"contact","host":h["id"]}]);
    if let Some(bindings) = next.get_mut("bindings").and_then(Value::as_array_mut) {
        bindings.retain(|b| {
            let field = b["field"].as_str().unwrap_or("");
            b["id"] != p["id"] || (field != "features.0.value" && !field.starts_with("fits."))
        });
    }
    let cuts = &mut next["parts"][j]["features"];
    if cuts.is_null() {
        *cuts = json!([])
    }
    cuts.as_array_mut()
        .ok_or(invalid)?
        .push(json!({"kind":"cut","grow":0.15,"value":delta,"sketch":outline,"axis":0,"count":2}));

    validate(&next).map_err(|_| "vượt giới hạn bản vẽ")?;
    compiler::rebind(doc, &mut next).map_err(|_| invalid)?;
    // Verify full stock across the grown footprint, including 1 mm below the floor.
    let model: project_build::Input = serde_json::from_value(next.clone()).map_err(|_| invalid)?;
    let mut probe = model.request(j).map_err(|_| invalid)?;
    let tool = probe["features"]
        .as_array_mut()
        .and_then(|v| v.last_mut())
        .ok_or(invalid)?;
    let length = if opening { 1. } else { depth + 1. };
    if opening {
        tool["sketch"]["plane"]["origin"] = json!(std::array::from_fn::<_, 3, _>(
            |k| mouth[k] + delta * normal[k]
        ));
    }
    tool["value"] = json!(delta.signum() * length);
    let floor = "không xác nhận được đáy dày 1 mm";
    if !native_step::full_stock(serde_json::from_value(probe).map_err(|_| invalid)?)
        .await
        .map_err(|_| floor)?
    {
        return Err(floor);
    }
    project_build::verify(&json!({"doc":next}))
        .await
        .map_err(|_| "không đạt kiểm tra lắp ghép hoặc kích thước")?;
    Ok(next)
}

#[cfg(test)]
#[tokio::test]
async fn shared_inserts_keep_their_front_faces() {
    let sketch = Uuid::new_v4();
    let insert = |x| {
        json!({"id":Uuid::new_v4(),"name":"Mắt","color":"#ffffff","xyz":[x,3,10],"yaw":0,
        "features":[{"kind":"extrude","sketch":sketch,"value":2,"axis":0,"count":2}]})
    };
    let original = json!({"name":"Test","dimensionTarget":{"source":"user","size":[20,10,12]},
        "parts":[{"id":Uuid::new_v4(),"name":"Thân","color":"#000000","xyz":[0,0,0],"yaw":0,
        "shape":{"kind":"box","length":20,"width":10,"height":10}},insert(3),insert(13)],
        "sketches":[{"id":sketch,"name":"Mắt","plane":{"label":"XY","origin":[0,0,0],"normal":[0,0,1]},
        "strokes":[{"kind":"rect","a":[0,0],"b":[4,4],"width":1,"sides":6,"sweep":90}]}]});
    let project = Uuid::new_v4();
    let root = std::env::temp_dir().join(format!("cad-split-{project}"));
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
    let result = save(root.clone(), input(revision(&opened), Action::SplitColors))
        .await
        .unwrap()
        .0;
    assert_eq!(result["split"]["count"], 2, "{}", result["split"]);
    assert_eq!(result["split"]["skipped"], json!([]), "the base is not reported");
    let doc = &result["history"]["current"];
    let cuts = list(&doc["parts"][0]["features"]);
    assert_eq!(cuts.len(), 2);
    assert!(
        cuts.iter()
            .all(|c| c["kind"] == "cut" && c["grow"] == 0.15 && c["value"] == -1.5)
    );
    let model: project_build::Input = serde_json::from_value(doc.clone()).unwrap();
    for i in 1..=2 {
        let req = serde_json::from_value(model.request(i).unwrap()).unwrap();
        let bounds = native_step::generate(req).await.unwrap().2;
        assert!((bounds[2] - 8.5).abs() < 1e-5 && (bounds[5] - 12.).abs() < 1e-5);
    }
    project_build::verify(&json!({"doc":doc})).await.unwrap();
    let again = save(root.clone(), input(revision(&result), Action::SplitColors))
        .await
        .unwrap()
        .0;
    assert_eq!(again["split"]["count"], 0);
    assert_eq!(revision(&again), revision(&result));
    assert_eq!(again["history"], result["history"]);
    let undo = transact(&root, input(revision(&again), Action::Undo { chat: false })).unwrap();
    assert_eq!(undo["history"]["current"], original);
    std::fs::remove_dir_all(root).unwrap();
}

use super::*;
use mutis_cad::features::uses_profile;

pub(super) fn requested(cmd: &V) -> bool {
    cmd.get("construction").is_some()
        || cmd["parts"]
            .as_array()
            .is_some_and(|parts| parts.iter().any(|p| p.get("openTray").is_some()))
}

fn labels<'a>(plan: &'a V, key: &str) -> Result<Vec<&'a str>> {
    let items = plan[key].as_array().context("Missing construction list")?;
    ensure!(items.len() <= 100, "Construction list too long");
    items
        .iter()
        .map(|x| {
            x.as_str()
                .map(str::trim)
                .filter(|s| !s.is_empty() && s.chars().count() <= 200)
                .context("Invalid construction label")
        })
        .collect()
}

fn check_plan(plan: &V, parts: &[V]) -> Result<()> {
    labeled_fields(
        plan,
        "body integral separate uncertain sequence views fits name",
        "$.construction",
    )?;
    let body = plan["body"].as_str().context("Missing body")?.trim();
    let separate = labels(plan, "separate")?;
    let integral = labels(plan, "integral")?;
    labels(plan, "uncertain")?;
    ensure!(
        !labels(plan, "sequence")?.is_empty(),
        "Missing build sequence"
    );
    let names: HashSet<_> = parts
        .iter()
        .filter_map(|p| p["name"].as_str().map(str::trim))
        .collect();
    let declared: HashSet<_> = separate.iter().copied().chain([body]).collect();
    ensure!(
        !body.is_empty()
            && names == declared
            && names.len() == parts.len()
            && declared.len() == separate.len() + 1,
        "Construction must name the body and every separate part once"
    );
    ensure!(
        integral.iter().all(|name| !names.contains(name)),
        "Integral features must be fused with the body, not separate parts"
    );
    let main = parts
        .iter()
        .find(|p| p["name"].as_str().map(str::trim) == Some(body))
        .context("Missing body")?;
    ensure!(
        parts
            .iter()
            .all(|p| p.get("openTray").is_none() || p["name"] == main["name"]),
        "openTray must be the main body"
    );
    ensure!(
        main.get("repeat").is_none_or(|r| r == 1),
        "Expected one main body"
    );
    Ok(())
}

// Resolve names after the compiler expands repeats and openTray. Keep IDs for later edits.
pub(super) fn attach_fits(cmd: &V, doc: &mut V) -> Result<()> {
    let plan = &cmd["construction"];
    if plan.is_null() {
        return Ok(());
    }
    let fits = list(&plan["fits"])?;
    let separate = labels(plan, "separate")?;
    ensure!(fits.len() <= 100, "Too many fits");
    for name in &separate {
        ensure!(
            fits.iter().any(|f| f["part"] == *name),
            "Missing construction.fits for {name}"
        );
    }
    if fits.is_empty() {
        return Ok(());
    }
    let mut ranges = HashMap::new();
    let mut end = doc["parts"].as_array().context("Missing parts")?.len();
    for raw in list(&cmd["parts"])?.iter().rev() {
        ensure!(raw.get("id").is_none(), "Declare fits only on new parts");
        let start = end
            .checked_sub(raw["repeat"].as_u64().unwrap_or(1) as usize)
            .context("Invalid repeat")?;
        ranges.insert(
            raw["name"].as_str().context("Missing part name")?.trim(),
            start..end,
        );
        end = start;
    }
    for (index, f) in fits.iter().enumerate() {
        fields(
            f,
            "part host kind feature depth clearance angle",
            &format!("$.construction.fits[{index}]"),
        )?;
        let name = f["part"].as_str().context("Missing fit part")?;
        let host = f["host"].as_str().context("Missing fit host")?;
        ensure!(
            separate.contains(&name) && name != host,
            "Invalid fit part {name}"
        );
        let parent = ranges
            .get(host)
            .filter(|r| r.len() == 1)
            .context("Expected one receiving host")?
            .start;
        let receiver = &doc["parts"][parent];
        let mut fit = f.clone();
        fit.as_object_mut().unwrap().remove("part");
        fit["host"] = receiver["id"].clone();
        let kind = f["kind"].as_str().context("Missing fit kind")?;
        if kind == "contact" {
            fields(f, "part host kind", "contact")?;
        } else {
            ensure!(
                matches!(kind, "through" | "clearance" | "slot" | "opening" | "hinge"),
                "Unknown fit kind"
            );
            let step = f["feature"]
                .as_u64()
                .and_then(|n| n.checked_sub(1))
                .context("Missing receiving cut")? as usize;
            let cut = &receiver["features"][step];
            ensure!(
                cut["kind"] == "cut" && cut["sketch"].is_string(),
                "{host} needs a receiving cut at step {}",
                step + 1
            );
            fit["sketch"] = cut["sketch"].clone();
            ensure!(
                f["depth"].as_f64().is_some_and(|d| d > 0. && d <= 1e6),
                "Invalid receiving depth"
            );
            if let Some(c) = f.get("clearance") {
                ensure!(
                    c.as_f64().is_some_and(|d| (0.0..=1e6).contains(&d)),
                    "Invalid clearance"
                );
            }
            if kind == "hinge" {
                ensure!(
                    f["angle"]
                        .as_f64()
                        .is_some_and(|a| a != 0. && a.abs() <= 360.),
                    "Missing hinge travel"
                );
            } else {
                ensure!(f.get("angle").is_none(), "Only hinges have travel");
            }
        }
        for i in ranges[name].clone() {
            let p = &mut doc["parts"][i];
            if p.get("fits").is_none() {
                p["fits"] = json!([])
            }
            let entries = p["fits"].as_array_mut().context("Invalid fits")?;
            ensure!(
                entries.len() < 16 && !entries.contains(&fit),
                "Duplicate or excessive fit"
            );
            entries.push(fit.clone());
        }
    }
    Ok(())
}

// Check evaluated coordinates, including parameter expressions, before staging.
pub(super) fn check_views(plan: &V, doc: &V) -> Result<()> {
    let Some(raw) = plan.get("views") else {
        return Ok(());
    };
    let views = raw
        .as_array()
        .context("Expected construction.views array")?;
    ensure!((1..=5).contains(&views.len()), "Expected 1 to 5 views");
    let body = list(&doc["parts"])?
        .iter()
        .find(|p| p["name"] == plan["body"])
        .context("Missing outline body")?;
    for (i, view) in views.iter().enumerate() {
        labeled_fields(
            view,
            "outline hidden edges name",
            &format!("$.construction.views[{i}]"),
        )?;
        ensure!(
            view["outline"]
                .as_str()
                .is_some_and(|s| !s.trim().is_empty() && s.len() <= 2048),
            "Missing outline"
        );
        labels(view, "hidden")?;
        let edges = view["edges"].as_array().context("Expected view edges")?;
        ensure!(edges.len() <= 100, "Too many outline edges");
        for (j, edge) in edges.iter().enumerate() {
            labeled_fields(
                edge,
                "feature stroke plane kind name",
                &format!("$.construction.views[{i}].edges[{j}]"),
            )?;
            if let Err(err) = check_edge(edge, body, doc) {
                let features = list(&body["features"])?;
                let op = edge["feature"]
                    .as_u64()
                    .and_then(|n| n.checked_sub(1))
                    .and_then(|n| features.get(n as usize))
                    .unwrap_or(&V::Null);
                let reference_only = !uses_profile(&op["kind"]);
                // Only a unique consumer of the exact same sketch can prove
                // that a reference is redundant. A similar slope is insufficient.
                if reference_only && op["sketch"].is_string() {
                    let mut owners = features
                        .iter()
                        .enumerate()
                        .filter(|(_, f)| uses_profile(&f["kind"]) && f["sketch"] == op["sketch"]);
                    if let (Some((owner, _)), None) = (owners.next(), owners.next()) {
                        let mut resolved = edge.clone();
                        resolved["feature"] = json!(owner + 1);
                        if check_edge(&resolved, body, doc).is_ok() {
                            continue;
                        }
                    }
                }
                let reason = format!("{err:#}");
                let mut candidates = Vec::new();
                let mut actual = V::Null;
                let mut profile = None;
                for (fi, feature) in list(&body["features"])?.iter().enumerate() {
                    let Some(sketch) = list(&doc["sketches"])?
                        .iter()
                        .find(|s| s["id"] == feature["sketch"])
                    else {
                        continue;
                    };
                    let strokes = list(&sketch["strokes"])?;
                    if edge["feature"] == fi + 1 {
                        let line = edge["stroke"]
                            .as_u64()
                            .and_then(|n| n.checked_sub(1))
                            .and_then(|n| strokes.get(n as usize));
                        actual = json!({"normal":sketch["plane"]["normal"],"stroke":line});
                        profile = list(&doc["sketches"])?
                            .iter()
                            .position(|s| s["id"] == sketch["id"]);
                    }
                    if !uses_profile(&feature["kind"]) || candidates.len() >= 12 {
                        continue;
                    }
                    let mut probe = edge.clone();
                    probe["feature"] = json!(fi + 1);
                    for (si, line) in strokes.iter().enumerate() {
                        probe["stroke"] = json!(si + 1);
                        if check_edge(&probe, body, doc).is_ok() {
                            candidates.push(
                                json!({"feature":fi+1,"stroke":si+1,"a":line["a"],"b":line["b"]}),
                            );
                            if candidates.len() == 12 {
                                break;
                            }
                        }
                    }
                }
                if reference_only {
                    profile = None;
                }
                let line = &actual["stroke"];
                let message = format!(
                    "Ảnh {}, bước {} ({}), nét {} cần {} trên {}. {reason}. A={}, B={}, pháp tuyến={}",
                    i + 1,
                    edge["feature"],
                    op["kind"],
                    edge["stroke"],
                    edge["kind"],
                    edge["plane"],
                    line["a"],
                    line["b"],
                    actual["normal"]
                );
                return Err(err.context(OutlineIssue { message, view:i, edge:j, profile,
                    evidence:json!({"operation":op["kind"],"referenceOnly":reference_only,"view":i+1,"outline":view["outline"],"required":edge,"actual":actual,"candidates":candidates}) }));
            }
        }
    }
    Ok(())
}

#[derive(Debug)]
pub(super) struct OutlineIssue {
    pub message: String,
    pub view: usize,
    pub edge: usize,
    pub profile: Option<usize>,
    pub evidence: V,
}

impl std::fmt::Display for OutlineIssue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

fn check_edge(edge: &V, body: &V, doc: &V) -> Result<()> {
    let at = |key: &str| {
        edge[key]
            .as_u64()
            .and_then(|v| usize::try_from(v).ok())
            .and_then(|v| v.checked_sub(1))
            .context("Expected one-based index")
    };
    let feature = list(&body["features"])?
        .get(at("feature")?)
        .context("Không tìm thấy bước dựng")?;
    ensure!(
        uses_profile(&feature["kind"]),
        "Bước này không dùng biên dạng. Kiểm tra lại số bước"
    );
    let sketch = list(&doc["sketches"])?
        .iter()
        .find(|s| s["id"] == feature["sketch"])
        .context("Missing profile")?;
    let axis = match edge["plane"].as_str() {
        Some("YZ") => 0,
        Some("XZ") => 1,
        Some("XY") => 2,
        _ => bail!("Unknown outline plane"),
    };
    ensure!(
        sketch["plane"]["normal"][axis]
            .as_f64()
            .is_some_and(|v| v.abs() > 1. - 1e-10),
        "Wrong profile plane"
    );
    let line = &sketch["strokes"][at("stroke")?];
    ensure!(
        line["kind"] == "line" && line["construction"] == false,
        "Expected solid profile line"
    );
    let spans = |axis: usize| -> Result<bool> {
        let a = line["a"][axis].as_f64().context("Invalid start")?;
        let b = line["b"][axis].as_f64().context("Invalid end")?;
        Ok((a - b).abs() > 1e-6)
    };
    let actual = match (spans(0)?, spans(1)?) {
        (true, true) => "inclined",
        (true, false) => "horizontal",
        (false, true) => "vertical",
        _ => bail!("Zero length edge"),
    };
    ensure!(edge["kind"] == actual, "Profile is {actual}");
    Ok(())
}

pub(super) fn prepare(doc: &V, cmd: &mut V) -> Result<()> {
    let parts = list(&cmd["parts"])?;
    if let Some(plan) = cmd.get("construction") {
        check_plan(plan, parts)?;
    }
    ensure!(
        parts.iter().filter(|p| p.get("openTray").is_some()).count() <= 1,
        "Only one openTray body is supported"
    );
    cmd.as_object_mut()
        .context("Invalid program")?
        .remove("construction");
    expand_tray(doc, cmd)
}

// Lower to ordinary editable sketches and features. The existing binding engine
// then handles parameter edits, export and re-opening without a new shape type.
fn expand_tray(doc: &V, cmd: &mut V) -> Result<()> {
    let Some(index) = list(&cmd["parts"])?
        .iter()
        .position(|p| p.get("openTray").is_some())
    else {
        return Ok(());
    };
    let dim = |key: &str| {
        cmd["parameters"]
            .get(key)
            .unwrap_or(&doc["parameters"][key])
            .as_f64()
            .filter(|v| *v > 0.)
            .context("openTray needs positive W,D,H,T,B")
    };
    let (w, d, h, t, b) = (dim("W")?, dim("D")?, dim("H")?, dim("T")?, dim("B")?);
    ensure!(2. * t < w.min(d) && b < h, "Walls or floor leave no cavity");
    let part = &mut cmd["parts"][index];
    ensure!(
        part["openTray"] == true
            && ["id", "shape", "rod", "append", "repeat"]
                .iter()
                .all(|k| part.get(k).is_none()),
        "openTray requires a single new part without shape, rod or append"
    );
    let outer = Uuid::new_v4().to_string();
    let inside = Uuid::new_v4().to_string();
    let mut features = vec![
        json!({"kind":"extrude","sketch":outer,"value":"=H"}),
        json!({"kind":"cut","sketch":inside,"support":"fixed","value":"=B-H"}),
    ];
    features.extend_from_slice(list(&part["features"])?);
    part.as_object_mut()
        .context("Invalid tray")?
        .remove("openTray");
    part["features"] = V::Array(features);
    let mut sketches = list(&cmd["sketches"])?.to_vec();
    sketches.push(json!({"key":outer,"name":"Biên ngoài","strokes":[
        {"kind":"rect","a":[0,0],"b":["=W","=D"]}]}));
    sketches.push(json!({"key":inside,"name":"Khoang trong",
        "plane":{"origin":[0,0,"=H"],"normal":[0,0,1]},"strokes":[
        {"kind":"rect","a":["=T","=T"],"b":["=W-T","=D-T"]}]}));
    cmd["sketches"] = V::Array(sketches);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[cfg(feature = "native-step")]
    async fn build_body(doc: &V) -> V {
        use axum::{body::to_bytes, Json};
        let mut input = doc.clone();
        input["cached"] = json!(vec![false; doc["parts"].as_array().unwrap().len()]);
        input["only"] = json!(0);
        let body =
            crate::api::cad::project_build::build(Json(serde_json::from_value(input).unwrap()))
                .await
                .unwrap();
        let frame = to_bytes(body, 16 * 1024 * 1024).await.unwrap();
        let len = u32::from_le_bytes(frame[..4].try_into().unwrap()) as usize;
        let meta: V = serde_json::from_slice(&frame[4..4 + len]).unwrap();
        assert!(meta.get("error").is_none(), "{meta}");
        let size = meta["stepSize"].as_u64().unwrap() as usize;
        let step = String::from_utf8_lossy(&frame[4 + len..4 + len + size]);
        assert_eq!(step.matches("MANIFOLD_SOLID_BREP").count(), 1, "{meta}");
        meta
    }

    #[test]
    fn photo_program_names_preserve_geometry_and_field_errors() {
        let empty = json!({"name":"QA","parts":[]});
        let mut cmd = json!({"op":"program","name":"Housing / QA",
            "parts":[{"name":"Body","shape":{"kind":"box","length":10,"width":20,"height":5}}]});
        let built = compile(&empty, &cmd, None).unwrap();
        assert_eq!(built["doc"]["name"], "Housing - QA");
        cmd["construction"] = json!({"body":"Body","name":"assembly","integral":[],"separate":[],
            "uncertain":[],"sequence":["Build"],"views":[{"name":"Side","outline":"Box","hidden":[],"edges":[]}]});
        cmd["expect"] = json!({"name":"Envelope","count":1});
        let doc = &compile(&empty, &cmd, None).unwrap()["doc"];
        assert_eq!(doc["parts"][0]["shape"], built["doc"]["parts"][0]["shape"]);
        cmd["construction"]["views"][0]["offsetTypo"] = json!(7);
        assert!(compile(&empty, &cmd, None)
            .unwrap_err()
            .to_string()
            .contains("construction.views[0].offsetTypo"));
        cmd["construction"]["views"][0]["name"] = json!({"cut":true});
        cmd["construction"]["views"][0]
            .as_object_mut()
            .unwrap()
            .remove("offsetTypo");
        assert!(compile(&empty, &cmd, None).is_err());
        let update = json!({"op":"program","name":"Other","parts":[{"id":doc["parts"][0]["id"],"name":"Cover"}]});
        assert_eq!(
            compile(doc, &update, None).unwrap()["doc"]["name"],
            doc["name"]
        );
    }

    #[tokio::test]
    async fn outline_intersection_keeps_inclined_second_stroke() {
        let empty = json!({"name":"QA","parts":[]});
        let cmd = json!({"op":"program",
            "construction":{"body":"Box","integral":[],"separate":[],"uncertain":[],"sequence":["Base","Intersect"],
                "views":[{"outline":"Front","hidden":[],"edges":[]},{"outline":"Side","hidden":[],"edges":[
                    {"plane":"YZ","feature":2,"stroke":2,"kind":"inclined"}]}]},
            "sketches":[{"key":"base","strokes":[{"kind":"rect","a":[0,0],"b":[20,400]}]},
            {"key":"side","plane":{"label":"YZ","normal":[1,0,0],"origin":[0,0,0]},"strokes":[
                {"kind":"line","a":[300,17],"b":[360,17]},
                {"kind":"line","a":[360,17],"b":[390,62]},
                {"kind":"line","a":[390,62],"b":[300,62]},
                {"kind":"line","a":[300,62],"b":[300,17]}]}],
            "parts":[{"name":"Box","features":[{"kind":"extrude","sketch":"base","value":100},
                {"kind":"common","sketch":"side","value":15}]}]});
        let built = compile_with_repairs(&empty, cmd.clone(), None, &[]).unwrap();
        assert!(built.get("outlineRepair").is_none(), "{}", built["error"]);
        let doc = &built["doc"];
        #[cfg(feature = "native-step")]
        assert!((build_body(doc).await["volume"].as_f64().unwrap() - 50625.).abs() < 0.001);
        let mut body = doc["parts"][0].clone();
        let edge = &cmd["construction"]["views"][1]["edges"][0];
        for op in [
            "common", "revolve", "sweep", "extrude", "cut", "fuse", "loft",
        ] {
            body["features"][1]["kind"] = json!(op);
            check_edge(edge, &body, doc).unwrap();
        }
        body["features"][1]["kind"] = json!("fillet");
        assert!(check_edge(edge, &body, doc).is_err());
        let mut alias = doc.clone();
        alias["parts"][0]["features"]
            .as_array_mut()
            .unwrap()
            .push(json!({"kind":"fillet","sketch":body["features"][1]["sketch"]}));
        let mut plan = cmd["construction"].clone();
        plan["views"][1]["edges"][0]["feature"] = json!(3);
        check_views(&plan, &alias).unwrap();
        let duplicate = alias["parts"][0]["features"][1].clone();
        alias["parts"][0]["features"]
            .as_array_mut()
            .unwrap()
            .push(duplicate);
        let err = check_views(&plan, &alias).unwrap_err();
        let issue = err.downcast_ref::<OutlineIssue>().unwrap();
        assert!(issue.profile.is_none());
        assert_eq!(issue.evidence["referenceOnly"], true);
        assert!(issue.message.contains("fillet"));
        alias["parts"][0]["features"][2]["sketch"] = V::Null;
        assert!(check_views(&plan, &alias).is_err());
        let mut wrong = cmd.clone();
        wrong["sketches"][1]["strokes"][1]["b"] = json!([360, 62]);
        assert!(compile_with_repairs(&empty, wrong, None, &[])
            .unwrap()
            .get("outlineRepair")
            .is_some());
    }

    #[tokio::test]
    async fn photo_outline_checks_resolved_body_profile() {
        let empty = json!({"name":"QA","parts":[]});
        let mut cmd = json!({"op":"program","parameters":{"Offset":12},
            "construction":{"body":"Bracket","integral":[],"separate":[],"uncertain":[],"sequence":["Extrude"],
                "views":[{"outline":"Side slope","hidden":["Rear"],"edges":[{"plane":"YZ","feature":1,"stroke":1,"kind":"inclined"}]}]},
            "sketches":[{"key":"side","plane":{"label":"YZ","normal":[1,0,0],"origin":[0,0,0]},"strokes":[
                {"kind":"line","a":[0,0],"b":["=Offset",40]},
                {"kind":"line","a":["=Offset",40],"b":[60,40]},
                {"kind":"line","a":[60,40],"b":[60,0]},
                {"kind":"line","a":[60,0],"b":[0,0]}]}],
            "parts":[{"name":"Bracket","features":[{"kind":"extrude","sketch":"side","value":5}]}]});
        let views = &mut cmd["construction"]["views"];
        let side = views[0].clone();
        *views = json!([{"outline":"Front","hidden":["Slope"],"edges":[]},side]);
        let sloped = compile(&empty, &cmd, None).unwrap();
        assert_eq!(sloped["changed"], 1);
        cmd["parameters"]["Offset"] = json!(0);
        assert!(format!("{:#}", compile(&empty, &cmd, None).unwrap_err())
            .contains("Profile is vertical"));
        let reason = compile(&empty, &cmd, None).unwrap_err().to_string();
        assert!(
            reason.contains("Profile is vertical") && reason.contains("[0,0]"),
            "{reason}"
        );
        let run = |c: V, patches: &[V]| compile_with_repairs(&empty, c, None, patches);
        let issue = run(cmd.clone(), &[]).unwrap();
        assert!(issue["outlineRepair"]["feedback"]
            .as_str()
            .unwrap()
            .contains("Profile is vertical"));
        let fix = json!({"op":"outlineRepair","feature":1,"stroke":1,"moves":[
            {"stroke":1,"end":"b","point":[12,40]},{"stroke":2,"end":"a","point":[12,40]}]});
        let mut unrelated = fix.clone();
        unrelated["moves"][0]["stroke"] = json!(3);
        assert!(run(cmd.clone(), &[unrelated]).is_err());
        let fixed = run(cmd.clone(), &[fix.clone()]).unwrap();
        assert_eq!(
            fixed["doc"]["sketches"][0]["strokes"][0]["b"],
            json!([12, 40])
        );
        let mut wrong = cmd.clone();
        wrong["parameters"]["Offset"] = json!(12);
        wrong["construction"]["views"][1]["edges"][0]["stroke"] = json!(2);
        let mismatch = run(wrong.clone(), &[]).unwrap();
        assert!(mismatch["outlineRepair"]["feedback"]
            .as_str()
            .unwrap()
            .contains("Profile is horizontal"));
        let rebind = json!({"op":"outlineRepair","feature":1,"stroke":1});
        assert!(run(wrong.clone(), &[rebind.clone()]).unwrap()["doc"].is_object());
        assert!(run(cmd.clone(), &[rebind]).unwrap()["doc"].is_null());
        assert!(run(
            wrong,
            &[json!({"op":"outlineRepair","kind":"vertical","stroke":2,"feature":1})]
        )
        .is_err());
        assert!(run(cmd.clone(), &vec![fix; 4]).is_err());
        cmd["construction"]["views"][1]["edges"][0]["kind"] = json!("vertical");
        let upright = compile(&empty, &cmd, None).unwrap();
        assert_eq!(upright["changed"], 1);
        #[cfg(feature = "native-step")]
        {
            use crate::api::cad::project_build::silhouette::compare;
            let mut target = json!({"photo":2,"part":sloped["doc"]["parts"][0]["id"],"plane":"YZ","side":"min",
                "samples":[[0.1,0.02],[0.5,0.1],[0.9,0.18]]});
            let mut straight = upright["doc"].clone();
            straight["parts"][0]["id"] = target["part"].clone();
            let slope = &sloped["doc"];
            let score = compare(&straight, slope, target.clone(), 2).await.unwrap();
            assert!((score["before"].as_f64().unwrap() - 0.1).abs() < 0.001);
            assert!(score["after"].as_f64().unwrap() < 0.001);
            assert!(compare(slope, &straight, target.clone(), 2).await.is_err());
            assert!(compare(slope, slope, target.clone(), 2).await.is_err());
            assert!(compare(slope, &straight, target.clone(), 1).await.is_err());
            target["samples"] = json!([[0.5, 0.1], [0.1, 0.02], [0.9, 0.18]]);
            assert!(compare(&straight, slope, target, 2).await.is_err());
        }
        #[cfg(feature = "native-step")]
        for (model, expected) in [(sloped, 10800.0), (upright, 12000.0)] {
            let meta = build_body(&model["doc"]).await;
            assert!(
                (meta["volume"].as_f64().unwrap() - expected).abs() < 0.001,
                "{meta}"
            );
        }
        for (key, value) in [
            ("plane", json!("XY")),
            ("stroke", json!(0)),
            ("feature", json!(2)),
            ("stroke", json!(2)),
        ] {
            let mut bad = cmd.clone();
            bad["construction"]["views"][1]["edges"][0][key] = value;
            assert!(compile(&empty, &bad, None).is_err());
        }
    }

    #[tokio::test]
    async fn tray_rebuilds_with_aligned_hole_and_insert() {
        let empty = json!({"name":"QA","parts":[]});
        let mut cmd = json!({"op":"program",
            "construction":{"body":"Tray","integral":["Rib"],"separate":["Insert"],
                "fits":[{"part":"Insert","host":"Tray","kind":"through","feature":4,"depth":6}],
                "uncertain":["Pitch"],"sequence":["Hollow","Fuse rib","Drill","Fit"]},
            "parameters":{"W":320,"D":400,"H":160,"T":5,"B":6,"X":105,"Y":300,"R":11},
            "sketches":[
                {"key":"rib","strokes":[{"kind":"rect","a":[4,30],"b":[12,60]}]},
                {"key":"hole","strokes":[{"kind":"circle","a":["=X","=Y"],"b":["=X+R","=Y"]}]}],
            "parts":[{"name":"Tray","openTray":true,"features":[
                {"kind":"fuse","sketch":"rib","value":80},
                {"kind":"cut","support":"through","sketch":"hole","value":10}]},
                {"name":"Insert","shape":{"kind":"cylinder","radius":"=R","height":40},"xyz":["=X","=Y",0]}]});
        let mut missing = cmd.clone();
        missing["construction"]["fits"] = json!([]);
        assert!(compile(&empty, &missing, None)
            .unwrap_err()
            .to_string()
            .contains("Missing construction.fits"));
        missing["construction"]["fits"] = cmd["construction"]["fits"].clone();
        missing["construction"]["fits"][0]["feature"] = json!(3);
        assert!(compile(&empty, &missing, None)
            .unwrap_err()
            .to_string()
            .contains("receiving cut"));
        let doc = &compile(&empty, &cmd, None).unwrap()["doc"];
        let fs = &doc["parts"][0]["features"];
        assert_eq!(fs[1]["value"], -154);
        assert_eq!(fs[2]["kind"], "fuse");
        assert_eq!(fs[3]["sketch"], doc["sketches"][1]["id"]);
        let edited = &compile(
            doc,
            &json!({"op":"program","parameters":{"X":120,"Y":210,"B":8,"H":170,"T":7}}),
            None,
        )
        .unwrap()["doc"];
        assert_eq!(edited["parts"][0]["features"][1]["value"], -162);
        assert_eq!(edited["sketches"][3]["plane"]["origin"], json!([0, 0, 170]));
        assert_eq!(edited["sketches"][3]["strokes"][0]["b"], json!([313, 393]));
        assert_eq!(edited["sketches"][1]["strokes"][0]["a"], json!([120, 210]));
        assert_eq!(edited["parts"][1]["xyz"], json!([120, 210, 0]));
        assert_eq!(
            edited["parts"][1]["fits"][0]["host"],
            edited["parts"][0]["id"]
        );
        #[cfg(feature = "native-step")]
        {
            let meta = build_body(edited).await;
            for (i, expected) in [0., 0., 0., 320., 400., 170.].into_iter().enumerate() {
                assert!((meta["bounds"][i].as_f64().unwrap() - expected).abs() < 0.001);
            }
            // Outer block minus cavity, plus exposed rib, minus drilled floor.
            let expected = 320. * 400. * 170. - 306. * 386. * 162. + 5. * 30. * 72.
                - std::f64::consts::PI * 121. * 8.;
            assert!(
                meta["volume"]
                    .as_f64()
                    .is_some_and(|v| (v - expected).abs() < 0.1),
                "{meta}"
            );
        }
        cmd["parameters"]["T"] = json!(160);
        assert!(compile(&empty, &cmd, None).is_err());
        cmd["parameters"]["T"] = json!(5);
        cmd["construction"]["integral"] = json!(["Insert"]);
        assert!(compile(&empty, &cmd, None).is_err());
    }
}

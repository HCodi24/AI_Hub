use super::profiles::check_edge;
use super::*;

#[test]
fn robot_construction_names() {
    let empty = json!({"name":"QA","parts":[]});
    let mut cmd = json!({"op":"program","construction":{"body":"ROBOT","integral":["đầu   mây","smile"],
        "separate":[],"fits":[],"uncertain":[],"sequence":["Build"]},
        "parts":[{"name":"Robot","shape":{"kind":"box","length":20,"width":20,"height":38}},
                 {"name":"Đầu mây","shape":{"kind":"box","length":84,"width":48,"height":62}}]});
    let original = cmd.clone();
    let built = compile(&empty, &cmd, None).unwrap();
    assert_eq!(built["doc"]["parts"][1]["fits"][0]["host"], built["doc"]["parts"][0]["id"]);
    assert_eq!(cmd, original);
    cmd["construction"]["body"] = json!("Cloud");
    cmd["construction"]["separate"] = json!(["Hat","Hat"]);
    let run = |patches: &[V]| compile_with_repairs(&empty, cmd.clone(), None, patches);
    let failure = run(&[]).unwrap();
    assert_eq!(failure["outlineRepair"]["diagnostic"]["code"], "CONSTRUCTION_NAMES");
    for text in ["Robot","Cloud","Hat","duplicate"] {
        assert!(failure["error"].as_str().unwrap().contains(text));
    }
    let mut patch = json!({"op":"constructionRepair","body":"Robot","separate":[],"integral":["Đầu mây","smile"]});
    assert!(run(&[patch.clone()]).unwrap()["doc"].is_object());
    assert!(run(&[patch.clone(),patch.clone()]).is_err());
    let mut rename = patch.clone();
    rename["names"] = json!(["Robot","Other"]);
    rename["integral"] = json!(["Other"]);
    assert!(run(&[rename.clone()]).is_err());
    patch["parts"] = json!([]);
    assert!(run(&[patch]).is_err());
    cmd["parts"][1]["name"] = json!("Robot");
    assert!(compile(&empty,&cmd,None).unwrap_err().to_string().contains("duplicate"));
    let repaired = compile_with_repairs(&empty,cmd,None,&[rename]).unwrap();
    assert_eq!(repaired["doc"]["parts"][1]["name"], "Other");
    let mut ambiguous = json!({"parts":[{"name":"Arm"},{"name":"ARM"}],
        "construction":{"body":"arm","separate":["ARM"],"integral":[]}});
    normalize_names(&mut ambiguous).unwrap();
    assert_eq!(ambiguous["construction"]["body"],"arm");
}

#[cfg(feature = "native-step")]
#[tokio::test]
#[ignore = "requires the local four-part CAD reply"]
async fn replay_stage5b_assembly() {
    let raw = std::fs::read_to_string("target/test-reports/cad-3way/reply-mscad2.txt").unwrap();
    let cmd: V = serde_json::from_str(&raw[raw.find('{').unwrap()..=raw.rfind('}').unwrap()]).unwrap();
    let doc = compile(&json!({"name":"QA","parts":[]}), &cmd, None).unwrap()["doc"].clone();
    let input = serde_json::from_value(doc.clone()).unwrap();
    let axum::Json(report) = crate::api::cad::project_build::inspect(axum::Json(input)).await.unwrap();
    let issues = list(&report["issues"]).unwrap();
    for issue in issues {
        let part = list(&doc["parts"]).unwrap().iter().find(|p| p["id"] == issue["partId"]).unwrap();
        println!("{} {} fits={} targets={}", part["name"], issue["code"], issue["fitErrors"], issue["targets"]);
    }
    for i in [2, 3] {
        let hit = issues.iter().find(|v| v["partId"] == doc["parts"][i]["id"]).unwrap();
        assert_eq!(hit["code"], "SOLID_OVERLAP");
        assert!(list(&hit["targets"]).unwrap().iter().any(|t| t["id"] == doc["parts"][0]["id"]
            && t["volumeMm3"].as_f64().unwrap_or_default() > 0.));
    }
    // The lid has a closed dome above a hollow underside, not a through hole.
    assert!(!issues.iter().any(|v| v["partId"] == doc["parts"][1]["id"]), "{report}");
    let spout = issues.iter().find(|v| v["partId"] == doc["parts"][3]["id"]).unwrap();
    assert!(list(&spout["fitErrors"]).unwrap().iter().any(|f| f["reason"] == "COVERAGE"
        && f["feature"] == 3 && f["missingAreaMm2"].as_f64().unwrap_or_default() > 0.));
}

#[test]
#[ignore = "requires the local raw CAD replies for stage 5A"]
fn replay_stage5a_commands() {
    for (file, key, index) in [
        ("cad-3way/reply-mscad2.txt", "nap", 7),
        ("teapot160-command.json", "body", 2),
    ] {
        let raw = std::fs::read_to_string(format!("target/test-reports/{file}")).unwrap();
        let cmd: V = serde_json::from_str(&raw[raw.find('{').unwrap()..=raw.rfind('}').unwrap()]).unwrap();
        let original = cmd.clone();
        let sketch = list(&cmd["sketches"]).unwrap().iter().find(|s| s["key"] == key).unwrap();
        let mut strokes = list(&sketch["strokes"]).unwrap().to_vec();
        let mut standard = strokes.clone();
        let point = standard[index]["controls"].as_array_mut().unwrap().pop().unwrap();
        assert_eq!(standard[index]["controls"].as_array().unwrap().len(), 2);
        standard[index]["to"] = point;
        for input in [&mut strokes, &mut standard] {
            compact::expand(input, &Default::default(), false).unwrap();
        }
        assert_eq!(strokes, standard);
        let result = compile(&json!({"name":"QA","parts":[]}), &cmd, None);
        println!("{file}: {:?}", result.map(|p| p["doc"]["parts"].as_array().unwrap().len()));
        assert_eq!(cmd, original);
    }
}

#[test]
fn construction_list_paths() {
    let mut cmd = json!({"op":"program","construction":{"body":"Pot","separate":[],"fits":[]},
        "parts":[{"name":"Pot","shape":{"kind":"box","length":20,"width":20,"height":40}}]});
    let empty = json!({"name":"QA","parts":[]});
    let mut missing = cmd.clone();
    missing["construction"] = json!({"fits":[]});
    let patch = json!({"op":"constructionRepair","lists":{"body":"Pot","separate":[],
        "integral":[],"uncertain":[],"sequence":["Build"]}});
    assert!(compile_with_repairs(&empty, missing, None, &[patch]).unwrap()["doc"].is_object());
    for invalid in [false, true] {
        if invalid {
            cmd["construction"]["integral"] = json!(null);
            cmd["construction"]["uncertain"] = json!("unknown");
            cmd["construction"]["sequence"] = json!([42]);
        }
        let original = cmd.clone();
        let run = |p: &[V]| compile_with_repairs(&empty, cmd.clone(), None, p);
        let failure = run(&[]).unwrap();
        assert_eq!(failure["outlineRepair"]["diagnostic"]["code"], "CONSTRUCTION_LISTS");
        let mut patch = json!({"op":"constructionRepair","lists":{"integral":[],"uncertain":[],"sequence":["Build"]}});
        assert!(run(&[patch.clone()]).unwrap()["doc"].is_object());
        patch["lists"]["body"] = json!("Other");
        assert!(run(&[patch]).is_err());
        assert!(run(&[V::Null]).is_err());
        let err = compile(&empty, &cmd, None).unwrap_err().to_string();
        for key in ["integral","uncertain","sequence"] {
            assert!(err.contains(&format!("$.construction.{key}")), "{err}");
        }
        assert_eq!(cmd, original);
    }
    cmd["construction"]["integral"] = json!([]);
    cmd["construction"]["uncertain"] = json!([]);
    cmd["construction"]["sequence"] = json!([]);
    assert!(compile(&empty, &cmd, None).unwrap_err().to_string().contains("$.construction.sequence"));
    cmd["construction"]["sequence"] = json!(["Build"]);
    let original = cmd.clone();
    compile(&empty, &cmd, None).unwrap();
    assert_eq!(cmd, original);
}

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

#[test]
#[ignore = "local paired four-photo benchmark commands"]
fn replay_photo_outline_pair() {
    let root = std::path::Path::new("target/test-reports/cad-3way/stage5");
    for arm in ["only", "spacesift"] {
        let raw = std::fs::read(root.join(format!("{arm}.commands.json"))).unwrap();
        let commands: Vec<V> = serde_json::from_slice(&raw).unwrap();
        let mut attempts = 0;
        let result = loop {
            let plan = compile_with_repairs(&json!({"name":"QA","parts":[]}),
                commands[0].clone(), None, &commands[1..1+attempts]).unwrap();
            if plan.get("outlineRepair").is_none() { break plan; }
            attempts += 1;
            assert!(attempts < commands.len(), "{arm}: {}",plan["error"]);
        };
        println!("{arm}: {attempts} outline repairs");
        assert_eq!(result["doc"]["parts"].as_array().unwrap().len(),4);
        std::fs::write(root.join(format!("replay-{arm}.json")),result.to_string()).unwrap();
    }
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
    let mut tagged=cmd.clone();
    let v=&mut tagged["construction"]["views"][1];
    v["edges"][0]["end"]=json!("front");
    v["profiles"]=json!([{"kind":"inclined","plane":"YZ","side":"min","shapeStep":1,
        "end":"front","samples":[[0.1,0.02],[0.5,0.1],[0.9,0.18]]}]);
    let expected=compile(&empty,&tagged,None).unwrap()["doc"]["parts"][0]["profileLocks"].clone();
    tagged["construction"]["views"][1]["profiles"][0].as_object_mut().unwrap().remove("end");
    assert_eq!(compile(&empty,&tagged,None).unwrap()["doc"]["parts"][0]["profileLocks"],expected);
    let mut ambiguous=tagged.clone();
    let profiles=ambiguous["construction"]["views"][1]["profiles"].as_array_mut().unwrap();
    profiles.push(profiles[0].clone());
    assert!(compile(&empty,&ambiguous,None).is_err());
    let mut wrong_step=tagged.clone();
    wrong_step["construction"]["views"][1]["profiles"][0]["shapeStep"]=json!(2);
    assert!(end_profile(&wrong_step["construction"]["views"][1],&wrong_step["construction"]["views"][1]["edges"][0]).is_none());
    tagged["construction"]["views"][1]["edges"][0]["end"]=json!("rear");
    assert!(compile(&empty,&tagged,None).is_err());
    tagged["construction"]["views"][1]["edges"][0]["end"]=json!("left");
    assert!(compile(&empty,&tagged,None).is_err());
    #[cfg(feature="native-step")]
    {
        let mut locked=cmd.clone();
        locked["construction"]["views"][1]["profiles"]=json!([{
            "kind":"inclined","plane":"YZ","side":"min","samples":[[0.1,0.02],[0.5,0.1],[0.9,0.18]]
        }]);
        let mut doc=compile(&empty,&locked,None).unwrap()["doc"].clone();
        assert_eq!(doc["parts"][0]["profileLocks"][0]["photo"],2);
        assert!(build_body(&doc).await.get("profileError").is_none());
        let proposal=|d:&V| json!({"doc":d});
        let verify=crate::api::cad::project_build::verify;
        let good=verify(&proposal(&doc)).await.unwrap();
        let mut covered=doc.clone();
        let mut fill=covered["sketches"][0].clone();
        fill["id"]=json!(Uuid::new_v4());
        fill["strokes"]=json!([{"kind":"rect","a":[0,0],"b":[14,40],"sides":6,"sweep":90,"width":1}]);
        covered["parts"][0]["features"].as_array_mut().unwrap().push(
            json!({"kind":"fuse","sketch":fill["id"],"value":5}));
        covered["sketches"].as_array_mut().unwrap().push(fill);
        assert!(build_body(&covered).await["profileWarnings"][0].as_str().unwrap().contains("YZ"));
        let worse=verify(&proposal(&covered)).await.unwrap();
        assert!(!worse.preserves(&good));
        assert!(good.preserves(&worse));
        // New photo plans make the signed silhouette mandatory. The
        // same final fuse must now fail, even with an intact sketch.
        let profile=&mut locked["construction"]["views"][1]["profiles"][0];
        profile["shapeStep"]=json!(2);
        assert!(compile(&empty,&locked,None).is_err());
        locked["construction"]["views"][1]["profiles"][0]["shapeStep"]=json!(1);
        let planned=compile(&empty,&locked,None).unwrap()["doc"].clone();
        let locks=&planned["parts"][0]["profileLocks"];
        assert_eq!(locks[0]["essential"],true);
        assert_eq!(locks[0]["shapeStep"],1);
        assert!(verify(&proposal(&planned)).await.is_ok());
        covered["parts"][0]["profileLocks"]=locks.clone();
        let err_meta=build_body(&covered).await;
        assert!(err_meta["profileError"].as_str().unwrap().contains("YZ"));
        assert_eq!(err_meta["profileErrorStep"],1);
        assert_eq!(err_meta["profileErrorLock"],0);
        assert!(err_meta["profileErrorMm"].as_f64().unwrap()>0.);
        assert!(verify(&proposal(&covered)).await.is_err());
        doc["sketches"][0]["strokes"][0]["b"][0]=json!(0);
        doc["sketches"][0]["strokes"][1]["a"][0]=json!(0);
        assert!(!verify(&proposal(&doc)).await.unwrap().preserves(&good));
    }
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
    let mut repeated = wrong.clone();
    let side = repeated["construction"]["views"][1].clone();
    repeated["construction"]["views"] = json!([side,side,side,side]);
    let repaired = run(repeated.clone(), std::slice::from_ref(&rebind)).unwrap();
    assert_eq!(repaired["doc"]["sketches"][0]["strokes"],sloped["doc"]["sketches"][0]["strokes"]);
    repeated["construction"]["views"][3]["edges"][0]["name"] = json!("Different edge");
    assert!(run(repeated, std::slice::from_ref(&rebind)).unwrap()["outlineRepair"].is_object());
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

#[cfg(feature = "native-step")]
fn colour_program() -> V {
    json!({"op":"program",
        "construction":{"body":"Base","integral":[],"separate":["Insert"],
            "fits":[{"part":"Insert","host":"Base","kind":"contact"}],
            "uncertain":[],"sequence":["Cut recess","Place insert"]},
        "sketches":[{"key":"mark","plane":"XY","offset":3.5,
            "strokes":[{"kind":"rect","a":[5,5],"b":[15,15]}]}],
        "parts":[{"name":"Base","shape":{"kind":"box","length":20,"width":20,"height":5},
            "features":[{"kind":"cut","sketch":"mark","grow":0.15,"value":1.5}]},
            {"name":"Insert","features":[{"kind":"extrude","sketch":"mark","value":2.1}]}]})
}

#[cfg(feature = "native-step")]
#[test]
fn new_insert_on_existing_body() {
    let mut cmd = colour_program();
    let base = json!({"op":"program","parts":[{"name":"Base","shape":cmd["parts"][0]["shape"]}]});
    let old = &compile(&json!({"name":"QA","parts":[]}), &base, None).unwrap()["doc"];
    cmd["parts"][0]["id"] = old["parts"][0]["id"].clone();
    cmd["parts"].as_array_mut().unwrap().reverse();
    let doc = &compile(old, &cmd, None).unwrap()["doc"];
    assert_eq!(doc["parts"][1]["fits"][0]["host"], old["parts"][0]["id"]);
}

#[cfg(feature = "native-step")]
#[tokio::test]
async fn convert_opening_to_colour_insert() {
    let mut cmd = colour_program();
    let mut original = cmd.clone();
    original["construction"]["fits"][0] = json!({"part":"Insert","host":"Base",
        "kind":"opening","feature":1,"depth":1.5});
    original["parts"][0]["features"][0].as_object_mut().unwrap().remove("grow");
    let mut old = compile(&json!({"name":"QA","parts":[]}), &original, None).unwrap()["doc"].clone();
    cmd["construction"] = json!({"fits":cmd["construction"]["fits"]});
    for i in 0..2 {
        cmd["parts"][i]["id"] = old["parts"][i]["id"].clone();
    }
    cmd["parts"].as_array_mut().unwrap().reverse();
    let doc = &compile(&old, &cmd, None).unwrap()["doc"];
    assert_eq!(doc["parts"][1]["fits"], json!([{"kind":"contact","host":old["parts"][0]["id"]}]));
    build_body(doc).await;
    old["parts"][1]["fits"][0]["kind"] = json!("slot");
    assert!(compile(&old, &cmd, None).unwrap_err().to_string().contains("Declare fits only on new parts"));
}

#[cfg(feature = "native-step")]
#[tokio::test]
async fn colour_insert_shares_recess_profile() {
    use crate::api::cad::{native_step, project_build};
    let cmd = colour_program();
    let doc = &compile(&json!({"name":"QA","parts":[]}), &cmd, None).unwrap()["doc"];
    assert_eq!(doc["parts"][0]["features"][0]["grow"], 0.15);
    assert_eq!(doc["sketches"][0]["plane"]["origin"], json!([0,0,3.5]));
    let volume = build_body(doc).await["volume"].as_f64().unwrap();
    let area = 100. + 40. * 0.15 + std::f64::consts::PI * 0.15 * 0.15;
    assert!((volume - (2000. - 1.5 * area)).abs() < 1e-5);
    let input: project_build::Input = serde_json::from_value(doc.clone()).unwrap();
    let pair = [0,1].map(|i| serde_json::from_value(input.request(i).unwrap()).unwrap());
    assert!(native_step::overlap(axum::Json(pair)).await.unwrap().0 < 1e-6);
}

#[tokio::test]
async fn tray_rebuilds_with_aligned_hole_and_insert() {
    let empty = json!({"name":"QA","parts":[]});
    let mut cmd = json!({"op":"program",
        "construction":{"body":"Tray","integral":["Rib"],"separate":["Insert"],
            "fits":[{"part":"Insert","host":"Tray","kind":"through","feature":4,"depth":"=B"}],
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
    let mut latch=cmd.clone();
    latch["construction"]["fits"][0]=json!({"part":"Insert","host":"Tray","kind":"latch","feature":4,
        "depth":"=B","clearance":"=T/10","slideAxis":"Z","travel":"=-B"});
    let built=compile(&empty,&latch,None).unwrap();
    let changed=compile(&built["doc"],&json!({"op":"program","parameters":{"B":7,"T":6}}),None).unwrap();
    assert_eq!(changed["doc"]["parts"][1]["fits"][0]["travel"],-7);
    assert_eq!(changed["doc"]["parts"][1]["fits"][0]["clearance"],0.6);
    latch["construction"]["fits"][0]["slideAxis"]=json!("Q");
    assert!(compile(&empty,&latch,None).is_err());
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
    assert_eq!(edited["parts"][1]["fits"][0]["depth"],8);
    let mut shifted=fs.as_array().unwrap().clone();
    shifted.insert(3,json!({"kind":"fillet","value":1}));
    let edit=|steps:Vec<V>|compile(doc,&json!({"op":"program","parts":[{
        "id":doc["parts"][0]["id"],"features":steps}]}),None);
    assert_eq!(edit(shifted.clone()).unwrap()["doc"]["parts"][1]["fits"][0]["feature"],5);
    shifted.push(fs[3].clone());
    assert!(edit(shifted).is_err());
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

#[cfg(feature = "native-step")]
#[tokio::test]
async fn profile_mismatch_reports_shape_step_and_recovers_after_cut_depth_fix() {
    let empty = json!({"name":"QA","parts":[]});
    // Hollow box with a side-wall U-slot cut only through the right wall (X=96..100).
    // The unbroken left wall (X=0..4) hides the step on ZY max projection until the
    // cut depth reaches through both walls (value=-100).
    let cmd = json!({"op":"program",
        "construction":{"body":"Housing","integral":[],"separate":[],"uncertain":[],"sequence":["Outer","Cavity","SideSlot"],
            "views":[
                {"outline":"Front","hidden":[],"edges":[]},
                {"outline":"Side step","hidden":[],"edges":[],"profiles":[{
                    "kind":"step","plane":"ZY","side":"max","shapeStep":3,
                    "samples":[[0.15,1.0],[0.5,0.7],[0.85,1.0]]
                }]}
            ]},
        "sketches":[
            {"key":"outer","plane":{"label":"XY","normal":[0,0,1],"origin":[0,0,0]},"strokes":[
                {"kind":"rect","a":[0,0],"b":[100,120]}]},
            {"key":"cavity","plane":{"label":"XY","normal":[0,0,1],"origin":[0,0,62]},"strokes":[
                {"kind":"rect","a":[4,4],"b":[96,116]}]},
            {"key":"slot","plane":{"label":"YZ","normal":[1,0,0],"origin":[100,0,0]},"strokes":[
                {"kind":"rect","a":[40,42],"b":[80,62]}]}
        ],
        "parts":[{"name":"Housing","features":[
            {"kind":"extrude","sketch":"outer","value":60},
            {"kind":"cut","sketch":"cavity","value":-58},
            {"kind":"cut","sketch":"slot","support":"fixed","value":-10}
        ]}]});
    let mut doc = compile(&empty, &cmd, None).unwrap()["doc"].clone();
    assert_eq!(doc["parts"][0]["profileLocks"][0]["shapeStep"], 3);
    assert_eq!(doc["parts"][0]["profileLocks"][0]["essential"], true);
    let failed = build_body(&doc).await;
    let msg = failed["profileError"].as_str().unwrap();
    assert!(msg.contains("ZY max") && msg.contains("Mất hoặc đảo chiều đặc trưng"), "{failed}");
    assert_eq!(failed["profileErrorStep"], 3);
    assert_eq!(failed["profileErrorLock"], 0);
    let mm = failed["profileErrorMm"].as_f64().unwrap();
    assert!((mm - 18.0).abs() < 1.0, "expected ~18 mm deviation, got {mm}");
    // Scoped repair patches only step 3 depth so both opposite walls are cut.
    doc["parts"][0]["features"][2]["value"] = json!(-100);
    let fixed = build_body(&doc).await;
    assert!(fixed.get("profileError").is_none(), "{fixed}");
    assert!(fixed.get("profileErrorStep").is_none(), "{fixed}");
    assert_eq!(fixed["profileWarnings"], json!([]));
    assert!(crate::api::cad::project_build::verify(&json!({"doc": doc})).await.is_ok());
}

#[tokio::test]
async fn integral_rod_stays_its_own_part() {
    let empty = json!({"name":"QA","parts":[]});
    let mut cmd = json!({"op":"program",
        "construction":{"body":"Pot","integral":["Handle"],"separate":[],"fits":[],
            "uncertain":[],"sequence":["Build"]},
        "parts":[{"name":"Pot","shape":{"kind":"box","length":20,"width":20,"height":40}},
            {"name":"Handle","features":[{"kind":"curvedrod",
                "points":[[18,10,10,3],[35,10,20,3],[18,10,30,3]]}]}]});
    let doc = compile(&empty, &cmd, None).unwrap()["doc"].clone();
    assert_eq!(doc["parts"].as_array().unwrap().len(), 2);
    assert_eq!(doc["parts"][1]["fits"], json!([{"kind":"embed","host":doc["parts"][0]["id"]}]));
    #[cfg(feature = "native-step")]
    {
        use crate::api::cad::project_build::verify;
        // The handle sinks into the pot and that is fine, but only because it is integral.
        assert!(verify(&json!({"doc": doc})).await.is_ok());
        let mut bare = doc.clone();
        bare["parts"][1].as_object_mut().unwrap().remove("fits");
        assert!(verify(&json!({"doc": bare})).await.is_err());
        let mut floating = doc.clone();
        floating["parts"][1]["xyz"] = json!([50, 0, 0]);
        assert!(verify(&json!({"doc": floating})).await.is_err());
    }
    cmd["construction"]["integral"] = json!(["Pot"]);
    assert!(compile(&empty, &cmd, None).is_err());
    cmd["construction"]["integral"] = json!([]);
    assert!(compile(&empty, &cmd, None).is_err());
}

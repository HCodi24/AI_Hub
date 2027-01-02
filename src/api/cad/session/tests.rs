use super::*;
mod groups;
mod continuous;

#[test]
fn repair_locks_dimensions_after_first_stage() {
    let token = Uuid::new_v4();
    let part = Uuid::new_v4();
    let doc = |width: f64| json!({"name":"CAD","parts":[{"id":part,"name":"CAD","xyz":[0,0,0]}],
        "dimensionTarget":{"size":[39,width,55],"part":part,"source":"user"}});
    let mut session: Session = serde_json::from_value(json!({"revision":Uuid::new_v4(),"applied":false,
        "history":{"past":[],"current":doc(20.8),"future":[]}})).unwrap();
    session.coordinate(token, serde_json::from_value(json!({"kind":"repair","attempt":1,"failures":1,
        "diagnostic":{"partId":part,"step":1,"code":"OPEN_PROFILE","errorMm":1}})).unwrap()).unwrap();
    let stage = |width| serde_json::from_value(json!({"op":"stage","run":token,"proposal":{
        "token":token,"focus":part,"request":"resize","doc":doc(width)}})).unwrap();
    session.mutate(stage(19.2)).unwrap();
    assert_eq!(session.mutate(stage(20.8)), Err(BAD));
}

#[cfg(feature = "native-step")]
#[tokio::test]
#[ignore = "requires a recorded projector program in target/projector/p2"]
async fn projector_recovery_build() {
    use std::fs;
    let arm = std::env::var("MSCAD_ARM").unwrap();
    assert!(matches!(arm.as_str(), "mscad" | "space"));
    let root = if std::env::var_os("MSCAD_P3").is_some() {
        assert_eq!(arm, "space");
        "target/projector/p3"
    } else { "target/projector/p2" };
    let dir = std::path::Path::new(root).join(arm);
    let raw = fs::read_to_string(dir.join("answer.txt")).unwrap();
    let dir = dir.join("replay");
    fs::create_dir_all(&dir).unwrap();
    let cmd: Value = serde_json::from_str(raw.trim().trim_start_matches("```json").trim_end_matches("```")).unwrap();
    let start = std::time::Instant::now();
    let mut doc = compiler::compile(&json!({"name":"Projector","parts":[]}), &cmd, None).unwrap()["doc"].clone();
    fs::write(dir.join("project.json"), doc.to_string()).unwrap();
    doc["cached"] = json!(vec![false; doc["parts"].as_array().unwrap().len()]);
    doc["repair"] = json!(true);
    doc["preview"] = json!(true);
    let body = crate::api::cad::project_build::build(axum::Json(serde_json::from_value(doc).unwrap())).await.unwrap();
    let bytes = axum::body::to_bytes(body, 256 * 1024 * 1024).await.unwrap();
    fs::write(dir.join("build-time.json"), start.elapsed().as_secs_f64().to_string()).unwrap();
    fs::write(dir.join("stream.bin"), bytes).unwrap();
}

fn primitive_program() -> Value {
    json!({"op":"program","parameters":{"R":10},"defaultPlane":"XZ",
        "sketches":[{"key":"s","offset":2,"strokes":[{"kind":"rect","a":[0,0],"b":[4,6]}]},
            {"key":"t","plane":"YZ","offset":3,"strokes":[{"kind":"circle","a":[0,0],"b":[2,0]}]}],
        "templates":{"rim":{"op":"ring","axis":"Y","outer":"=R-i","inner":"=R-i-1","depth":2}},
        "parts":[{"use":"rim","repeat":2,"center":[0,"=3*i",4]},
            {"use":"rim","depth":3,"outer":5,"inner":4},
            {"op":"box","size":[4,6],"depth":5},
            {"op":"cylinder","axis":"X","radius":3,"depth":7}]})
}

#[test]
fn primitive_bindings_and_limits() {
    let empty=json!({"name":"QA","parts":[]});
    let doc=&compiler::compile(&empty,&primitive_program(),None).unwrap()["doc"];
    let s=&doc["sketches"];
    assert_eq!(s[0]["plane"]["origin"],json!([0,2,0]));
    assert_eq!(s[1]["plane"]["origin"],json!([3,0,0]));
    assert_eq!(s[3]["plane"]["origin"],json!([0,3,4]));
    assert_ne!(s[2]["id"],s[3]["id"]);
    assert_eq!(doc["parts"][2]["features"][0]["value"].as_f64(),Some(-3.));
    let edit=compiler::compile(doc,&json!({"op":"program","parameters":{"R":12}}),None).unwrap();
    assert_eq!(edit["doc"]["sketches"][3]["strokes"][0]["b"][0],11);
    for bad in [json!({"use":"missing"}),json!({"use":"rim","repeat":101}),
        json!({"use":"rim","inner":11}),json!({"use":"rim","axis":"Q"}),
        json!({"use":"rim","repeat":11}),json!({"use":"rim","extra":0})] {
        let mut cmd=primitive_program();
        cmd["parts"][0]=bad;
        assert!(compiler::compile(&empty,&cmd,None).is_err());
    }
}

#[cfg(feature="native-step")]
#[tokio::test]
async fn primitive_native_volumes() {
    let doc=&compiler::compile(&json!({"name":"QA","parts":[]}),&primitive_program(),None).unwrap()["doc"];
    let pi=std::f64::consts::PI;
    for (i,volume) in [38.*pi,34.*pi,27.*pi,120.,63.*pi].into_iter().enumerate() {
        let mut fs=doc["parts"][i]["features"].clone();
        let s=&doc["sketches"][i+2];
        assert_eq!(fs[0]["sketch"],s["id"]);
        fs[0]["sketch"]=json!({"plane":s["plane"],"strokes":s["strokes"]});
        let req=serde_json::from_value(json!({"features":fs})).unwrap();
        let (_,_,metrics)=crate::api::cad::native_step::generate(req).await.unwrap();
        assert!((metrics[6]-volume).abs()<1e-5);
    }
}

fn compact_panel() -> Value {
    json!({"op":"program","parameters":{"W":100,"R":8,"D":4},
        "sketches":[{"key":"body","strokes":[{"kind":"roundedRect","a":[0,0],"b":["=W",60],"radius":"=R"}]},
        {"key":"holes","strokes":[{"kind":"hole","a":[12,12],"diameter":"=D","grid":[3,3,10,10],"stagger":5,"mirrorU":"=W/2"},
            {"kind":"slot","a":[15,46],"b":[25,46],"width":4,"mirrorU":"=W/2"}]}],
        "parts":[{"name":"Panel","features":[{"kind":"extrude","sketch":"body","value":5},
            {"kind":"cut","sketch":"holes","value":5}]}]})
}

#[test]
fn compact_panel_parameters_and_limits() {
    let empty=json!({"name":"QA","parts":[]});
    let mut cmd=compact_panel();
    let doc=compiler::compile(&empty,&cmd,None).unwrap()["doc"].clone();
    let changed=compiler::compile(&doc,&json!({"op":"program","parameters":{"W":120,"R":10,"D":6}}),None).unwrap();
    let sketches=&changed["doc"]["sketches"];
    assert_eq!(sketches[0]["strokes"].as_array().unwrap().len(),8);
    assert_eq!(sketches[0]["strokes"][1]["a"],json!([110,10]));
    let cuts=&sketches[1]["strokes"];
    assert_eq!(cuts.as_array().unwrap().len(),6);
    assert_eq!(cuts[0]["b"],json!([15,12]));
    assert_eq!(cuts[1]["a"][0].as_f64(),Some(17.));
    assert_eq!(cuts[2]["a"],json!([108,12]));
    assert_eq!(cuts[2]["grid"][2].as_f64(),Some(-10.));
    assert_eq!(cuts[5]["a"],json!([105,46]));
    cmd["parameters"]["R"]=json!(30);
    assert!(compiler::compile(&empty,&cmd,None).is_err());
    cmd=compact_panel();
    cmd["sketches"][1]["strokes"][0]["grid"]=json!([20,30,5,5]);
    assert!(compiler::compile(&empty,&cmd,None).is_err());
    cmd=compact_panel();
    cmd["parts"][0]["features"][1]["optional"]=json!(true);
    assert!(compiler::compile(&empty,&cmd,None).is_err());
}

#[cfg(feature="native-step")]
#[tokio::test]
async fn compact_panel_native_volume() {
    let plan=compiler::compile(&json!({"name":"QA","parts":[]}),&compact_panel(),None).unwrap();
    let doc=&plan["doc"];
    let mut features=doc["parts"][0]["features"].clone();
    for (i,f) in features.as_array_mut().unwrap().iter_mut().enumerate(){
        let s=&doc["sketches"][i];
        f["sketch"]=json!({"plane":s["plane"],"strokes":s["strokes"]});
    }
    let req=serde_json::from_value(json!({"features":features})).unwrap();
    let (_,_,metrics)=crate::api::cad::native_step::generate(req).await.unwrap();
    let pi=std::f64::consts::PI;
    let area=100.*60.-(4.-pi)*64.-18.*pi*4.-2.*(40.+pi*4.);
    assert!((metrics[6]-area*5.).abs()<1e-5,"{metrics:?}");
}
#[test]
fn follow_up() {
    for (text, expected) in [
        ("Thực hiện đi!", "confirm"),
        ("OK", "confirm"),
        ("Đồng ý", "confirm"),
        ("oke thực hiện đi", "confirm"),
        ("Ok, áp dụng", "confirm"),
        ("ok hoàn tác", "undo"),
        ("bỏ đề xuất", "cancel"),
        ("Hủy đề xuất đi!", "cancel"),
        ("bỏ đề xuất các lỗ 5mm", "edit"),
        ("oke nhưng không thực hiện", "context"),
        ("ok tăng thêm 5mm", "edit"),
        ("Tăng lên 20 lỗ", "edit"),
        ("ở thành này đục các lỗ tam giác thành mảng", "edit"),
        ("tăng thêm 5mm", "edit"),
        ("làm tiếp", "edit"),
        ("hoàn tác", "undo"),
        ("redo", "redo"),
        ("không thực hiện đi", "context"),
        ("đổi màu giao diện", "chat"),
        ("cái ly này bị lỗi rồi, sửa đi", "context"),
        ("tăng đáy 5mm để tránh bị đổ", "edit"),
        ("khắc logo lên thân ly", "context"),
        ("đục lỗ như hình ảnh", "edit"),
        ("xuất file cho tôi", "context"),
        ("tăng thêm 5 mm bằng Soma", "chat"),
        ("vì sao?", "context"),
    ] {
        assert_eq!(intent(text, false), expected, "{text}");
    }
}

#[tokio::test]
async fn cad_session_api() {
    let root = std::env::temp_dir().join(format!("qa-cad-{}", Uuid::new_v4()));
    let state = AppState::new(
        crate::config::Config::seeded(),
        root.join("config.json"),
        root.join("chats"),
        None,
        0,
    );
    let chat = Uuid::new_v4();
    let project = Uuid::new_v4();
    let part = Uuid::new_v4();
    let token = Uuid::new_v4();
    let call = |mut body: Value| {
        let state = state.clone();
        if body.get("project").is_none() {
            body["project"] = json!(project);
        }
        if body.get("chat").is_none() {
            body["chat"] = json!(chat);
        }
        async move {
            use axum::{
                body::{to_bytes, Body},
                handler::Handler,
                http::Request,
            };
            let request = Request::post("/api/cad/session")
                .header("Content-Type", "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let response = handle.call(request, state).await;
            if response.status() != StatusCode::OK {
                return Err(response.status());
            }
            let bytes = to_bytes(response.into_body(), 16 * 1024 * 1024)
                .await
                .unwrap();
            Ok(serde_json::from_slice::<Value>(&bytes).unwrap())
        }
    };
    let empty = json!({"name":"QA","parts":[]});
    let open = json!({"op":"open","history":{"current":empty,"past":[],"future":[]}});
    let initial = call(open.clone()).await.unwrap();
    {
        let turn = Uuid::new_v4();
        let path = root.join("cad-sessions").join(chat.to_string()).join(format!("{turn}.photos"));
        std::fs::write(path, [2u8]).unwrap();
        let view = json!({"outline":"side","hidden":[],"edges":[],"perspective":"Obscured by ruler"});
        let mut cmd = json!({"op":"program","parts":[{"name":"Box","shape":{"kind":"box","length":10,"width":10,"height":10}}]});
        let compile = |command: Value, token: Uuid| call(json!({"op":"compile","revision":initial["revision"],"command":command,"token":token}));
        assert!(compile(cmd.clone(), project).await.unwrap()["doc"].is_object());
        assert!(compile(cmd.clone(), turn).await.unwrap()["error"].as_str().is_some_and(|e|e.contains("construction.views")));
        cmd["construction"] = json!({"body":"Box","integral":[],"separate":[],"uncertain":[],"sequence":["Build"]});
        cmd["construction"]["views"]=json!([{"outline":"side","edges":[],"hidden":[]},view]);
        assert!(compile(cmd.clone(),turn).await.unwrap()["error"].as_str().unwrap().contains("profiles"));
        for n in [0, 1, 3, 2] {
            cmd["construction"]["views"] = json!(vec![view.clone(); n]);
            let result = compile(cmd.clone(), turn).await.unwrap();
            assert_eq!(result["doc"].is_object(), n == 2, "{result}");
        }
        cmd["construction"]["views"][0]["profiles"]=json!([{"plane":"YZ","side":"min",
            "kind":"inclined","samples":[[0.1,0.2],[0.5,0.1],[0.9,0.0]]}]);
        assert!(compile(cmd.clone(),turn).await.unwrap()["error"].as_str().unwrap().contains("shapeStep"));
        cmd["construction"]["views"][0]["profiles"][0]["shapeStep"]=json!(0);
        assert!(compile(cmd.clone(),turn).await.unwrap()["error"].as_str().unwrap().contains("end"));
        for (end,side,ok) in [("front","max",false),("rear","min",false),("rear","max",true),("front","min",true)] {
            cmd["construction"]["views"][0]["profiles"][0]["end"]=json!(end);
            cmd["construction"]["views"][0]["profiles"][0]["side"]=json!(side);
            let result=compile(cmd.clone(),turn).await.unwrap();
            assert_eq!(result["doc"].is_object(),ok,"{result}");
        }
        let planned=compile(cmd,turn).await.unwrap();
        assert_eq!(planned["doc"]["parts"][0]["profileLocks"][0]["side"],"min");
        assert_eq!(planned["doc"]["parts"][0]["profileLocks"][0]["essential"],true);
        assert_eq!(planned["doc"]["parts"][0]["profileLocks"][0]["shapeStep"],0);
        let mut body=planned["doc"].clone();
        let qa=Uuid::new_v4();
        let mut start=open.clone();
        start["project"]=json!(qa);
        let revision=call(start).await.unwrap()["revision"].clone();
        let stage=|doc:&Value,revision:&Value|call(json!({"op":"stage","project":qa,"revision":revision,"proposal":{
            "doc":doc,"token":turn,"focus":doc["parts"][0]["id"],"request":"photo","incomplete":true}}));
        let draft=stage(&body,&revision).await.unwrap();
        body["parts"][0]["profileLocks"][0]["shapeStep"]=json!(1);
        assert_eq!(stage(&body,&draft["revision"]).await,Err(BAD));
        body["parts"][0]["profileLocks"][0]["shapeStep"]=json!(0);
        body["parts"][0]["profileLocks"][0]["essential"]=json!(false);
        assert_eq!(stage(&body,&draft["revision"]).await,Err(BAD));
        body["parts"][0].as_object_mut().unwrap().remove("profileLocks");
        assert_eq!(stage(&body,&draft["revision"]).await,Err(BAD));
    }
    #[cfg(feature = "native-step")]
    {
        let qa = Uuid::new_v4();
        let mut start = open.clone();
        start["project"] = json!(qa);
        let rev = call(start.clone()).await.unwrap()["revision"].clone();
        let cube = |id: Uuid, x: i32| json!({"id":id,"name":"Cube","folder":"","color":"#123456",
            "shape":{"kind":"box","length":10,"width":10,"height":10},"xyz":[x,0,0],"yaw":0});
        let doc = json!({"name":"QA","parts":[cube(part,0),cube(Uuid::new_v4(),30)]});
        let draft = call(json!({"op":"stage","project":qa,"revision":rev,"proposal":{
            "doc":doc,"token":token,"focus":part,"request":"test"}})).await.unwrap();
        // An untrusted caller can omit 'incomplete'. Apply must still reject the loose solid.
        assert_eq!(call(json!({"op":"apply","project":qa,"revision":draft["revision"],"token":token})).await,
            Err(StatusCode::UNPROCESSABLE_ENTITY));
        assert_eq!(call(start).await.unwrap(),draft);
    }
    // Independent project: reservations persist without editing the drawing revision.
    {
        let qa = Uuid::new_v4();
        let mut start = open.clone();
        start["project"] = json!(qa);
        let rev = call(start.clone()).await.unwrap()["revision"].clone();
        let event = |token: Uuid, e: Value| json!({"op":"coordinate","project":qa,
            "revision":rev,"token":token,"event":e});
        let repair = |n:u8,count:u8,mm:f64| json!({"kind":"repair","attempt":n,"failures":count,
            "diagnostic":{"partId":part,"step":1,"code":"OPEN_PROFILE","errorMm":mm}});
        let single = Uuid::new_v4();
        let mut once = repair(1,2,3.);
        once["singlePass"] = json!(true);
        assert_eq!(call(event(single,once.clone())).await.unwrap()["limit"],1);
        once["attempt"] = json!(2);
        assert_eq!(call(event(single,once)).await.unwrap()["reason"],"limit");
        let first = event(token,repair(1,2,3.));
        assert_eq!(call(first.clone()).await.unwrap()["action"],"repair");
        assert_eq!(call(first).await,Err(STALE));
        assert_eq!(call(start.clone()).await.unwrap()["revision"],rev);
        assert_eq!(call(event(token,repair(2,1,3.))).await.unwrap()["attempt"],2);
        assert_eq!(call(event(token,repair(3,1,2.))).await.unwrap()["attempt"],3);
        assert_eq!(call(event(token,repair(4,1,1.))).await.unwrap()["reason"],"limit");
        let repeated = Uuid::new_v4();
        call(event(repeated,repair(1,1,2.))).await.unwrap();
        assert_eq!(call(event(repeated,repair(2,1,2.))).await.unwrap()["reason"],"unchanged");
        let profile_turn = Uuid::new_v4();
        let profile_repair = |n:u8,mm:f64| json!({"kind":"repair","attempt":n,"failures":1,
            "diagnostic":{"partId":part,"step":3,"code":"PROFILE_MISMATCH","errorMm":mm}});
        assert_eq!(call(event(profile_turn,profile_repair(1,29.6))).await.unwrap()["action"],"repair");
        assert_eq!(call(event(profile_turn,profile_repair(2,10.0))).await.unwrap()["action"],"repair");
        assert_eq!(call(event(profile_turn,profile_repair(3,10.0))).await.unwrap()["reason"],"unchanged");
        let fit_event = |attempt, failures, distance, area, volume| json!({
            "kind":"repair","attempt":attempt,"failures":failures,
            "diagnostic":{"partId":part,"step":2,"code":"INVALID_FIT","instance":1,
                "fitMetrics":{"shortfallMm":distance,"missingAreaMm2":area,"volumeMm3":volume}}
        });
        for (distance,area,volume) in [(0.25,20.,3.),(0.5,15.,3.),(0.5,20.,2.)] {
            let run=Uuid::new_v4();
            assert_eq!(call(event(run,fit_event(1,3,0.5,20.,3.))).await.unwrap()["action"],"repair");
            assert_eq!(call(event(run,fit_event(2,3,distance,area,volume))).await.unwrap()["action"],"repair");
            assert_eq!(call(event(run,fit_event(3,3,distance,area,volume))).await.unwrap()["reason"],"unchanged");
        }
        let run=Uuid::new_v4();
        call(event(run,fit_event(1,301,0.5,20.,3.))).await.unwrap();
        assert_eq!(call(event(run,fit_event(2,300,0.5,20.,3.))).await.unwrap()["action"],"repair");
        assert_eq!(call(event(run,fit_event(3,300,0.4,20.,4.))).await.unwrap()["reason"],"unchanged");
        assert_eq!(call(event(Uuid::new_v4(),fit_event(1,1,-1.,0.,0.))).await,Err(BAD));
        let cut_token = Uuid::new_v4();
        for n in 1..=3 {
            let mut cut = repair(n,1,0.16);
            cut["diagnostic"]["code"] = json!("CUT_NO_EFFECT");
            assert_eq!(call(event(cut_token,cut)).await.unwrap()["action"],if n==3 {"stop"}else{"repair"});
        }
        let stopped = Uuid::new_v4();
        call(event(stopped,json!({"kind":"stop"}))).await.unwrap();
        assert_eq!(call(event(stopped,repair(1,1,1.))).await.unwrap()["reason"],"cancelled");
        let mut manual = repair(1,1,1.);
        manual["fixedCut"] = json!(true);
        assert_eq!(call(event(Uuid::new_v4(),manual)).await.unwrap()["reason"],"manual");
        let mut unsupported = repair(1,1,0.);
        unsupported["diagnostic"]["code"] = json!("UNVERIFIED_FIT");
        let decision = call(event(Uuid::new_v4(),unsupported)).await.unwrap();
        assert_eq!(decision["action"], "stop");
        assert_eq!(decision["attempt"], 0);
        assert_eq!(call(event(token,repair(5,0,1.))).await,Err(STALE));
        let photo=Uuid::new_v4();
        let picture=|n| event(photo,json!({"kind":"picture","attempt":n}));
        assert_eq!(call(picture(1)).await,Err(STALE));
        let staged=call(json!({"op":"stage","project":qa,"revision":rev,"proposal":{
            "token":photo,"focus":part,"request":"QA","expected":[10,10,5],"doc":{"name":"QA","parts":[{
            "id":part,"name":"Plate","xyz":[0,0,0],"folder":"","color":"#123456","yaw":0,
            "shape":{"kind":"box","length":10,"width":10,"height":5}}]}}})).await.unwrap();
        for n in 1..=4 {
            let mut e=picture(n);
            e["revision"]=staged["revision"].clone();
            let decision=call(e).await.unwrap();
            assert_eq!(decision["action"],if n==4 {"stop"}else{"picture"});
            assert_eq!(decision["limit"],3);
            if n == 1 && cfg!(feature="native-step") {
                let mut worse = staged["pending"].clone();
                // Still within 1% tolerance, but worse than the staged plate.
                worse["doc"]["parts"][0]["shape"]["length"] = json!(10.08);
                worse["expected"] = json!([10.08,10,5]);
                assert_eq!(call(json!({"op":"stage","project":qa,"revision":staged["revision"],
                    "run":photo,"proposal":worse})).await, Err(BAD));
                assert_eq!(call(start.clone()).await.unwrap()["pending"],staged["pending"]);
            }
        }
        let mut cancel=event(photo,json!({"kind":"stop"}));
        cancel["revision"]=staged["revision"].clone();
        assert_eq!(call(cancel).await.unwrap()["reason"],"cancelled");
        for mut late in [json!({"op":"apply","token":photo}),json!({"op":"stage","proposal":staged["pending"]})] {
            late["project"]=json!(qa);
            late["revision"]=staged["revision"].clone();
            late["run"]=json!(photo);
            assert_eq!(call(late).await,Err(STALE));
        }
        let restored=call(start.clone()).await.unwrap();
        assert_eq!(restored["pending"],staged["pending"]);
        assert_eq!(restored["revision"],staged["revision"]);
        // Picture review uses a separate budget after geometry repairs succeed.
        let repaired_photo=Uuid::new_v4();
        let mut cur_rev=restored["revision"].clone();
        for n in 1..=3 {
            let mut rep=event(repaired_photo,repair(n,4-n,4.-f64::from(n)));
            rep["revision"]=cur_rev.clone();
            assert_eq!(call(rep).await.unwrap()["action"],"repair");
        }
        let repaired_staged=call(json!({"op":"stage","project":qa,"revision":cur_rev,"run":repaired_photo,"proposal":{
            "token":repaired_photo,"focus":part,"request":"QA","expected":[10,10,5],"doc":{"name":"QA","parts":[{
            "id":part,"name":"Plate","xyz":[0,0,0],"folder":"","color":"#123456","yaw":0,
            "shape":{"kind":"box","length":10,"width":10,"height":5}}]}}})).await.unwrap();
        cur_rev=repaired_staged["revision"].clone();
        for n in 1..=4 {
            let mut pic=event(repaired_photo,json!({"kind":"picture","attempt":n}));
            pic["revision"]=cur_rev.clone();
            let decision=call(pic).await.unwrap();
            assert_eq!(decision["action"],if n==4 {"stop"}else{"picture"});
            assert_eq!(decision["limit"],3);
        }
        // Once picture review starts, further geometry repair reservations on the same run are rejected.
        let mut late_repair=event(repaired_photo,repair(4,1,0.5));
        late_repair["revision"]=cur_rev;
        assert_eq!(call(late_repair).await,Err(STALE));
    }
    let log = root.join("cad-sessions").join(chat.to_string()).join(format!("{project}.trace.json"));
    let frame = json!({"geometry":{"name":"CAD","parts":[{"id":part,"name":"CAD","xyz":[0,0,0],
        "shape":{"kind":"box","length":10,"width":8,"height":5},"features":[{"kind":"fillet","value":12,"edges":["joint"]}]}],
        "sketches":[{"id":part,"name":"CAD","strokes":[{"kind":"bezier","a":[0,0],"b":[9,0],"controls":[[3,2],[6,2]]}]}]},
        "changes":[],"result":{"issues":[{"partId":part,"step":1,"code":"FILLET_FAILED","status":"failed"}],"solids":0}});
    let trace = |n| json!({"op":"trace","token":token,"attempt":n,"revision":initial["revision"],"frame":frame});
    let mut secret = trace(0);
    secret["frame"]["assemblyChecked"] = json!(true);
    secret["frame"]["geometry"]["parts"][0]["fits"] = json!([
        {"kind":"opening","host":project,"feature":1,"ventCuts":[2,3],"depth":4},
        {"kind":"hinge","host":project,"angle":-90,"clearance":0.2},
        {"kind":"latch","host":project,"slideAxis":"Y","travel":-8}]);
    secret["frame"]["result"]["issues"][0]["fitErrors"] = json!([
        {"index":1,"reason":"TRAVEL","obstacle":part,"volumeMm3":0.6123,"angle":-15},
        {"index":2,"reason":"CLEARANCE","gapMm":0,"requiredClearanceMm":0.5,"travelMm":-2}]);
    for key in ["reason","obstacle","message"] {
        let mut invalid = secret.clone();
        invalid["frame"]["result"]["issues"][0]["fitErrors"][0][key] = json!("private");
        assert_eq!(call(invalid).await, Err(BAD));
    }
    let mechanical = secret.clone();
    secret["frame"]["geometry"]["parts"][0]["name"] = json!("private");
    assert_eq!(call(secret).await, Err(BAD));
    assert!(!log.exists());
    let mut foreign = trace(0);
    foreign["chat"] = json!(Uuid::new_v4());
    assert_eq!(call(foreign).await, Err(StatusCode::NOT_FOUND));
    assert_eq!(call(mechanical.clone()).await.unwrap(), json!({"recorded":0}));
    assert_eq!(call(trace(1)).await, Err(STALE));
    let read_log = || serde_json::from_slice::<Value>(&std::fs::read(&log).unwrap()).unwrap();
    assert_eq!(read_log()["frames"][0]["frame"], mechanical["frame"]);
    assert_eq!(call(open.clone()).await.unwrap(), initial);
    let repair = |n| json!({"op":"repair","token":token,"attempt":n,"revision":initial["revision"]});
    assert_eq!(call(repair(0)).await, Err(STALE));
    assert_eq!(call(repair(2)).await, Err(STALE));
    for n in 1..=3 {
        let reserved = call(repair(n)).await.unwrap();
        assert_eq!(call(trace(n)).await.unwrap(), json!({"recorded":n}));
        assert_eq!(call(trace(n)).await, Err(STALE));
        assert_eq!(read_log()["frames"].as_array().unwrap().len(), n as usize + 1);
        assert_eq!(reserved["revision"], initial["revision"]);
        assert_eq!(reserved["repairs"][token.to_string()], n);
        assert_eq!(call(open.clone()).await.unwrap()["repairs"], reserved["repairs"]);
        assert_eq!(call(repair(n)).await, Err(STALE));
    }
    assert_eq!(call(repair(4)).await, Err(STALE));
    assert_eq!(
        call(json!({"op":"intent","text":"thực hiện đi","face":false}))
            .await
            .unwrap()["action"],
        "confirm"
    );
    assert_eq!(call(json!({"op":"unknown"})).await, Err(BAD));
    let doc = json!({"name":"QA","parts":[{"id":part,"name":"Plate","xyz":[0,0,0],"folder":"","color":"#123456","yaw":0,"shape":{"kind":"box","length":10,"width":10,"height":5}}]});
    let stage = json!({"op":"stage","revision":initial["revision"],"proposal":{"token":token,"focus":part,"doc":doc,"request":"test"}});
    let staged = call(stage.clone()).await.unwrap();
    assert_eq!(call(trace(3)).await, Err(STALE));
    assert_eq!(call(json!({"op":"repair","token":Uuid::new_v4(),"attempt":1,
        "revision":initial["revision"]})).await, Err(STALE));
    assert_eq!(call(stage.clone()).await, Err(STALE));
    assert_eq!(call(open.clone()).await.unwrap(), staged);
    let select = call(
        json!({"op":"select","revision":staged["revision"],"selected":part,"face":"STEP #12"}),
    )
    .await
    .unwrap();
    assert_eq!(select["face"], "STEP #12");
    let edit=call(json!({"op":"compile","revision":select["revision"],"command":{"op":"edit","dimensions":{"height":12}}})).await.unwrap();
    assert_eq!(edit["doc"]["parts"][0]["shape"]["height"], 12);
    assert_eq!(edit["focus"], part.to_string());
    {
        let turn = Uuid::new_v4();
        let file = root.join("cad-sessions").join(chat.to_string()).join(format!("{turn}.review"));
        std::fs::write(file, [2u8]).unwrap();
        let review = |evidence: Value| call(json!({"op":"compile","revision":select["revision"],"token":turn,
            "command":{"op":"edit","dimensions":{"height":12},"photoReview":evidence}}));
        assert!(review(Value::Null).await.unwrap()["error"].is_string());
        assert_eq!(review(json!("detail")).await.unwrap(), edit);
        #[cfg(feature="native-step")]
        {
            // Changing only the height of a box cannot fix its normalized front slope.
            let flat = review(json!({"photo":1,"part":part,"plane":"YZ","side":"min",
                "samples":[[0.1,0.02],[0.5,0.1],[0.9,0.18]]})).await.unwrap();
            assert!(flat["error"].as_str().is_some_and(|s|s.contains("Sai lệch trung bình")), "{flat}");
            assert!(flat.get("doc").is_none());
        }
    }
    assert_eq!(call(open.clone()).await.unwrap(), select);
    for text in ["chỉnh sửa cụm này", "đổi màu nút lưu", "cho tôi cách khác", "hôm nay thứ mấy?"] {
        let reply = call(json!({"op":"intent","revision":select["revision"],"text":text,"face":false})).await.unwrap();
        assert_eq!(reply["action"], "chat", "{text}");
    }
    assert_eq!(
        call(json!({"op":"compile","revision":staged["revision"],"command":{"op":"edit"}})).await,
        Err(STALE)
    );
    for text in [
        "tôi muốn nó tròn quanh ly và xếp gần với nhau",
        "vẽ cho tôi đi",
        "ly chứa được bao nhiêu nước?",
    ] {
        let reply =
            call(json!({"op":"intent","revision":select["revision"],"text":text,"face":false}))
                .await
                .unwrap();
        assert_eq!(reply["action"], "context");
        assert_eq!(reply["context"]["face"], "STEP #12");
        assert_eq!(reply["context"]["lastRequest"], "test");
        assert_eq!(reply["context"]["pending"], true);
    }
    let apply = json!({"op":"apply","revision":select["revision"],"token":token});
    let mut wrong = apply.clone();
    wrong["token"] = json!(Uuid::new_v4());
    assert_eq!(call(wrong).await, Err(STALE));
    let mut other = apply.clone();
    other["chat"] = json!(Uuid::new_v4());
    assert_eq!(call(other).await, Err(StatusCode::NOT_FOUND));
    let (a, b) = tokio::join!(call(apply.clone()), call(apply));
    assert_ne!(a.is_ok(), b.is_ok());
    let applied = a.or(b).unwrap();
    assert_eq!(applied["history"]["current"], doc);
    assert!(applied["pending"].is_null() && applied["face"].is_null());
    let extension = call(json!({"op":"compile","revision":applied["revision"],"command":{
        "op":"program","parts":[{"name":"Hộp","shape":{"kind":"box","length":100,"width":100,"height":60}}]
    }})).await.unwrap();
    assert_eq!(extension["doc"]["parts"][0], doc["parts"][0]);
    assert_eq!(extension["doc"]["parts"][1]["name"], "Hộp");
    assert_ne!(extension["doc"]["parts"][1]["id"], part.to_string());
    for (text, face, expected) in [
        ("thiết kế một box hình vuông và phần tròn này là đèn chiếu từ dưới lên", false, "edit"),
        ("vừa đủ cái hình tròn thôi không dư ra quá nhiều", false, "edit"),
        ("hình tròn này có vừa đủ không?", false, "context"),
        ("vẽ thêm một hộp bao quanh đèn này", false, "edit"),
        ("thiết kế hộp lắp cụm đèn hiện có", false, "edit"),
        ("không tạo bản vẽ mới, thêm vỏ cho phần tròn này", false, "edit"),
        ("tạo bản vẽ mới cho hộp 100 mm", false, "new"),
        ("vẽ một mô hình riêng", false, "new"),
        ("tạo model mới không dùng đèn cũ", false, "new"),
        ("chỉnh sửa cụm này", false, "chat"),
        ("chỉnh sửa cụm này", true, "edit"),
        ("ẩn nút lưu trên thanh công cụ", false, "chat"),
        ("hôm nay là thứ mấy?", false, "chat"),
        ("tối ưu cho tôi đi", false, "chat"),
        ("Plate có dày quá không?", false, "context"),
        ("bản vẽ có bao nhiêu chi tiết?", false, "context"),
        ("Tôi đang vẽ gì?", false, "context"),
        ("model đang vẽ trông như thế nào?", false, "context"),
        ("Mẫu này có hình dạng thế nào?", false, "context"),
        ("Mô hình 3D hiện tại có bao nhiêu lỗ?", false, "context"),
        ("Bạn đang dùng model AI nào?", false, "chat"),
        ("Mô hình AI nào đang trả lời?", false, "chat"),
        ("tăng thêm 5mm được không?", false, "context"),
        ("tăng thêm 5mm", false, "edit"),
    ] {
        let reply = call(json!({"op":"intent","revision":applied["revision"],"text":text,"face":face})).await.unwrap();
        assert_eq!(reply["action"], expected, "{text}");
    }
    let undo = call(json!({"op":"undo","chatUndo":true,"revision":applied["revision"]}))
        .await
        .unwrap();
    assert_eq!(undo["history"]["current"], empty);
    let redo = call(json!({"op":"redo","revision":undo["revision"]}))
        .await
        .unwrap();
    assert_eq!(redo["history"]["current"], doc);
    assert_eq!(
        call(json!({"op":"change","revision":redo["revision"],"doc":{}})).await,
        Err(BAD)
    );
    assert_eq!(call(open.clone()).await.unwrap(), redo);
    let mut next = stage.clone();
    next["revision"] = redo["revision"].clone();
    let proposal = call(next).await.unwrap();
    let cancelled = call(json!({"op":"cancel","revision":proposal["revision"]}))
        .await
        .unwrap();
    assert!(cancelled["pending"].is_null());
    assert_eq!(
        call(json!({"op":"apply","token":token,"revision":cancelled["revision"]})).await,
        Err(STALE)
    );
    // Keep incomplete proposals in their own history, even across a reopen.
    let mut partial = stage.clone();
    partial["revision"] = cancelled["revision"].clone();
    partial["proposal"]["incomplete"] = json!(true);
    partial["proposal"]["expected"] = json!([320.,400.,170.]);
    partial["proposal"]["expectedPart"] = json!(part);
    partial["proposal"]["doc"]["name"] = json!("Unfinished");
    let staged = call(partial).await.unwrap();
    assert_eq!(call(open.clone()).await.unwrap(), staged);
    assert_eq!(staged["history"]["current"], doc);
    assert_eq!(call(json!({"op":"apply","token":token,"revision":staged["revision"]})).await, Err(STALE));
    let rejected = call(json!({"op":"apply","finish":true,"token":token,"revision":staged["revision"]})).await;
    assert_eq!(rejected, Err(if cfg!(feature="native-step") {BAD} else {StatusCode::NOT_IMPLEMENTED}));
    assert_eq!(call(open.clone()).await.unwrap(), staged);
    let mut fixed = doc.clone();
    fixed["name"] = json!("Fixed");
    fixed["parts"][0]["shape"] = json!({"kind":"box","length":320,"width":400,"height":170});
    let change = call(json!({"op":"change","doc":fixed,"revision":staged["revision"]})).await.unwrap();
    let undone = call(json!({"op":"undo","revision":change["revision"]})).await.unwrap();
    assert_eq!(undone["pending"]["doc"]["name"], "Unfinished");
    let redone = call(json!({"op":"redo","revision":undone["revision"]})).await.unwrap();
    assert_eq!(redone["pending"]["doc"], fixed);
    assert_eq!(redone["pending"]["expected"],json!([320.,400.,170.]));
    assert_eq!(redone["pending"]["expectedPart"],json!(part));
    assert_eq!(redone["history"], staged["history"]);
    #[cfg(feature="native-step")]
    {
    let saved = call(json!({"op":"apply","finish":true,"token":token,"revision":redone["revision"]})).await.unwrap();
    assert_eq!(saved["history"]["current"], fixed);
    let reverted = call(json!({"op":"undo","revision":saved["revision"]})).await.unwrap();
    assert_eq!(reverted["history"]["current"], doc);
    }
    let mut local = open;
    local["chat"] = Value::Null;
    let draft = call(local).await.unwrap();
    let other_chat = Uuid::new_v4();
    let adopted=call(json!({"op":"change","chat":other_chat,"revision":draft["revision"],"doc":doc,"selected":part})).await.unwrap();
    assert_eq!(adopted["selected"], part.to_string());
    assert_eq!(adopted["history"]["past"][0], empty);
    let other = Uuid::new_v4();
    let other_open = json!({"op":"open","project":other,"history":adopted["history"]});
    let unrelated = call(other_open.clone()).await.unwrap();
    let mut other_trace = trace(0);
    other_trace["project"] = json!(other);
    other_trace["revision"] = unrelated["revision"].clone();
    let other_log = log.with_file_name(format!("{other}.trace.json"));
    std::fs::create_dir(&other_log).unwrap();
    assert_eq!(call(other_trace.clone()).await, Err(IO));
    assert_eq!(call(other_open.clone()).await.unwrap(), unrelated);
    std::fs::remove_dir(&other_log).unwrap();
    call(other_trace.clone()).await.unwrap();
    std::fs::File::options().write(true).open(&other_log).unwrap()
        .set_modified(std::time::SystemTime::now() - std::time::Duration::from_secs(8 * 86400)).unwrap();
    call(other_open.clone()).await.unwrap();
    assert!(!other_log.exists());
    call(other_trace).await.unwrap();
    if std::env::var_os("MUTIS_CAD_TEST_URL").is_some() {
        // Pass the actual on-disk envelope to a separate process with no chat client.
        let (base, side) = (Uuid::new_v4(), Uuid::new_v4());
        let sketch = |id:Uuid, normal:Value, a:Value, b:Value| json!({
            "id":id,"name":"CAD","plane":{"label":"CAD","origin":[0,0,0],"normal":normal},
            "strokes":[{"kind":"rect","a":a,"b":b,"sides":4,"sweep":90,"width":1,"construction":false}]
        });
        let mut record = json!({"op":"trace","project":other,"revision":unrelated["revision"],
            "token":token,"attempt":0,"frame":{"geometry":{"name":"CAD","parts":[{
                "id":part,"name":"CAD","color":"#888888","folder":"","xyz":[0,0,0],"yaw":0,"shape":null,
                "features":[{"kind":"extrude","value":5,"axis":0,"count":2,"sketch":base},
                    {"kind":"cut","value":10,"axis":0,"count":2,"sketch":side,"support":"end"}]}],
                "sketches":[sketch(base,json!([0,0,1]),json!([-10,-5]),json!([10,5])),
                    sketch(side,json!([0,1,0]),json!([-1,-1]),json!([1,1]))]},
                "changes":[],"auto":[],"result":{"status":"failed","size":null,"solids":0,"issues":[
                    {"partId":part,"status":"failed","step":2,"sketchId":side,"code":"INVALID_SUPPORT"}]}}});
        call(record.clone()).await.unwrap();
        call(json!({"op":"repair","project":other,"revision":unrelated["revision"],"token":token,"attempt":1})).await.unwrap();
        record["attempt"] = json!(1);
        record["frame"]["geometry"]["parts"][0]["features"][1]["support"] = json!("fixed");
        record["frame"]["changes"] = json!([part]);
        record["frame"]["result"] = json!({"status":"built","size":[20,10,5],"solids":1,"issues":[]});
        call(record).await.unwrap();
        let replay = std::process::Command::new("node").arg("web/scripts/replay-cad.mjs")
            .arg(&other_log).output().unwrap();
        assert!(replay.status.success(), "{}", String::from_utf8_lossy(&replay.stderr));
        let rows: Value = serde_json::from_slice(&replay.stdout).unwrap();
        assert_eq!(rows[0]["issues"][0]["code"], "INVALID_SUPPORT");
        assert_eq!(rows[1]["size"], json!([20,10,5]));
    }
    let other_chat_log = root.join("cad-sessions").join(other_chat.to_string()).join(format!("{project}.trace.json"));
    let mut other_chat_trace = trace(0);
    other_chat_trace["chat"] = json!(other_chat);
    other_chat_trace["revision"] = adopted["revision"].clone();
    call(other_chat_trace).await.unwrap();
    assert!(other_chat_log.exists() && log.exists());
    assert_eq!(read_log()["frames"].as_array().unwrap().len(), 4);
    let export = root.join(format!("{project}.mscad"));
    std::fs::write(&export, b"QA export").unwrap();
    let sessions = root.join("cad-sessions");
    let paths = [chat.to_string(), other_chat.to_string(), "local".into()]
        .map(|dir| sessions.join(dir).join(format!("{project}.json")));
    assert!(paths.iter().all(|path| path.is_file()));
    assert_eq!(call(json!({"op":"delete","project":"../bad"})).await, Err(BAD));
    assert!(paths.iter().all(|path| path.is_file()));
    for _ in 0..2 {
        assert_eq!(call(json!({"op":"delete","chat":null})).await.unwrap(), json!({"deleted":true}));
        assert!(paths.iter().all(|path| !path.exists()));
        assert!(!log.exists() && !other_chat_log.exists() && other_log.exists());
    }
    // Simulate interruption between persisting the deletion and removing the last copy.
    std::fs::write(&paths[0], b"QA incomplete session").unwrap();
    for id in [json!(chat), json!(other_chat), Value::Null, json!(Uuid::new_v4())] {
        assert_eq!(call(json!({"op":"open","chat":id,"history":adopted["history"]})).await, Err(StatusCode::GONE));
    }
    assert_eq!(call(json!({"op":"change","revision":cancelled["revision"],"doc":doc})).await, Err(StatusCode::GONE));
    assert!(paths.iter().all(|path| !path.exists()));
    let preserved = call(other_open).await.unwrap();
    assert_eq!(preserved["history"], unrelated["history"]);
    assert_eq!(preserved["revision"], unrelated["revision"]);
    assert_eq!(std::fs::read(export).unwrap(), b"QA export");
    std::fs::remove_dir_all(root).unwrap();
}

#[test]
fn history_trims_and_discards_redo_on_branch() {
    let mut history = History {
        past: vec![],
        current: json!(0),
        future: vec![],
    };
    for i in 1..=25 {
        history.commit(json!(i));
    }
    assert_eq!(history.past.len(), 20);
    for _ in 0..20 {
        history.step(false).unwrap();
    }
    assert_eq!(history.current, 5);
    assert_eq!(history.step(false), Err(STALE));
    history.step(true).unwrap();
    assert_eq!(history.current, 6);
    history.commit(json!(42));
    assert_eq!(history.step(true), Err(STALE));
}

#[test]
fn extending_lamp_preserves_existing_part_ids_and_geometry() {
    let empty = json!({"name":"Đèn","parts":[]});
    let lamp = compiler::compile(&empty, &json!({"op":"program","parts":[
        {"name":"Thân","shape":{"kind":"cylinder","radius":30,"height":6}},
        {"name":"Viền","xyz":[0,0,6],"shape":{"kind":"cylinder","radius":30,"height":2}},
        {"name":"Mặt","xyz":[0,0,6],"shape":{"kind":"cylinder","radius":26,"height":1.5}},
        {"name":"Dây","xyz":[0,30,4],"shape":{"kind":"box","length":3,"width":50,"height":3}}
    ]}), None).unwrap();
    let original = &lamp["doc"];
    let extended = compiler::compile(original, &json!({"op":"program","parts":[
        {"name":"Hộp","xyz":[-50,-50,-3],"shape":{"kind":"box","length":100,"width":100,"height":60}}
    ],"expect":{"count":5}}), None).unwrap();
    let parts = extended["doc"]["parts"].as_array().unwrap();
    assert_eq!(&parts[..4], original["parts"].as_array().unwrap().as_slice());
    assert_eq!(parts[4]["name"], "Hộp");
    let correction = compiler::compile(&extended["doc"], &json!({"op":"program","parts":[
        {"id":parts[4]["id"],"shape":{"height":62}}
    ],"expect":{"count":5}}), None).unwrap();
    assert_eq!(correction["doc"]["parts"][4]["id"], parts[4]["id"]);
    assert_eq!(correction["doc"]["parts"][4]["shape"]["height"], 62);
    let mut scoped = json!({"op":"program","parts":[{"id":parts[4]["id"],"shape":{"height":62}}],
        "expect":{"size":[68,68,62],"part":5}});
    for target in [json!(5),parts[4]["id"].clone()] {
        scoped["expect"]["part"]=target;
        let plan = compiler::compile(&extended["doc"], &scoped, None).unwrap();
        assert_eq!(plan["expectedPart"],parts[4]["id"]);
    }
    scoped["expect"]["part"]=json!(6);
    assert!(compiler::compile(&extended["doc"], &scoped, None).is_err());
}

#[test]
fn cad_compiler_checks_limits_and_rebuilds() {
    let empty = json!({"name":"QA","parts":[]});
    let create = json!({"op":"program","parameters":{"H":110},"parts":[{"name":"Cup","repeat":2,
        "shape":{"kind":"cylinder","radius":42,"height":"=H"},"xyz":["=i*(H+5)",0,0]}],"expect":{"count":2}});
    let mut doc = compiler::compile(&empty, &create, None).unwrap()["doc"].clone();
    assert_eq!(doc["parts"][1]["xyz"][0], 115);
    doc["parts"][0]["shape"]["height"] = json!(100);
    let changed =
        compiler::compile(&doc, &json!({"op":"program","parameters":{"H":120}}), None).unwrap();
    assert_eq!(changed["doc"]["parts"][0]["shape"]["height"], 100);
    assert_eq!(changed["doc"]["parts"][1]["shape"]["height"], 120);
    assert_eq!(changed["doc"]["parts"][1]["xyz"][0], 125);
    for expr in ["=1/0", "=H.x", "=alert(1)", "=undefined", "=10000001"] {
        let mut invalid = create.clone();
        invalid["parts"][0]["shape"]["height"] = json!(expr);
        assert!(compiler::compile(&empty, &invalid, None).is_err());
    }
    let mut invalid = create;
    invalid["parts"][0]["repeat"] = json!(101);
    assert!(compiler::compile(&empty, &invalid, None).is_err());
    let plate=compiler::compile(&empty,&json!({"op":"plate","name":"Plate","length":500,"width":300,"thickness":5,"margin":20,"diameter":10,"radius":15}),None).unwrap();
    let p = &plate["doc"]["parts"][0];
    assert_eq!(p["features"].as_array().unwrap().len(), 6);
    assert_eq!(
        p["features"][1]["sketch"],
        plate["doc"]["sketches"][1]["id"]
    );
    assert_eq!(p["features"][5]["kind"], "fillet");
}

#[test]
fn rounded_plane_normals_become_unit_vectors() {
    let empty = json!({"name":"QA","parts":[]});
    let cut = |normal: Value| {
        json!({"op":"program","sketches":[{"key":"s","plane":{"label":"P30","origin":[0,0,0],"normal":normal},
            "strokes":[{"kind":"rect","a":[0,0],"b":[5,5]}]}],
            "parts":[{"name":"Cup","features":[{"kind":"extrude","value":5,"sketch":"s"}]}]})
    };
    // The last one is off by only 8e-8, still too much for a through cut on a tilted face.
    for normal in [json!([0.9659, 0.2588, 0]), json!([0.866, 0.5, 0]), json!([1, 1, 0]), json!([0, -0.990268, 0.139173])] {
        let out = compiler::compile(&empty, &cut(normal), None).unwrap();
        let n = out["doc"]["sketches"][0]["plane"]["normal"].as_array().unwrap();
        let length = n.iter().map(|x| x.as_f64().unwrap().powi(2)).sum::<f64>().sqrt();
        assert!((length - 1.0).abs() < 1e-9);
    }
    let exact = compiler::compile(&empty, &cut(json!([0, -1, 0])), None).unwrap();
    assert_eq!(exact["doc"]["sketches"][0]["plane"]["normal"], json!([0, -1, 0]));
    for normal in [json!([0, 0, 0]), json!([1, 0]), json!(["x", 0, 1]), Value::Null] {
        assert!(compiler::compile(&empty, &cut(normal), None).is_err());
    }
}

#[tokio::test]
async fn ai_display_names_preserve_sketch_links() {
    let empty = json!({"name":"QA","parts":[]});
    let mut sketches: Vec<_> = (0..9).map(|i|json!({"key":format!("s{i}"),
        "strokes":[{"kind":"rect","a":[0,0],"b":[10,20]}]})).collect();
    sketches[0]["name"]=json!("Đáy hộp");
    sketches[1]["name"]=json!("   ");
    sketches[2]["name"]=json!(123);
    sketches[3]["name"]=json!("📐".repeat(42));
    sketches[8]["name"]=json!("Khe: trái/phải");
    let plan=compiler::compile(&empty,&json!({"op":"program","sketches":sketches,
        "parts":[{"name":"Hộp: xanh","features":[{"kind":"extrude","value":5,"sketch":"s8"}]}]}),None).unwrap();
    let doc=&plan["doc"];
    let s=&doc["sketches"];
    assert_eq!(s[8]["name"],"Khe- trái-phải");
    assert_eq!(s[0]["name"],"Đáy hộp");
    assert_eq!(s[1]["name"],"Sketch 2");
    assert_eq!(s[2]["name"],"Sketch 3");
    assert_eq!(s[3]["name"].as_str().unwrap().encode_utf16().count(),80);
    assert_eq!(doc["parts"][0]["name"],"Hộp- xanh");
    assert_eq!(doc["parts"][0]["features"][0]["sketch"],s[8]["id"]);
    assert_eq!(s[8]["strokes"][0]["b"],json!([10,20]));
    #[cfg(feature="native-step")]
    super::super::project_build::verify(&json!({"doc":doc,"expected":[10,20,5]})).await.unwrap();
}

#[test]
fn a_plane_without_a_label_gets_one_and_an_edit_keeps_the_old_one() {
    let sketch = |extra: Value| {
        let mut s = json!({"plane":{"origin":[0,0,0],"normal":[0,0,1]},"strokes":[{"kind":"rect","a":[0,0],"b":[5,5]}]});
        s.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        let parts = if s["key"] == "s" { json!([{"name":"Đế","features":[{"kind":"extrude","value":5,"sketch":"s"}]}]) } else { json!([]) };
        json!({"op":"program","sketches":[s],"parts":parts})
    };
    let made = compiler::compile(&json!({"name":"QA","parts":[]}), &sketch(json!({"key":"s"})), None).unwrap();
    assert_eq!(made["doc"]["sketches"][0]["plane"]["label"], "Mặt phẳng");
    let mut doc = made["doc"].clone();
    doc["sketches"][0]["plane"]["label"] = json!("Back");
    let id = doc["sketches"][0]["id"].clone();
    let edited = compiler::compile(&doc, &sketch(json!({"id":id,"strokes":[{"kind":"rect","a":[0,0],"b":[6,6]}]})), None).unwrap();
    assert_eq!(edited["doc"]["sketches"][0]["plane"]["label"], "Back");
}

#[test]
fn a_rod_becomes_two_editable_sketches_and_a_loft() {
    let empty = json!({"name":"Test","parts":[]});
    let legs = json!({"op":"program","parameters":{"H":400},"parts":[{"name":"Leg","repeat":2,
        "rod":{"from":["=i*300",0,0],"to":["=i*300+20",0,"=H"],"radius":12,"radius2":18},
        "features":[{"kind":"fillet","value":2}]}]});
    let doc = compiler::compile(&empty, &legs, None).unwrap()["doc"].clone();
    let part = &doc["parts"][1];
    assert_eq!(part["features"][0]["kind"], "loft");
    assert_eq!(part["features"][1]["kind"], "fillet");
    let sketch = |doc: &serde_json::Value, id: &serde_json::Value| {
        doc["sketches"].as_array().unwrap().iter().find(|s| s["id"] == *id).unwrap().clone()
    };
    let top = part["features"][0]["second"].clone();
    assert_eq!(sketch(&doc, &top)["plane"]["origin"], json!([320, 0, 400]));
    assert_eq!(sketch(&doc, &top)["plane"]["normal"], json!([0.0, 0.0, 1.0]));
    assert_eq!(sketch(&doc, &top)["strokes"][0]["b"], json!([18, 0]));
    // Parameters still drive it, and editing it again reuses its sketches.
    let taller = json!({"op":"program","parameters":{"H":500}});
    let taller = compiler::compile(&doc, &taller, None).unwrap()["doc"].clone();
    assert_eq!(sketch(&taller, &top)["plane"]["origin"][2], 500);
    let lean = json!({"op":"program","parts":[{"id":part["id"],
        "rod":{"from":[0,0,0],"to":[200,0,200],"radius":10}}]});
    let edited = compiler::compile(&doc, &lean, None).unwrap()["doc"].clone();
    assert_eq!(edited["sketches"].as_array().unwrap().len(), 4);
    let slant = sketch(&edited, &top)["plane"]["normal"][0].as_f64().unwrap();
    assert!((slant - std::f64::consts::FRAC_1_SQRT_2).abs() < 1e-9);
    assert_eq!(edited["parts"][1]["features"].as_array().unwrap().len(), 2);
    for bad in [
        json!({"name":"X","rod":{"from":[0,0,0],"to":[0,0,0],"radius":5}}),
        json!({"name":"X","xyz":[1,0,0],"rod":{"from":[0,0,0],"to":[0,0,9],"radius":5}}),
    ] {
        let cmd = json!({"op":"program","parts":[bad]});
        assert!(compiler::compile(&empty, &cmd, None).is_err());
    }
}

#[test]
fn curvedrod_sections_rebuild_and_validate() {
    let make = |points: Value| {
        compiler::compile(
            &json!({"name":"QA","parts":[]}),
            &json!({"op":"program","parameters":{"R":7},"parts":[{"name":"Arm",
                "features":[{"kind":"curvedrod","points":points}]}]}),
            None,
        )
    };
    let made = make(json!([[0, 0, 0, 5], [15, 5, 50, "=R"], [0, 10, 100, 8]])).unwrap();
    let next = compiler::compile(
        &made["doc"],
        &json!({"op":"program","parameters":{"R":9}}),
        None,
    )
    .unwrap();
    assert_eq!(
        next["doc"]["parts"][0]["features"][0]["points"][1][3].as_f64(),
        Some(9.)
    );
    assert!(make(json!([[0, 0, 0, 5], [0, 0, 0, 7], [0, 10, 100, 8]])).is_err());
    assert!(make(json!([[0, 0, 0, 5], [1, 0, 0, 0], [0, 10, 100, 8]])).is_err());
}

#[test]
fn dimensions_keep_their_source() {
    let empty=json!({"name":"QA","parts":[]});
    for source in ["photo","assumed","user","measured"] {
        let cmd=json!({"op":"program","expect":{"source":source,"size":[320,395,150]},
            "parts":[{"name":"Box","shape":{"kind":"box","length":320,"width":415,"height":150}}]});
        let plan=compiler::compile(&empty,&cmd,None).unwrap();
        assert_eq!(plan["doc"]["dimensionTarget"]["source"],source);
        assert_eq!(plan["expected"].is_null(),matches!(source,"photo"|"assumed"));
        if plan["expected"].is_array(){
            let edit=json!({"op":"program","parts":[{"id":plan["focus"],"xyz":[1,0,0]}],
                "expect":{"source":"photo","size":[320,415,150]}});
            assert!(compiler::compile(&plan["doc"],&edit,None).is_err());
        }
    }
}

#[test]
fn edge_planes_are_bounded_and_operation_specific() {
    let cosmetic=|f:Value|compiler::compile(&json!({"name":"QA","parts":[]}),
        &json!({"op":"program","parts":[{"name":"Body","shape":{"kind":"box","length":40,"width":40,"height":10},
          "features":[f]}]}),None);
    let mut f=json!({"kind":"fillet","value":2,"optional":true,"edges":"rearCorners"});
    assert!(cosmetic(f.clone()).is_ok());
    f["suppressed"]=json!(true);
    assert!(cosmetic(f).is_err());
    let make = |kind: &str, edges: Value| {
        compiler::compile(
            &json!({"name":"QA","parts":[]}),
            &json!({"op":"program","parts":[{"name":"Box","shape":{"kind":"box","length":10,"width":10,"height":10},
                "features":[{"kind":kind,"value":1,"edges":edges}]}]}),
            None,
        )
    };
    for kind in ["fillet", "chamfer"] {
        assert!(make(kind, json!(["xmin", "ymax"])).is_ok());
        for edges in [json!("rearCorners"),json!([["xmin","ymax"],["xmax","ymax"]]),
                      json!(["xmin+ymax|xmax+ymax"])] {
            let result=make(kind,edges).unwrap();
            assert!(result.to_string().contains("xmin+ymax|xmax+ymax"));
        }
        let reason=make(kind,json!(["xmin","xmax"])).unwrap_err().to_string();
        assert!(reason.contains("Box") && reason.contains("1") && reason.contains("xmin+ymax"),"{reason}");
        for bad in [
            json!([]),
            json!(["x"]),
            json!(["xmin", "xmax"]),
            json!(["xmin", "ymax", "zmin"]),
        ] {
            assert!(make(kind, bad).is_err());
        }
    }
    assert!(make("shell", json!(["xmin"])).is_err());
}

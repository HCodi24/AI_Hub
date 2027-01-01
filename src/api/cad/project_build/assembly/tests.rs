use super::*;

#[tokio::test]
async fn stage5b_host_contact_and_overlap() {
    let block = |id: &str, x: i32| json!({"id":id,"name":id,"xyz":[x,0,0],"yaw":0,
        "shape":{"kind":"box","length":10,"width":10,"height":10}});
    let mut input: Input = serde_json::from_value(json!({
        "parts":[block("body",0),block("bridge",10),block("tip",20)]
    })).unwrap();
    input.parts[2]["fits"] = json!([{"kind":"embed","host":"body"}]);
    let report = check(&input, false).await.unwrap();
    assert_eq!(report["issues"][0]["partId"], "tip");
    assert_eq!(report["issues"][0]["fitErrors"][0]["gapMm"], 10.);
    input.parts[2]["fits"][0]["host"] = json!("bridge");
    input.parts[2]["xyz"][0] = json!(19);
    assert_eq!(check(&input, false).await.unwrap()["issues"], json!([]));
    input.parts[2]["fits"][0]["kind"] = json!("contact");
    let report = check(&input, false).await.unwrap();
    assert_eq!(report["issues"][0]["code"], "SOLID_OVERLAP");
    let volume = report["issues"][0]["targets"][0]["volumeMm3"].as_f64().unwrap();
    assert!((volume - 100.).abs() < 1e-6);
}
fn part(id: &str, name: &str, x: f64, z: f64) -> Value {
    json!({"id":id,"name":name,"xyz":[x,20,z],"yaw":0,
        "shape":{"kind":"cylinder","radius":5,"height":10}})
}
#[tokio::test]
async fn nested_ribs_and_independent_bore() {
    let rect=|m:i32|json!({"kind":"rect","a":[m,m],"b":[40-m,40-m],"width":1,"sides":6,"sweep":90});
    let mut doc=json!({"repair":true,"cached":[false,false,false],
        "parts":[{"id":"body","name":"Body","xyz":[0,0,3],"yaw":0,
        "features":[{"kind":"extrude","value":5,"sketch":"floor"},{"kind":"fuse","value":2,"sketch":"ribs"}]},
        {"id":"door","name":"Door","xyz":[0,0,10],"yaw":0,
        "shape":{"kind":"box","length":40,"width":40,"height":5},
        "features":[{"kind":"cut","value":5,"sketch":"hole"}]},part("pin","Pin",20.,9.)],
        "sketches":[{"id":"floor","plane":{"origin":[0,0,0],"normal":[0,0,1]},"strokes":[rect(0)]},
            {"id":"ribs","plane":{"origin":[0,0,5],"normal":[0,0,1]},"strokes":[]},
            {"id":"hole","plane":{"origin":[0,0,10],"normal":[0,0,1]},
            "strokes":[{"kind":"circle","a":[60.593,20],"b":[66.593,20],"width":1,"sides":6,"sweep":90}]}]});
    doc["parts"][2]["fits"]=json!([{"host":"door","kind":"hinge","feature":1,"sketch":"hole","depth":5,"clearance":1,"angle":30}]);
    let input=|d:&Value|serde_json::from_value::<Input>(d.clone()).unwrap();
    for (margins,area) in [(vec![6,2,8,4],480.),(vec![4,6,2],1056.),(vec![4,2],272.)] {
        doc["sketches"][1]["strokes"]=json!(margins.into_iter().map(rect).collect::<Vec<_>>());
        let body=build_part(&input(&doc),0).await.unwrap();
        assert!((body.meta["volume"].as_f64().unwrap()-8000.-2.*area).abs()<1e-5);
    }
    assert!(linked::repair(&input(&doc)).await.is_some());
    // A blind cut leaves a continuous floor under alternating concentric grooves.
    let mut grooves=doc.clone();
    grooves["parts"][0]["features"][1]["kind"]=json!("cut");
    grooves["parts"][0]["features"][1]["value"]=json!(-2);
    grooves["parts"][0]["xyz"][2]=json!(5);
    grooves["parts"][2]["xyz"][2]=json!(10);
    grooves["sketches"][2]["strokes"][0]["a"]=json!([61.585,20]);
    grooves["sketches"][2]["strokes"][0]["b"]=json!([67.585,20]);
    for (margins,area) in [(vec![4,6,2],1056.),(vec![6,2,8,4],480.),(vec![12,6,2,10,8,4],624.)] {
        grooves["sketches"][1]["strokes"]=json!(margins.into_iter().map(rect).collect::<Vec<_>>());
        let body=build_part(&input(&grooves),0).await.unwrap();
        assert!((body.meta["volume"].as_f64().unwrap()-(8000.-2.*area)).abs()<1e-5);
    }
    let fixed=linked::repair(&input(&grooves)).await.unwrap();
    assert_eq!(fixed[&1].meta["cutCorrection"]["center"],json!([20.,20.]));
    grooves["parts"][0]["features"][1]["value"]=json!(-6);
    assert_eq!(build_part(&input(&grooves),0).await.err().unwrap()["code"],"INVALID_SOLID");
    grooves["sketches"][1]["strokes"]=json!([rect(2),rect(4),rect(4)]);
    assert_eq!(build_part(&input(&grooves),0).await.err().unwrap()["code"],"CONTOURS_TOUCH");
    let mut collision=doc.clone();
    collision["parts"][0]["xyz"][2]=json!(4);
    assert!(linked::repair(&input(&collision)).await.is_none());
    doc["sketches"][1]["strokes"]=json!([rect(2),rect(2)]);
    let broken=input(&doc);
    assert_eq!(build_part(&broken,0).await.err().unwrap()["code"],"CONTOURS_TOUCH");
    let fixed=linked::repair(&broken).await.unwrap();
    assert_eq!(fixed[&1].meta["cutCorrection"]["center"],json!([20.,20.]));
    doc["parts"][1]["fits"]=json!([{"kind":"contact","host":"body"}]);
    assert!(linked::repair(&input(&doc)).await.is_none());
}

#[tokio::test]
async fn linked_bores_are_atomic() {
    let plate = |id:&str,z:i32| json!({"id":id,"name":id,"xyz":[0,0,z],"yaw":0,
        "shape":{"kind":"box","length":40,"width":40,"height":5},
        "features":[{"kind":"cut","value":5,"sketch":id}]});
    let bore = |id:&str,z:i32| json!({"id":id,"plane":{"origin":[0,0,z],"normal":[0,0,1]},
        "strokes":[{"kind":"circle","a":[60,20],"b":[66,20],"width":1,"sides":6,"sweep":90}]});
    let mut doc=json!({"repair":true,"cached":[false,false,false],
        "parts":[plate("a",0),plate("b",7),part("pin","Pin",20.,-1.)],
        "sketches":[bore("a",0),bore("b",7)]});
    doc["parts"][2]["shape"]["height"]=json!(14);
    doc["parts"][2]["fits"]=json!(["a","b"].map(|id|json!({"host":id,"kind":"hinge",
        "feature":1,"sketch":id,"depth":5,"clearance":1,"angle":30})));
    let frames=|d:Value|async move{
        let body=build(Json(serde_json::from_value(d).unwrap())).await.unwrap();
        let bytes=axum::body::to_bytes(body,usize::MAX).await.unwrap();
        let mut data=&bytes[..];
        let mut out=vec![];
        while !data.is_empty(){
            let len=u32::from_le_bytes(data[..4].try_into().unwrap()) as usize;
            let m:Value=serde_json::from_slice(&data[4..4+len]).unwrap();
            data=&data[4+len+m["bytes"].as_u64().unwrap() as usize..];
            out.push(m);
        }
        out
    };
    // One receiver already fits the pin. Only the missed bore may change.
    let mut mixed=doc.clone();
    mixed["sketches"][1]["strokes"][0]["a"]=json!([20,20]);
    mixed["sketches"][1]["strokes"][0]["b"]=json!([26,20]);
    let pair=frames(mixed.clone()).await;
    assert_eq!(pair[0]["cutCorrection"]["center"],json!([20.,20.]));
    assert!(pair[1]["cutCorrection"].is_null());
    mixed["parts"][2]["fits"][1]["angle"]=json!(45);
    assert_eq!(frames(mixed).await[0]["error"]["code"],"CUT_NO_EFFECT");
    let mut locked=doc.clone();
    let slope=json!({"photo":2,"plane":"YZ","side":"min","essential":true,
        "kind":"inclined","samples":[[0.1,0.2],[0.5,0.1],[0.9,0.0]]});
    assert!(silhouette::Target::locked(&slope,uuid::Uuid::nil()).is_ok());
    locked["parts"][1]["profileLocks"]=json!([slope]);
    assert!(frames(locked).await[..2].iter().all(|m|m["error"]["code"]=="CUT_NO_EFFECT"));
    let mut single=doc.clone();
    single["parts"].as_array_mut().unwrap().remove(1);
    single["parts"][1]["fits"].as_array_mut().unwrap().pop();
    single["cached"]=json!([false,false]);
    single["sketches"].as_array_mut().unwrap().pop();
    let repaired=frames(single.clone()).await;
    assert_eq!(repaired[0]["cutCorrection"]["center"],json!([20.,20.]),"{repaired:?}");
    assert!((repaired[0]["cutCorrection"]["removedMm3"].as_f64().unwrap()-180.*std::f64::consts::PI).abs()<1e-5);
    // Keep the valid auxiliary hole, regardless of sketch order.
    for index in 0..=1 {
        let mut multi=single.clone();
        multi["sketches"][0]["strokes"].as_array_mut().unwrap().insert(1-index,
            json!({"kind":"circle","a":[6,6],"b":[8,6],"width":1,"sides":6,"sweep":90}));
        let result=frames(multi.clone()).await;
        let fix=&result[0]["cutCorrection"];
        assert_eq!(fix["strokeIndex"],index,"{result:?}");
        assert_eq!(fix["center"],json!([20.,20.]));
        assert!((fix["removedMm3"].as_f64().unwrap()-200.*std::f64::consts::PI).abs()<1e-5);
        multi["sketches"][0]["strokes"][1-index]["a"]=json!([6,60]);
        multi["sketches"][0]["strokes"][1-index]["b"]=json!([8,60]);
        assert_eq!(frames(multi).await[0]["error"]["code"],"CUT_NO_EFFECT");
    }
    // Mixed non-circle strokes in the same sketch must not be auto-shifted.
    let mut mixed_strokes=single.clone();
    mixed_strokes["sketches"][0]["strokes"].as_array_mut().unwrap().push(
        json!({"kind":"rect","a":[4,4],"b":[8,8],"width":1,"sides":6,"sweep":90}));
    assert_eq!(frames(mixed_strokes).await[0]["error"]["code"],"CUT_NO_EFFECT");
    // Two parallel pins of compatible radius on the same part are ambiguous.
    let mut two_pins=single.clone();
    two_pins["sketches"].as_array_mut().unwrap().push(json!({"id":"second-pin",
        "plane":{"origin":[0,0,-1],"normal":[0,0,1]},
        "strokes":[{"kind":"circle","a":[30,20],"b":[35,20],"width":1,"sides":6,"sweep":90}]}));
    two_pins["parts"][1]["features"]=json!([{"kind":"fuse","sketch":"second-pin","value":14}]);
    assert_eq!(frames(two_pins).await[0]["error"]["code"],"CUT_NO_EFFECT");
    // Corner fillets on a hinged door leaf span 90° and must not masquerade as a second pin.
    let mut filleted_door=single.clone();
    filleted_door["parts"][1]["shape"]=json!({"kind":"box","length":16,"width":20,"height":8});
    filleted_door["parts"][1]["xyz"]=json!([50,10,0]);
    filleted_door["sketches"].as_array_mut().unwrap().push(json!({"id":"pin-boss",
        "plane":{"origin":[0,0,-1],"normal":[0,0,1]},
        "strokes":[{"kind":"circle","a":[20,20],"b":[25,20],"width":1,"sides":6,"sweep":90}]}));
    filleted_door["sketches"].as_array_mut().unwrap().push(json!({"id":"bridge",
        "plane":{"origin":[0,0,5.2],"normal":[0,0,1]},
        "strokes":[{"kind":"rect","a":[20,17],"b":[52,23],"width":1,"sides":6,"sweep":90}]}));
    filleted_door["parts"][1]["features"]=json!([
        {"kind":"fillet","value":2,"edges":["xmax+ymin|xmax+ymax"]},
        {"kind":"fuse","sketch":"bridge","value":2.8},
        {"kind":"fuse","sketch":"pin-boss","value":14}]);
    let repaired_door=frames(filleted_door).await;
    assert_eq!(repaired_door[0]["cutCorrection"]["center"],json!([20.,20.]),"{repaired_door:?}");
    // Non-XY hinge axis (horizontal pin along X on YZ plane).
    let horizontal=json!({"repair":true,"cached":[false,false],"parts":[
        {"id":"wall","name":"wall","xyz":[0,0,0],"yaw":0,
            "shape":{"kind":"box","length":5,"width":40,"height":40},
            "features":[{"kind":"cut","value":5,"sketch":"yz-bore"}]},
        {"id":"hpin","name":"hpin","xyz":[0,0,0],"yaw":0,"shape":null,
            "features":[{"kind":"extrude","value":10,"sketch":"yz-pin"}],
            "fits":[{"host":"wall","kind":"hinge","feature":1,"sketch":"yz-bore","depth":5,"clearance":1,"angle":30}]}
    ],"sketches":[
        {"id":"yz-bore","plane":{"origin":[0,0,0],"normal":[1,0,0]},
            "strokes":[{"kind":"circle","a":[60,20],"b":[66,20],"width":1,"sides":6,"sweep":90}]},
        {"id":"yz-pin","plane":{"origin":[-2,0,0],"normal":[1,0,0]},
            "strokes":[{"kind":"circle","a":[20,20],"b":[25,20],"width":1,"sides":6,"sweep":90}]}
    ]});
    let horizontal_out=frames(horizontal).await;
    assert_eq!(horizontal_out[0]["cutCorrection"]["center"],json!([20.,20.]),"{horizontal_out:?}");
    let mut ambiguous=single.clone();
    ambiguous["parts"][1]["fits"].as_array_mut().unwrap().push(doc["parts"][2]["fits"][0].clone());
    assert_eq!(frames(ambiguous).await[0]["error"]["code"],"CUT_NO_EFFECT");
    single["parts"][1]["fits"][0]["clearance"]=json!(2);
    assert_eq!(frames(single).await[0]["error"]["code"],"CUT_NO_EFFECT");
    let result=frames(doc.clone()).await;
    for m in &result[..2] {
        assert_eq!(m["cutCorrection"]["method"],"linked","{m}");
        assert_eq!(m["cutCorrection"]["center"],json!([20.,20.]));
    }
    for change in [json!({"bindings":[{"id":"b"}]}),json!({"repair":false})] {
        let mut bad=doc.clone();
        bad.as_object_mut().unwrap().extend(change.as_object().unwrap().clone());
        assert!(frames(bad).await[..2].iter().all(|m|m["error"]["code"]=="CUT_NO_EFFECT"));
    }
    let mut shared=doc.clone();
    shared["parts"][1]["xyz"]=json!([0,0,0]);
    shared["parts"][1]["mount"]=json!({"kind":"free","offset":[0,0,7],"rotation":[0,0,0]});
    shared["parts"][1]["features"][0]["sketch"]=json!("a");
    shared["parts"][2]["fits"][1]["sketch"]=json!("a");
    assert!(frames(shared.clone()).await[..2].iter().all(|m|m["cutCorrection"]["id"]=="a"));
    shared["parts"][1]["mount"]["offset"][0]=json!(2);
    assert!(frames(shared).await[..2].iter().all(|m|m["error"]["code"]=="CUT_NO_EFFECT"));
    let mut rotated=doc.clone();
    rotated["parts"][1]["mount"]=json!({"kind":"free","offset":[45,0,7],"rotation":[0,0,90]});
    let rotated=frames(rotated).await;
    let xy=&rotated[1]["cutCorrection"]["center"];
    assert!((xy[0].as_f64().unwrap()-20.).abs()<1e-6 && (xy[1].as_f64().unwrap()-25.).abs()<1e-6);
    // Different nearest-material vectors still describe the same measured pin.
    let mut unequal=doc.clone();
    unequal["sketches"][1]["strokes"][0]["a"][0]=json!(61);
    unequal["sketches"][1]["strokes"][0]["b"][0]=json!(67);
    assert!(frames(unequal.clone()).await[..2].iter().all(|m|m["cutCorrection"]["center"]==json!([20.,20.])));
    let mut unrelated=unequal;
    let second=unrelated["parts"][2]["fits"].as_array_mut().unwrap().pop().unwrap();
    let mut pin=part("other","Other",27.,6.);
    pin["fits"]=json!([second]);
    unrelated["parts"].as_array_mut().unwrap().push(pin);
    unrelated["cached"]=json!([false,false,false,false]);
    assert!(frames(unrelated).await[..2].iter().all(|m|m["error"]["code"]=="CUT_NO_EFFECT"));
    doc["parts"][2]["fits"][1]["clearance"]=json!(2);
    assert!(frames(doc).await[..2].iter().all(|m|m["error"]["code"]=="CUT_NO_EFFECT"));
}
#[tokio::test]
async fn missed_cut_needs_a_verified_receiver() {
    let mut doc = json!({"repair":true,"parts":[{"id":"body","name":"Bearing","xyz":[0,0,0],"yaw":0,
        "shape":{"kind":"box","length":40,"width":40,"height":5},
        "features":[{"kind":"cut","value":5,"sketch":"hole"}]},
        part("pin","Pin",20.,-2.)],
        "sketches":[{"id":"hole","plane":{"origin":[0,0,9],"normal":[0,0,1]},
        "strokes":[{"kind":"circle","a":[20,20],"b":[26,20],"width":1,"sides":6,"sweep":90}]}]});
    doc["parts"][1]["fits"] = json!([{"host":"body","kind":"clearance","feature":1,"sketch":"hole","depth":5,"clearance":1}]);
    let build = |d: Value| async move {
        build_part(&serde_json::from_value(d).unwrap(), 0)
            .await
            .map(|s| s.meta)
    };
    doc["repair"] = json!(false);
    let error = build(doc.clone()).await.unwrap_err();
    assert_eq!(error["code"], "CUT_NO_EFFECT");
    assert_eq!(error["nearest"]["material"][2], 5.);
    assert_eq!(error["nearest"]["delta"][2], -4.);
    doc["repair"] = json!(true);
    for (z, value, method) in [(9., 5., "shift"), (14., -5., "extend"), (5., 5., "reverse")] {
        doc["sketches"][0]["plane"]["origin"][2] = json!(z);
        doc["parts"][0]["features"][0]["value"] = json!(value);
        let result = build(doc.clone()).await.unwrap();
        assert_eq!(result["cutCorrection"]["method"], method);
        let removed = 180. * std::f64::consts::PI;
        assert!(
            (result["cutCorrection"]["removedMm3"].as_f64().unwrap() - removed).abs() < 1e-5
        );
        assert!((result["volume"].as_f64().unwrap() - 8000. + removed).abs() < 1e-5);
    }
    doc["sketches"][0]["plane"]["origin"][2] = json!(9);
    doc["parts"][1]["xyz"][0] = json!(20.5);
    assert_eq!(
        build(doc.clone()).await.unwrap_err()["code"],
        "CUT_NO_EFFECT"
    );
    doc["parts"][1]["xyz"][0] = json!(20);
    doc["bindings"] = json!([{"id":"hole"}]);
    assert!(build(doc.clone()).await.is_err());
    doc["bindings"] = json!([]);
    let mut shared = doc.clone();
    shared["parts"][0]["features"]
        .as_array_mut()
        .unwrap()
        .push(json!({"kind":"cut","value":-10,"sketch":"hole"}));
    assert!(build(shared).await.is_err());
    let mut damaged = doc.clone();
    damaged["sketches"].as_array_mut().unwrap().push(
        json!({"id":"other","plane":{"origin":[0,0,5],"normal":[0,0,1]},
        "strokes":[{"kind":"circle","a":[26,20],"b":[28,20],"width":1,"sides":6,"sweep":90}]}),
    );
    damaged["parts"][0]["features"]
        .as_array_mut()
        .unwrap()
        .insert(0, json!({"kind":"cut","sketch":"other","value":-5}));
    damaged["parts"][1]["fits"][0]["feature"] = json!(2);
    assert!(build(damaged).await.is_err());
    doc["parts"][1]["fits"] = json!([]);
    assert!(build(doc).await.is_err());
}
#[tokio::test]
async fn integral_hinge_uses_local_clearance_and_checks_travel() {
    let sketch = |id: &str, z: f64, kind: &str, a: [f64; 2], b: [f64; 2]| {
        json!({"id":id,
        "plane":{"origin":[0,0,z],"normal":[0,0,1]},
        "strokes":[{"kind":kind,"a":a,"b":b,"width":1,"sides":6,"sweep":90}]})
    };
    let mut d = json!({"parts":[
        {"id":"base","name":"Body","xyz":[0,0,0],"yaw":0,"features":[
          {"kind":"extrude","value":5,"sketch":"floor"},
          {"kind":"cut","support":"through","value":10,"sketch":"hole"}]},
        {"id":"door","name":"Door","xyz":[0,0,0],"yaw":0,
         "features":[{"kind":"extrude","value":9,"sketch":"pin"},{"kind":"fuse","value":3,"sketch":"leaf"}],
         "fits":[{"host":"base","kind":"contact"},
                 {"host":"base","kind":"hinge","feature":2,"sketch":"hole","depth":5,"clearance":0.3,"angle":90}]}],
        "sketches":[sketch("floor",0.,"rect",[-25.,-25.],[25.,25.]),sketch("hole",0.,"circle",[0.,0.],[3.8,0.]),
        sketch("pin",0.,"circle",[0.,0.],[3.5,0.]),sketch("leaf",5.,"rect",[0.,-2.],[20.,2.])]});
    let verify = |v: Value| async move {
        check(&serde_json::from_value(v).unwrap(), true)
            .await
            .unwrap()
    };
    assert_eq!(verify(d.clone()).await["issues"], json!([]));
    d["parts"][1]["fits"][1]["clearance"] = json!(0.4);
    let r = verify(d.clone()).await;
    assert_eq!(r["issues"][0]["fit"]["index"], 1);
    assert!((r["issues"][0]["fit"]["clearanceMm"].as_f64().unwrap() - 0.3).abs() < 1e-6);
    assert_eq!(r["corrections"], json!([]));
    d["parts"][1]["fits"][1]["clearance"] = json!(0.3);
    d["parts"]
        .as_array_mut()
        .unwrap()
        .push(json!({"id":"stop","name":"Stop","xyz":[9,9,5],"yaw":0,
        "shape":{"kind":"box","length":2,"width":2,"height":3}}));
    let r = verify(d.clone()).await;
    assert_eq!(r["issues"][0]["fit"]["obstacle"], "stop");
    assert!(r["issues"][0]["fit"]["volumeMm3"].as_f64().unwrap() > 0.);
    assert_eq!(list(&r["issues"][0]["fit"]["pointMm"]).len(), 3);
    assert_eq!(r["corrections"][0]["reverseHinges"], true);
    let mut locked = d.clone();
    locked["parts"][1]["fits"]
        .as_array_mut()
        .unwrap()
        .push(json!({
            "host":"base","kind":"latch","feature":2,"sketch":"hole","depth":4
        }));
    let report = verify(locked).await;
    assert_eq!(
        report["issues"][0]["fitErrors"].as_array().unwrap().len(),
        1
    );
    assert_eq!(report["corrections"], json!([]));
    // Two individually valid bearings cannot rotate a rigid plate about parallel, offset axes.
    let mut offset = d.clone();
    offset["sketches"].as_array_mut().unwrap().extend([
        sketch("bore2", 0., "circle", [14., 0.], [17.8, 0.]),
        sketch("pin2", 0., "circle", [14., 0.], [17.5, 0.]),
    ]);
    offset["parts"][0]["features"]
        .as_array_mut()
        .unwrap()
        .push(json!({"kind":"cut","support":"through","value":10,"sketch":"bore2"}));
    offset["parts"][1]["features"]
        .as_array_mut()
        .unwrap()
        .push(json!({"kind":"fuse","value":9,"sketch":"pin2"}));
    offset["parts"][1]["fits"].as_array_mut().unwrap().push(json!({
        "host":"base","kind":"hinge","feature":3,"sketch":"bore2","depth":5,"clearance":0.3,"angle":90
    }));
    let report = verify(offset).await;
    assert_eq!(
        report["issues"][0]["fit"]["reason"], "HINGE_AXIS",
        "{report}"
    );
    assert_eq!(report["corrections"], json!([]));
    let mut two = d.clone();
    let mut upper = two["parts"][0].clone();
    upper["id"] = json!("upper");
    upper["features"][0]["value"] = json!(1);
    upper["features"][0]["sketch"] = json!("top");
    two["sketches"].as_array_mut().unwrap().push(sketch(
        "top",
        8.,
        "rect",
        [-7., -7.],
        [7., 7.],
    ));
    two["parts"].as_array_mut().unwrap().push(upper);
    let mut second = d["parts"][1]["fits"][1].clone();
    second["host"] = json!("upper");
    second["depth"] = json!(1);
    two["parts"][1]["fits"].as_array_mut().unwrap().push(second);
    let checked = inspect(Json(serde_json::from_value(two.clone()).unwrap()))
        .await
        .unwrap()
        .0;
    assert_eq!(
        checked["corrections"][0]["reverseHinges"], true,
        "{checked}"
    );
    assert_eq!(list(&checked["issues"][0]["fitErrors"]).len(),1);
    assert_eq!(checked["issues"][0]["fit"]["hingeIndices"],json!([1,2]));
    assert_eq!(checked["issues"][0]["fit"]["obstacle"],"stop");
    assert!(checked["issues"][0]["fit"]["obstacleFace"].as_u64().unwrap()>0);
    two["parts"][1]["fits"][2]["angle"] = json!(45);
    assert_eq!(
        verify(two).await["issues"][0]["fit"]["reason"],
        "HINGE_AXIS"
    );
    let mut seated=d.clone();
    seated["sketches"][2]["plane"]["origin"][2]=json!(-1);
    seated["sketches"][3]["plane"]["origin"][2]=json!(5.2);
    seated["sketches"].as_array_mut().unwrap().push(sketch("window",0.,"rect",[9.,-1.],[11.,1.]));
    seated["parts"][0]["features"].as_array_mut().unwrap().push(json!({"kind":"cut","value":6,"sketch":"window"}));
    seated["parts"][1]["fits"][0]=json!({"kind":"opening","host":"base","feature":3,"depth":5,"sketch":"window"});
    let paired=inspect(Json(serde_json::from_value(seated).unwrap())).await.unwrap().0;
    assert_eq!(paired["corrections"][0]["reverseHinges"],true,"{paired}");
    assert!((paired["corrections"][0]["hingePosition"][2].as_f64().unwrap()+0.2).abs()<1e-6);
    let mut blocked = d.clone();
    let mut other = blocked["parts"][2].clone();
    other["id"] = json!("other");
    other["xyz"] = json!([9, -11, 5]);
    blocked["parts"].as_array_mut().unwrap().push(other);
    let mut edge=blocked.clone();
    edge["parts"][2]["xyz"]=json!([19.8,2.5,5]);
    edge["parts"][3]["xyz"]=json!([19.8,-4.5,5]);
    let moved=inspect(Json(serde_json::from_value(edge.clone()).unwrap())).await.unwrap().0;
    let fix=&moved["corrections"][0];
    assert_eq!(fix["bores"][0]["id"],"hole","{moved}");
    assert_eq!(fix["bores"][0]["origin"],fix["hingePosition"]);
    edge["bindings"]=json!([{"id":"hole"}]);
    assert_eq!(inspect(Json(serde_json::from_value(edge).unwrap())).await.unwrap().0["corrections"],json!([]));
    let mut shim=blocked.clone();
    shim["parts"][2]["shape"]["height"]=json!(0.02);
    shim["sketches"][2]["plane"]["origin"][2]=json!(-1);
    shim["parts"][1]["features"][0]["value"]=json!(10);
    let adjusted=inspect(Json(serde_json::from_value(shim.clone()).unwrap())).await.unwrap().0;
    let z=adjusted["corrections"][0]["hingePosition"][2].as_f64();
    assert!(z.is_some_and(|v|(v-0.03).abs()<1e-5),"{adjusted}");
    shim["bindings"]=json!([{"id":"door"}]);
    assert_eq!(inspect(Json(serde_json::from_value(shim).unwrap())).await.unwrap().0["corrections"],json!([]));
    let report = verify(blocked).await;
    assert_eq!(report["corrections"], json!([]));
    assert_eq!(report["issues"][0]["fit"]["reverseObstacle"], "other");
    d["parts"][1]["fits"][1]["angle"] = json!(-90);
    assert_eq!(verify(d).await["issues"], json!([]));
}
#[tokio::test]
async fn inclined_receiver_uses_cut_coordinates() {
    let t = std::f64::consts::FRAC_1_SQRT_2;
    let sketch = |id: &str, z: f64, kind: &str, a: f64, b: f64| {
        json!({"id":id,
        "plane":{"origin":[t*z,0,t*z],"normal":[t,0,t]},
        "strokes":[{"kind":kind,"a":[a,a],"b":[b,if kind=="circle"{a}else{b}],"width":1,"sides":6,"sweep":90}]})
    };
    let mut doc = json!({"parts":[
        {"id":"base","name":"Body","xyz":[0,0,0],"yaw":0,"features":[
          {"kind":"extrude","value":5,"sketch":"floor"},
          {"kind":"cut","support":"through","value":10,"sketch":"hole"}]},
        {"id":"insert","name":"Insert","xyz":[0,0,0],"yaw":0,
         "features":[{"kind":"extrude","value":8,"sketch":"insert"}],
         "fits":[{"host":"base","kind":"opening","feature":2,"sketch":"hole","depth":5}]}],
        "sketches":[sketch("floor",0.,"rect",-30.,30.),sketch("hole",0.,"rect",-6.,6.),sketch("insert",5.,"rect",-8.,8.)]});
    let verify = |d: Value| async move {
        check(&serde_json::from_value(d).unwrap(), false)
            .await
            .unwrap()["issues"]
            .clone()
    };
    assert_eq!(verify(doc.clone()).await, json!([]));
    for thickness in [4.0, 3.9999995, 3.999569, 3.995, 3.985] {
        let mut door = doc.clone();
        door["parts"][0]["features"][0]["value"] = json!(thickness);
        door["parts"][1]["fits"][0]["depth"] = json!(4);
        door["sketches"][2] = sketch("insert", thickness, "rect", -8., 8.);
        let issues = verify(door).await;
        if thickness == 3.985 {
            let fit = &issues[0]["fit"];
            assert_eq!(fit["reason"], "DEPTH", "{issues}");
            assert!((fit["engagementMm"].as_f64().unwrap() - thickness).abs() < 1e-6);
        } else {
            assert_eq!(issues, json!([]));
        }
    }
    // Same area and centroid, but one cover has two open edges and the other ten vents.
    let mut sample=doc.clone();
    sample["sketches"][0]=sketch("floor",0.,"rect",-100.,100.);
    sample["sketches"][1]=sketch("hole",0.,"rect",-81.,81.);
    sample["sketches"][2]=sketch("insert",5.,"rect",-90.,90.);
    let area=991.449_f64;
    let mut narrow=sample.clone();
    let half=81.-area/324.;
    narrow["sketches"][2]["strokes"][0]["a"][0]=json!(-half);
    narrow["sketches"][2]["strokes"][0]["b"][0]=json!(half);
    let radius=(area/(10.*std::f64::consts::PI)).sqrt();
    let mut vents=sketch("vents",5.,"circle",0.,radius);
    vents["strokes"]=json!((0..10).map(|k|{
        let x=(k%5) as f64*25.-50.;
        let y=if k<5 {-20.}else{20.};
        json!({"kind":"circle","a":[x,y],"b":[x+radius,y],"width":1,"sides":6,"sweep":90})
    }).collect::<Vec<_>>());
    sample["sketches"].as_array_mut().unwrap().push(vents);
    sample["parts"][1]["features"].as_array_mut().unwrap().push(json!({"kind":"cut","value":8,"sketch":"vents"}));
    for (v,count,edge) in [(sample.clone(),10,false),(narrow.clone(),2,true)]{
        let r=verify(v).await;
        let f=&r[0]["fit"];
        assert!((f["missingAreaMm2"].as_f64().unwrap()-area).abs()<1e-4);
        let regions=list(&f["missingRegions"]);
        assert_eq!(regions.len(),count);
        assert!(regions.iter().all(|r|r["edge"]==edge && list(&r["corners"]).len()==4));
    }
    sample["sketches"][3]["name"]=json!("Lỗ thông gió cửa");
    assert_eq!(verify(sample.clone()).await,json!([]));
    sample["sketches"][2]=narrow["sketches"][2].clone();
    let mixed=verify(sample).await;
    assert_eq!(list(&mixed[0]["fit"]["missingRegions"]).len(),2);
    let mut vented=doc.clone();
    vented["sketches"].as_array_mut().unwrap().push(sketch("vent",5.,"circle",0.,1.));
    vented["parts"][1]["features"].as_array_mut().unwrap().push(
        json!({"kind":"cut","value":8,"sketch":"vent"}));
    let mut recessed = vented.clone();
    recessed["parts"][1]["features"][1]["value"] = json!(4);
    assert_eq!(verify(recessed).await, json!([]));
    let report=verify(vented.clone()).await;
    assert_eq!(report[0]["fit"]["feature"], 2);
    assert_eq!(report[0]["fit"]["host"], "base");
    assert_eq!(report[0]["fit"]["reason"], "COVERAGE");
    let missing=report[0]["fit"]["missingAreaMm2"].as_f64().unwrap();
    assert!((missing-std::f64::consts::PI).abs()<1e-5,"{report}");
    vented["parts"][1]["fits"][0]["ventCuts"]=json!([2]);
    assert_eq!(verify(vented.clone()).await,json!([]));
    let mut group=vented.clone();
    group["sketches"][3]["strokes"].as_array_mut().unwrap().push(
        sketch("vent",5.,"circle",5.,7.)["strokes"][0].clone());
    let mut notch=group.clone();
    notch["sketches"][3]["strokes"].as_array_mut().unwrap().remove(0);
    let notch_area=verify(notch).await[0]["fit"]["missingAreaMm2"].as_f64().unwrap();
    let group_area=verify(group).await[0]["fit"]["missingAreaMm2"].as_f64().unwrap();
    assert!(notch_area>0. && (group_area-notch_area).abs()<1e-5);
    vented["sketches"][3]=sketch("vent",5.,"circle",5.,9.);
    assert_eq!(verify(vented).await[0]["fit"]["reason"],"COVERAGE");
    doc["sketches"][2] = sketch("insert", 5., "rect", -4., 8.);
    assert_eq!(verify(doc.clone()).await[0]["code"], "INVALID_FIT");
    doc["parts"][1]["fits"][0]["kind"] = json!("slot");
    doc["parts"][1]["fits"][0]["clearance"] = json!(0.5);
    doc["sketches"][2] = sketch("insert", -1., "rect", -5., 5.);
    assert_eq!(verify(doc.clone()).await, json!([]));
    let mut missed=doc.clone();
    missed["repair"]=json!(true);
    missed["parts"][0]["features"][0]["value"]=json!(12);
    missed["parts"][0]["features"][1]=json!({"kind":"cut","sketch":"hole","value":2});
    missed["parts"][1]["fits"][0]["kind"]=json!("latch");
    missed["parts"][1]["fits"][0]["depth"]=json!(4);
    missed["sketches"][2]=sketch("insert",8.,"rect",-5.,5.);
    missed["sketches"][1]=sketch("hole",16.965,"rect",4.,16.);
    let repair=|d:Value| async move {
        build_part(&serde_json::from_value(d).unwrap(),0).await.map(|s|s.meta["cutCorrection"].clone())
    };
    let cut=repair(missed.clone()).await.unwrap();
    assert!((cut["value"].as_f64().unwrap()+4.5).abs()<1e-5,"{cut}");
    assert!((cut["removedMm3"].as_f64().unwrap()-648.).abs()<1e-5);
    let mut oval=missed.clone();
    oval["sketches"][1]["strokes"][0]=json!({"kind":"slot","a":[5,10],"b":[15,10],"width":12,"sides":6,"sweep":90});
    let slot=repair(oval).await.unwrap();
    assert!((slot["removedMm3"].as_f64().unwrap()-(120.+36.*std::f64::consts::PI)*4.5).abs()<1e-5);
    let mut chain=missed.clone();
    let corners=[[3,4],[17,4],[18,10],[17,16],[3,16],[2,10],[3,4]];
    chain["sketches"][1]["strokes"]=json!(corners.windows(2).map(|pair|json!({
        "kind":"line","a":pair[0],"b":pair[1],"width":1,"sides":6,"sweep":90
    })).collect::<Vec<_>>());
    assert!((repair(chain).await.unwrap()["removedMm3"].as_f64().unwrap()-810.).abs()<1e-5);
    let mut sliding=missed.clone();
    for (k,z) in [0.,16.965,8.].into_iter().enumerate(){
        sliding["sketches"][k]["plane"]=json!({"origin":[0,0,z],"normal":[0,0,1]});
    }
    sliding["parts"][1]["fits"][0]["slideAxis"]=json!("Z");
    sliding["parts"][1]["fits"][0]["travel"]=json!(4);
    assert!(repair(sliding.clone()).await.is_ok());
    sliding["parts"][1]["fits"][0]["travel"]=json!(-4);
    assert_eq!(repair(sliding).await.unwrap_err()["code"],"CUT_NO_EFFECT");
    let mut locked=missed.clone();
    locked["parts"][0]["profileLocks"]=json!([{"photo":2,"plane":"YZ","side":"min","essential":true,
        "kind":"inclined","samples":[[0.1,0.2],[0.5,0.1],[0.9,0.0]]}]);
    assert_eq!(repair(locked).await.unwrap_err()["code"],"CUT_NO_EFFECT");
    let mut ambiguous=missed.clone();
    ambiguous["parts"][1]["features"][0]["value"]=json!(20);
    ambiguous["sketches"][2]=sketch("insert",-2.,"rect",-5.,5.);
    assert_eq!(repair(ambiguous).await.unwrap_err()["code"],"CUT_NO_EFFECT");
    missed["bindings"]=json!([{"id":"hole"}]);
    assert_eq!(repair(missed).await.unwrap_err()["code"],"CUT_NO_EFFECT");
    doc["parts"][1]["fits"][0]["kind"] = json!("through");
    doc["sketches"][1] = sketch("hole", 0., "circle", 0., 6.);
    doc["sketches"][2] = sketch("insert", -1., "circle", 0., 5.);
    assert_eq!(verify(doc.clone()).await, json!([]));
    let mut missed = doc.clone();
    missed["repair"] = json!(true);
    missed["parts"][0]["features"][1] = json!({"kind":"cut","value":5,"sketch":"hole"});
    missed["parts"][1]["fits"][0]["kind"] = json!("clearance");
    missed["sketches"][1] = sketch("hole", 9., "circle", 0., 6.);
    let repaired = build_part(&serde_json::from_value(missed).unwrap(), 0)
        .await
        .unwrap();
    assert_eq!(repaired.meta["cutCorrection"]["method"], "shift");
    for k in [0, 2] {
        assert!(
            (repaired.meta["cutCorrection"]["origin"][k]
                .as_f64()
                .unwrap()
                - 5. * t)
                .abs()
                < 1e-6
        );
    }
    doc["parts"][1]["xyz"] = json!([0, 0.3, 0]);
    assert_eq!(verify(doc.clone()).await[0]["code"], "INVALID_FIT");
    doc["parts"][1]["xyz"] = json!([0, 0, 0]);
    doc["sketches"][1]["strokes"]
        .as_array_mut()
        .unwrap()
        .push(sketch("other", 0., "circle", 15., 17.)["strokes"][0].clone());
    // Multi-circle bore cut with one matching pin and one unrelated auxiliary circle is verified.
    assert_eq!(verify(doc.clone()).await, json!([]));
    // Two matching pins in the same multi-hole cut are ambiguous and stay UNVERIFIED_FIT.
    let mut ambiguous_inclined = doc.clone();
    let bridge = sketch("bridge", -2., "rect", -1., 16.);
    let pin2 = sketch("pin2", -1., "circle", 15., 16.);
    ambiguous_inclined["sketches"].as_array_mut().unwrap().extend([bridge, pin2]);
    ambiguous_inclined["parts"][1]["features"].as_array_mut().unwrap().extend([
        json!({"kind":"fuse","sketch":"bridge","value":1.5}),
        json!({"kind":"fuse","sketch":"pin2","value":8}),
    ]);
    assert_eq!(verify(ambiguous_inclined).await[0]["code"], "UNVERIFIED_FIT");
    // Mixed non-circle strokes in the same cut also stay UNVERIFIED_FIT.
    let mut mixed_inclined = doc.clone();
    mixed_inclined["sketches"][1]["strokes"]
        .as_array_mut()
        .unwrap()
        .push(json!({"kind":"rect","a":[10,10],"b":[13,13],"width":1,"sides":6,"sweep":90}));
    assert_eq!(verify(mixed_inclined).await[0]["code"], "UNVERIFIED_FIT");
    doc["parts"][1]["fits"][0]["feature"] = json!(1);
    assert_eq!(verify(doc).await[0]["code"], "INVALID_FIT");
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
    let mut slider=doc.clone();
    slider["parts"][1]["fits"][0]["kind"]=json!("latch");
    slider["parts"][1]["fits"][0]["slideAxis"]=json!("X");
    slider["parts"][1]["fits"][0]["travel"]=json!(-0.5);
    assert_eq!(verify(slider.clone()).await,json!([]));
    let mut short=slider.clone();
    short["parts"][0]["features"][0]["value"]=json!(8);
    short["parts"][1]["xyz"][2]=json!(-5);
    short["parts"][1]["fits"][0]["depth"]=json!(7);
    short["parts"][1]["fits"][0]["slideAxis"]=json!("Z");
    short["parts"][1]["fits"][0]["travel"]=json!(-2);
    let report=inspect(Json(serde_json::from_value(short.clone()).unwrap())).await.unwrap().0;
    assert_eq!(report["corrections"][0]["latchPosition"][2],-3.,"{report}");
    // Pin starts against the floor of a blind guide, just outside the receiver.
    let mut combined = short.clone();
    combined["parts"][1]["xyz"][2]=json!(-10);
    combined["parts"][1]["fits"][0]["depth"]=json!(5);
    combined["parts"][1]["fits"][0]["travel"]=json!(-5);
    combined["parts"][1]["fits"][0]["clearance"]=json!(0);
    let mut guide=combined["parts"][0].clone();
    guide["id"]=json!("guide");
    guide["xyz"][2]=json!(-11);
    guide["features"][0]["value"]=json!(11);
    guide["features"][1]=json!({"kind":"cut","sketch":"pocket","value":12});
    let mut pocket=combined["sketches"][0].clone();
    pocket["id"]=json!("pocket");
    pocket["plane"]["origin"][2]=json!(1);
    combined["sketches"].as_array_mut().unwrap().push(pocket);
    combined["parts"].as_array_mut().unwrap().push(guide);
    combined["parts"][1]["fits"].as_array_mut().unwrap().push(json!({
        "host":"guide","kind":"slot","feature":2,"sketch":"pocket","depth":2,"clearance":0.5}));
    let before=verify(combined.clone()).await;
    for reason in ["NO_ENTRY","CLEARANCE"] {
        assert!(list(&before[0]["fitErrors"]).iter().any(|e|e["reason"]==reason),"{before}");
    }
    let report=inspect(Json(serde_json::from_value(combined.clone()).unwrap())).await.unwrap().0;
    assert_eq!(report["corrections"][0]["latchPosition"][2],-5.,"{report}");
    combined["parts"][1]["xyz"][2]=json!(-5);
    assert_eq!(verify(combined).await,json!([]));
    short["bindings"]=json!([{"id":"pin"}]);
    assert!(list(&inspect(Json(serde_json::from_value(short).unwrap())).await.unwrap().0["corrections"]).is_empty());
    slider["parts"][1]["fits"][0]["travel"]=json!(0.4);
    let tight=verify(slider.clone()).await;
    assert_eq!(tight[0]["fit"]["reason"],"CLEARANCE","{tight}");
    assert_eq!(tight[0]["fit"]["travelMm"],0.4);
    slider["parts"][1]["fits"][0]["clearance"]=json!(0);
    slider["parts"][1]["fits"][0]["travel"]=json!(1.);
    let hit=verify(slider).await;
    assert_eq!(hit[0]["fit"]["reason"],"SLIDE","{hit}");
    assert_eq!(hit[0]["fit"]["travelMm"],1.);
    doc["parts"][1]["fits"][0]["depth"] = json!(6);
    assert_eq!(verify(doc.clone()).await[0]["code"], "INVALID_FIT");
    doc["parts"][1]["fits"][0] =
        json!({"host":"body","kind":"opening","feature":2,"sketch":"hole","depth":5});
    doc["parts"][1]["shape"] = json!({"kind":"box","length":16,"width":16,"height":2});
    doc["parts"][1]["xyz"] = json!([12, 12, 5.35]);
    assert_eq!(verify(doc.clone()).await[0]["fit"]["reason"],"CONTACT");
    doc["parts"][1]["fits"][0]["clearance"]=json!(0.35);
    assert_eq!(verify(doc.clone()).await,json!([]));
    doc["parts"][1]["fits"][0]["clearance"]=json!(0);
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
    let mut protected=doc.clone();
    protected["parts"][0]["profileLocks"]=json!([{"photo":1,"kind":"inclined","plane":"YZ",
        "side":"min","essential":true,"samples":[[0.1,0.2],[0.5,0.1],[0.9,0.0]]}]);
    assert_eq!(analyze(protected).await["corrections"],json!([]));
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
#[tokio::test]
async fn inclined_hinge_rounding_and_local_latch_clearance() {
    let verify = |d: Value| async move {
        check(&serde_json::from_value(d).unwrap(), false)
            .await
            .unwrap()["issues"]
            .clone()
    };
    // 1. Sub-2-micron inclined-plane rounding on a nominally sized hinge bore passes,
    // while larger eccentricity, undersized bores, or >1% of small clearances still fail.
    let mut hinge = json!({"parts":[
        {"id":"body","name":"Body","xyz":[0,0,0],"yaw":0,"features":[
            {"kind":"extrude","value":10,"sketch":"floor"},
            {"kind":"cut","support":"through","value":10,"sketch":"bore"}]},
        {"id":"pin","name":"Pin","xyz":[20.00014,20,-1],"yaw":0,
            "shape":{"kind":"cylinder","radius":1.0,"height":12},
            "fits":[{"host":"body","kind":"hinge","feature":2,"sketch":"bore","depth":9,"clearance":0.3,"angle":90}]}],
        "sketches":[
            {"id":"floor","plane":{"origin":[0,0,0],"normal":[0,0,1]},
                "strokes":[{"kind":"rect","a":[0,0],"b":[100,50],"width":1,"sides":6,"sweep":90}]},
            {"id":"bore","plane":{"origin":[0,0,0],"normal":[0,0,1]},
                "strokes":[{"kind":"circle","a":[20,20],"b":[21.3,20],"width":1,"sides":6,"sweep":90}]}]});
    assert_eq!(verify(hinge.clone()).await, json!([]));
    hinge["parts"][1]["xyz"][0] = json!(20.001);
    assert_eq!(verify(hinge.clone()).await, json!([]));
    hinge["parts"][1]["xyz"][0] = json!(20.005);
    assert_eq!(verify(hinge.clone()).await[0]["fit"]["reason"], "PIN");
    let mut undersized = hinge.clone();
    undersized["parts"][1]["xyz"][0] = json!(20.0);
    undersized["sketches"][1]["strokes"][0]["b"] = json!([21.299, 20]);
    assert_eq!(verify(undersized).await[0]["fit"]["reason"], "PIN");
    let mut tiny = hinge.clone();
    tiny["parts"][1]["xyz"][0] = json!(20.001);
    tiny["parts"][1]["fits"][0]["clearance"] = json!(0.05);
    tiny["sketches"][1]["strokes"][0]["b"] = json!([21.05, 20]);
    assert_eq!(verify(tiny).await[0]["fit"]["reason"], "PIN");

    // 2. A door touching the box at its frame measures static latch clearance locally inside the pocket.
    let latch = json!({"parts":[
        {"id":"body","name":"Body","xyz":[0,0,0],"yaw":0,"features":[
            {"kind":"extrude","value":12,"sketch":"floor"},
            {"kind":"cut","support":"through","value":12,"sketch":"opening"},
            {"kind":"cut","value":-8,"sketch":"pocket"}]},
        {"id":"door","name":"Door","xyz":[0,0,0],"yaw":0,"features":[
            {"kind":"extrude","value":3,"sketch":"plate"},
            {"kind":"fuse","value":-6,"sketch":"tab"}],
            "fits":[
                {"host":"body","kind":"opening","feature":2,"sketch":"opening","depth":12},
                {"host":"body","kind":"latch","feature":3,"sketch":"pocket","depth":4,"clearance":1.5}]}],
        "sketches":[
            {"id":"floor","plane":{"origin":[0,0,0],"normal":[0,0,1]},
                "strokes":[{"kind":"rect","a":[0,0],"b":[100,50],"width":1,"sides":6,"sweep":90}]},
            {"id":"opening","plane":{"origin":[0,0,0],"normal":[0,0,1]},
                "strokes":[{"kind":"rect","a":[10,10],"b":[40,40],"width":1,"sides":6,"sweep":90}]},
            {"id":"pocket","plane":{"origin":[0,0,12],"normal":[0,0,1]},
                "strokes":[{"kind":"rect","a":[60,15],"b":[80,35],"width":1,"sides":6,"sweep":90}]},
            {"id":"plate","plane":{"origin":[0,0,12],"normal":[0,0,1]},
                "strokes":[{"kind":"rect","a":[5,5],"b":[90,45],"width":1,"sides":6,"sweep":90}]},
            {"id":"tab","plane":{"origin":[0,0,12],"normal":[0,0,1]},
                "strokes":[{"kind":"rect","a":[62,17],"b":[78,33],"width":1,"sides":6,"sweep":90}]}]});
    assert_eq!(verify(latch.clone()).await, json!([]));
    let mut shallow_floor = latch.clone();
    shallow_floor["parts"][1]["features"][1]["value"] = json!(-7.5);
    let floor_hit = verify(shallow_floor).await;
    assert_eq!(floor_hit[0]["fit"]["reason"], "CLEARANCE");
    assert!((floor_hit[0]["fit"]["gapMm"].as_f64().unwrap() - 0.5).abs() < 1e-4, "{floor_hit}");
    let mut wall_touch = latch.clone();
    wall_touch["sketches"][4]["strokes"][0]["a"] = json!([60, 17]);
    let wall_hit = verify(wall_touch).await;
    assert_eq!(wall_hit[0]["fit"]["reason"], "CLEARANCE");
    assert!(wall_hit[0]["fit"]["gapMm"].as_f64().unwrap() < 1e-4, "{wall_hit}");
    let mut missed = latch.clone();
    missed["parts"][1]["features"][1]["value"] = json!(2);
    assert_eq!(verify(missed).await[0]["fit"]["reason"], "NO_ENTRY");
    // Static latch depth & local clearance tolerate <= min(0.01 mm, 0.5%) rounding,
    // while rejecting real shortfalls beyond that bound.
    for depth_val in [-3.999087, -3.995, -3.985] {
        let mut rounded = latch.clone();
        rounded["parts"][1]["features"][1]["value"] = json!(depth_val);
        let issues = verify(rounded).await;
        if depth_val == -3.985 {
            assert_eq!(issues[0]["fit"]["reason"], "DEPTH", "{issues}");
        } else {
            assert_eq!(issues, json!([]));
        }
    }
    for tab_depth in [-6.505, -6.52] {
        let mut rounded_gap = latch.clone();
        rounded_gap["parts"][1]["features"][1]["value"] = json!(tab_depth);
        let issues = verify(rounded_gap).await;
        if tab_depth == -6.52 {
            assert_eq!(issues[0]["fit"]["reason"], "CLEARANCE", "{issues}");
        } else {
            assert_eq!(issues, json!([]));
        }
    }
}
#[tokio::test]
async fn inclined_latched_door_repairs_travel_along_opening_plane() {
    // Inclined 36.87-deg face (normal [0, -0.6, 0.8], tangent [0, 0.8, 0.6], hinge axis +X).
    // Hinge axis sits at the lower door edge (v=-24, w=6.0) so opening +45 deg swings the
    // outer lower corner (w=7) back ~0.71 mm into a lip at v=-24.4; sliding +0.5 mm along
    // +tangent clears travel while keeping the door flush on the inclined wall and keeping latch clearance.
    let pt = |v: f64, w: f64| [0.8 * v - 0.6 * w, 0.6 * v + 0.8 * w];
    let [py, pz] = pt(-24., 6.0);
    let inclined = |id: &str, w: f64, a: [f64; 2], b: [f64; 2]| {
        json!({
            "id": id,
            "plane": {"origin": [0., -0.6 * w, 0.8 * w], "normal": [0., -0.6, 0.8]},
            "strokes": [{"kind": "rect", "a": a, "b": b, "width": 1, "sides": 6, "sweep": 90}]
        })
    };
    let doc = json!({
        "parts": [
            {
                "id": "body", "name": "Housing", "xyz": [0, 0, 0], "yaw": 0,
                "features": [
                    {"kind": "extrude", "value": 4, "sketch": "wall"},
                    {"kind": "cut", "support": "through", "value": 10, "sketch": "opening"},
                    {"kind": "cut", "support": "through", "value": 10, "sketch": "pocket"},
                    {"kind": "fuse", "value": 6, "sketch": "ear"},
                    {"kind": "cut", "value": 8, "sketch": "bore"},
                    {"kind": "fuse", "value": 3, "sketch": "lip"}
                ]
            },
            {
                "id": "door", "name": "Door", "xyz": [0, 0, 0], "yaw": 0,
                "features": [
                    {"kind": "extrude", "value": 3, "sketch": "panel"},
                    {"kind": "fuse", "value": -4, "sketch": "tab"},
                    {"kind": "fuse", "value": 11, "sketch": "pin"}
                ],
                "fits": [
                    {"host": "body", "kind": "opening", "feature": 2, "sketch": "opening", "depth": 4},
                    {"host": "body", "kind": "latch", "feature": 3, "sketch": "pocket", "depth": 4, "clearance": 1.0},
                    {"host": "body", "kind": "hinge", "feature": 5, "sketch": "bore", "depth": 5, "clearance": 0.3, "angle": 45}
                ]
            }
        ],
        "sketches": [
            inclined("wall", 0., [-40., -30.], [40., 30.]),
            inclined("opening", 0., [-16., -14.], [16., 8.]),
            inclined("pocket", 0., [-8., 12.], [8., 22.]),
            inclined("ear", 4., [-36., -28.], [-30., -18.]),
            {
                "id": "bore",
                "plane": {"origin": [-37., 0., 0.], "normal": [1., 0., 0.]},
                "strokes": [{"kind": "circle", "a": [py, pz], "b": [py + 1.8, pz], "width": 1, "sides": 6, "sweep": 90}]
            },
            inclined("lip", 4., [-22., -28.], [22., -24.4]),
            inclined("panel", 4., [-26., -24.], [26., 22.]),
            inclined("tab", 4., [-6., 14.], [6., 20.]),
            {
                "id": "pin",
                "plane": {"origin": [-36.5, 0., 0.], "normal": [1., 0., 0.]},
                "strokes": [{"kind": "circle", "a": [py, pz], "b": [py + 1.5, pz], "width": 1, "sides": 6, "sweep": 90}]
            }
        ]
    });
    let before = check(&serde_json::from_value(doc.clone()).unwrap(), false)
        .await
        .unwrap();
    assert_eq!(before["issues"][0]["fit"]["reason"], "TRAVEL", "{before}");
    assert!(before["issues"][0]["fit"].get("reverseShift").is_some(), "{before}");

    let report = inspect(Json(serde_json::from_value(doc.clone()).unwrap()))
        .await
        .unwrap()
        .0;
    let fix = &report["corrections"][0];
    assert_eq!(fix["partId"], "door", "{report}");
    assert_eq!(fix["reverseHinges"], false, "{report}");
    assert_eq!(fix["bores"][0]["id"], "bore", "{report}");

    let mut fixed = doc.clone();
    fixed["parts"][1]["xyz"] = fix["hingePosition"].clone();
    fixed["sketches"][4]["plane"]["origin"] = fix["bores"][0]["origin"].clone();
    let after = check(&serde_json::from_value(fixed).unwrap(), false)
        .await
        .unwrap();
    assert_eq!(after["issues"], json!([]), "{after}");
}
#[tokio::test]
async fn inclined_door_hinge_arm_reports_colliding_steps_and_endpoint_volume() {
    let poly = |pts: &[[f64; 2]]| -> Vec<Value> {
        pts.iter()
            .enumerate()
            .map(|(k, a)| {
                let b = pts[(k + 1) % pts.len()];
                json!({"kind": "line", "a": a, "b": b, "width": 1, "sides": 6, "sweep": 90})
            })
            .collect()
    };
    let colliding_arm = poly(&[
        [40., 125.],
        [49., 125.],
        [55., 135.],
        [59.5, 135.],
        [59.5, 129.8],
        [35.2, 118.6],
    ]);
    let clear_arm = poly(&[
        [35.2, 118.6],
        [55.5, 118.6],
        [59.5, 129.8],
        [59.5, 135.],
        [55., 135.],
        [54.5, 120.8],
        [36.8, 120.8],
    ]);
    let doc = json!({
        "parts": [
            {
                "id": "housing", "name": "Housing", "xyz": [0, 0, 0], "yaw": 0,
                "features": [
                    {"kind": "extrude", "value": 100, "sketch": "outer"},
                    {"kind": "cut", "value": 94, "sketch": "cavity"},
                    {"kind": "cut", "value": -6, "sketch": "opening"},
                    {"kind": "cut", "value": 5, "sketch": "bore_l"},
                    {"kind": "cut", "value": 5, "sketch": "bore_r"}
                ]
            },
            {
                "id": "door", "name": "FrontDoor", "xyz": [0, 0, 0], "yaw": 0,
                "features": [
                    {"kind": "extrude", "value": 3.5, "sketch": "panel"},
                    {"kind": "fuse", "value": 4, "sketch": "arm_l"},
                    {"kind": "fuse", "value": 4, "sketch": "arm_r"},
                    {"kind": "fuse", "value": 16, "sketch": "pin_l"},
                    {"kind": "fuse", "value": 16, "sketch": "pin_r"}
                ],
                "fits": [
                    {"host": "housing", "kind": "opening", "feature": 3, "sketch": "opening", "depth": 3},
                    {"host": "housing", "kind": "hinge", "feature": 4, "sketch": "bore_l", "depth": 3, "clearance": 0.3, "angle": -45},
                    {"host": "housing", "kind": "hinge", "feature": 5, "sketch": "bore_r", "depth": 3, "clearance": 0.3, "angle": -45}
                ]
            }
        ],
        "sketches": [
            {"id": "outer", "plane": {"origin": [0, 0, 0], "normal": [1, 0, 0]}, "strokes": poly(&[[0., 0.], [120., 0.], [120., 150.], [60., 150.], [0., 70.]])},
            {"id": "cavity", "plane": {"origin": [3, 0, 0], "normal": [1, 0, 0]}, "strokes": poly(&[[3., 4.], [115., 4.], [115., 152.], [63.75, 152.], [63.75, 150.], [3., 69.]])},
            {"id": "opening", "plane": {"origin": [0, -0.8, 70.6], "normal": [0, -0.8, 0.6]}, "strokes": [{"kind": "rect", "a": [10, 16], "b": [90, 74], "width": 1, "sides": 6, "sweep": 90}]},
            {"id": "bore_l", "plane": {"origin": [-1, 0, 0], "normal": [1, 0, 0]}, "strokes": [{"kind": "circle", "a": [56.8, 132.4], "b": [60.1, 132.4], "width": 1, "sides": 6, "sweep": 90}]},
            {"id": "bore_r", "plane": {"origin": [96, 0, 0], "normal": [1, 0, 0]}, "strokes": [{"kind": "circle", "a": [56.8, 132.4], "b": [60.1, 132.4], "width": 1, "sides": 6, "sweep": 90}]},
            {"id": "panel", "plane": {"origin": [0, 0, 70], "normal": [0, -0.8, 0.6]}, "strokes": [{"kind": "rect", "a": [6, 6], "b": [94, 78], "width": 1, "sides": 6, "sweep": 90}]},
            {"id": "arm_l", "plane": {"origin": [13, 0, 0], "normal": [1, 0, 0]}, "strokes": colliding_arm},
            {"id": "arm_r", "plane": {"origin": [83, 0, 0], "normal": [1, 0, 0]}, "strokes": colliding_arm},
            {"id": "pin_l", "plane": {"origin": [0, 0, 0], "normal": [1, 0, 0]}, "strokes": [{"kind": "circle", "a": [56.8, 132.4], "b": [59.8, 132.4], "width": 1, "sides": 6, "sweep": 90}]},
            {"id": "pin_r", "plane": {"origin": [84, 0, 0], "normal": [1, 0, 0]}, "strokes": [{"kind": "circle", "a": [56.8, 132.4], "b": [59.8, 132.4], "width": 1, "sides": 6, "sweep": 90}]}
        ]
    });
    let report = inspect(Json(serde_json::from_value(doc.clone()).unwrap()))
        .await
        .unwrap()
        .0;
    let fit = &report["issues"][0]["fit"];
    assert_eq!(fit["reason"], "TRAVEL", "{report}");
    assert_eq!(fit["angle"], json!(-15.0), "{report}");
    assert_eq!(fit["movingSteps"], json!([2, 3]), "{report}");
    assert!(
        fit["endpointVolumeMm3"].as_f64().unwrap_or(0.) > fit["volumeMm3"].as_f64().unwrap_or(0.) * 10.,
        "{report}"
    );
    assert_eq!(report["corrections"], json!([]), "{report}");

    let mut repaired = doc.clone();
    repaired["sketches"][6]["strokes"] = json!(clear_arm);
    repaired["sketches"][7]["strokes"] = json!(clear_arm);
    let after = check(&serde_json::from_value(repaired).unwrap(), false)
        .await
        .unwrap();
    assert_eq!(after["issues"], json!([]), "{after}");
}

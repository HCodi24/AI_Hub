use super::*;

#[tokio::test]
async fn primitive_rejects_bad_inputs_before_occt() {
    use axum::response::IntoResponse;
    use serde_json::{json, Value};
    let sketch = json!({"plane":{"origin":[0,0,0],"normal":[0,0,1]},
        "strokes":[{"kind":"rect","a":[0,0],"b":[10,10],"sides":6,"width":1,"sweep":90}]});
    let base = json!({"kind":"extrude","value":5,"sketch":sketch});
    let mut side = sketch.clone();
    side["plane"]["normal"] = json!([0,1,0]);
    let mut bad_plane = base.clone();
    bad_plane["sketch"]["plane"]["normal"] = json!([0,0,0]);
    let mut flat = base.clone();
    flat["sketch"]["strokes"][0]["b"] = json!([0,10]);
    let mut line = flat.clone();
    line["sketch"]["strokes"][0]["kind"] = json!("line");
    line["sketch"]["strokes"][0]["b"] = json!([0,0]);
    for (features, code, step, stroke) in [
        (json!([bad_plane]), "INVALID_PLANE", 1, 0),
        (json!([flat]), "ZERO_LENGTH", 1, 1),
        (json!([line]), "ZERO_LENGTH", 1, 1),
        (json!([{"kind":"extrude","value":5}]), "MISSING_SKETCH", 1, 0),
        (json!([{"kind":"extrude","value":0,"sketch":sketch}]), "INVALID_VALUE", 1, 0),
        (json!([base,base]), "INVALID_OPERATION", 2, 0),
        (json!([base,{"kind":"cut","value":5,"support":"end","sketch":side}]), "INVALID_SUPPORT", 2, 0),
        (json!([base,{"kind":"fuse","value":5,"support":"through","sketch":sketch}]), "INVALID_SUPPORT", 2, 0),
        (json!([base,{"kind":"fillet","value":0}]), "INVALID_RADIUS", 2, 0),
        (json!([base,{"kind":"fillet","value":1,"edges":["xmin","xmax"]}]), "INVALID_EDGE_SELECTION", 2, 0),
    ] {
        let req = serde_json::from_value(json!({"features":features})).unwrap();
        let response = create(axum::Json(req)).await.unwrap().into_response();
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(response.headers()["x-failed-feature"], step.to_string());
        let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
        let detail: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(detail["source"], "validation");
        assert_eq!(detail["code"], code);
        assert_eq!(detail["stroke"], stroke);
    }
}

#[cfg(feature = "native-step")]
#[tokio::test]
async fn repair_candidates_preserve_geometry_and_require_a_valid_rebuild() {
    use axum::response::IntoResponse;
    use serde_json::{json, Value};
    let line = |a: [f64; 2], b: [f64; 2]| {
        json!({"kind":"line","a":a,"b":b,"width":1,"sides":6,"sweep":90})
    };
    let profile = |gap: f64| json!({
        "plane":{"origin":[0,0,0],"normal":[0,0,1]},
        "strokes":[line([0.,0.],[20.,0.]),line([20.,0.],[20.,10.]),
            line([20.,10.],[0.,10.]),line([0.,10.],[0.,gap]),
            {"kind":"circle","a":[5,5],"b":[7,5],"width":1,"sides":6,"sweep":90}]
    });
    let request = |s: &Value| serde_json::from_value::<Request>(
        json!({"features":[{"kind":"extrude","value":5,"sketch":s}]})
    ).unwrap();
    async fn rejection(req: Request) -> Value {
        let response = create(axum::Json(req)).await.unwrap().into_response();
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        serde_json::from_slice(&axum::body::to_bytes(response.into_body(), 512*1024).await.unwrap()).unwrap()
    }
    let reference = run(request(&profile(0.)).program().unwrap()).await.unwrap().2;
    assert!((reference[6] - (200. - 4.*std::f64::consts::PI)*5.).abs() < 1e-6);
    for gap in [5e-7, 1e-6, 1.01e-6] {
        let mut s = profile(gap);
        let detail = rejection(request(&s)).await;
        let repair = &detail["repair"];
        if gap > 1e-6 {
            assert!(repair.is_null());
            continue;
        }
        assert_eq!(repair["joined"], 1);
        assert_eq!(repair["maxShiftMm"], gap);
        s["strokes"] = repair["strokes"].clone();
        let req = request(&s);
        assert!(req.features[0].repair_profile().is_none());
        let measured = run(req.program().unwrap()).await.unwrap().2;
        for (actual,expected) in measured.iter().zip(reference) {
            assert!((actual-expected).abs() < 1e-6);
        }
    }
    let mut shuffled = profile(0.);
    let strokes = shuffled["strokes"].as_array_mut().unwrap();
    strokes.swap(1,2);
    strokes.insert(1,line([20.,0.],[0.,0.]));
    let repair = rejection(request(&shuffled)).await["repair"].clone();
    assert_eq!(repair["removed"], 1);
    shuffled["strokes"] = repair["strokes"].clone();
    assert_eq!(run(request(&shuffled).program().unwrap()).await.unwrap().2,reference);
    let mut protected = profile(5e-7);
    protected["constraints"] = json!([{"kind":"horizontal","i":0}]);
    assert!(rejection(request(&protected)).await.get("repair").is_none());
    let mut ambiguous = profile(5e-7);
    ambiguous["strokes"].as_array_mut().unwrap().push(line([0.,0.],[3.,3.]));
    assert!(request(&ambiguous).features[0].repair_profile().is_none());
    let mut outside = profile(5e-7);
    outside["strokes"][4]["a"] = json!([30,5]);
    outside["strokes"][4]["b"] = json!([32,5]);
    assert!(request(&outside).features[0].repair_profile().is_none());
    let mut changed_bounds = profile(5e-7);
    changed_bounds["strokes"][3]["b"] = json!([-0.0000005,0]);
    assert!(request(&changed_bounds).features[0].repair_profile().is_none());
    let mut gap = profile(5e-7);
    gap["strokes"][4]["kind"] = json!("slot");
    assert!(request(&gap).features[0].repair_profile().is_none());
    let sweep: Request = serde_json::from_value(json!({"features":[{
        "kind":"sweep","value":0,"sketch":profile(0.),"second":profile(5e-7)
    }]})).unwrap();
    assert!(sweep.features[0].repair_profile().is_none());
    let mut clockwise = profile(0.);
    let strokes = clockwise["strokes"].as_array_mut().unwrap();
    strokes[..4].reverse();
    for edge in &mut strokes[..4] {
        let start = edge["a"].clone();
        edge["a"] = edge["b"].clone();
        edge["b"] = start;
    }
    strokes.swap(1,2);
    let sorted = rejection(request(&clockwise)).await;
    clockwise["strokes"] = sorted["repair"]["strokes"].clone();
    assert_eq!(clockwise["strokes"][0]["a"], json!([0.,0.]));
    assert_eq!(clockwise["strokes"][0]["b"], json!([20.,0.]));
    assert!(request(&clockwise).features[0].repair_profile().is_none());
    let mut crossing = profile(0.);
    crossing["strokes"] = json!([line([0.,0.],[8.,8.]),line([0.,8.],[10.,0.]),
        line([8.,8.],[0.,8.]),line([10.,0.],[0.,0.])]);
    let candidate = rejection(request(&crossing)).await;
    crossing["strokes"] = candidate["repair"]["strokes"].clone();
    assert_eq!(rejection(request(&crossing)).await["code"],"SELF_INTERSECTION");
}

#[cfg(feature = "native-step")]
#[tokio::test]
async fn preflight_checks_contours_and_edge_targets() {
    use serde_json::{json, Value};
    let stroke = |kind: &str, a: [i32;2], b: [i32;2]| {
        json!({"kind":kind,"a":a,"b":b,"sides":6,"width":1,"sweep":180})
    };
    let line = |a,b| stroke("line",a,b);
    let sketch = |strokes: Value| json!({"plane":{"origin":[0,0,0],"normal":[0,0,1]},"strokes":strokes});
    let extrude = |strokes: Value| json!({"kind":"extrude","value":5,"sketch":sketch(strokes)});
    let plate = extrude(json!([stroke("rect",[0,0],[20,20])]));
    let pair = extrude(json!([stroke("rect",[0,0],[20,20]),stroke("rect",[40,0],[60,20])]));
    let circle = stroke("circle",[5,5],[7,5]);
    let disk = extrude(json!([circle]));
    let arc = stroke("arc",[0,0],[10,0]);
    let arch = |y| extrude(json!([arc,line([-10,0],[-5,y]),line([-5,y],[5,y]),line([5,y],[10,0])]));
    let cut = |x| json!({"kind":"cut","value":5,"support":"fixed",
        "sketch":sketch(json!([circle,stroke("circle",[x,5],[x+2,5])]))});
    let edge = json!({"kind":"fillet","value":1,"edges":["xmin","ymin"]});
    let placed:Request=serde_json::from_value(json!({"features":[plate],
        "placement":{"xyz":[160,342,5],"yaw":0}})).unwrap();
    let (_,_,bounds)=run(placed.program().unwrap()).await.unwrap();
    assert_eq!(&bounds[..3], &[160.,342.,5.]);
    async fn check(features: Value) -> Result<(), &'static str> {
        let req: Request = serde_json::from_value(json!({"features":features})).unwrap();
        run(req.program().unwrap()).await.map(|_| ()).map_err(|(_,e)|e.code)
    }
    for (features, code) in [
        (json!([extrude(json!([line([0,0],[5,0]),line([5,0],[0,0])]))]), "DUPLICATE_EDGE"),
        (json!([extrude(json!([line([0,0],[10,10]),line([10,10],[0,10]),line([0,10],[10,0]),line([10,0],[0,0])]))]), "SELF_INTERSECTION"),
        (json!([arch(9)]), "SELF_INTERSECTION"),
        (json!([plate,cut(40)]), "CUT_NO_EFFECT"),
        (json!([pair,cut(30)]), "CUT_NO_EFFECT"),
        (json!([disk,edge]), "NO_MATCHING_EDGE"),
        (json!([disk,{"kind":"fillet","value":1,"edges":["zmax|xmin+ymin"]}]), "NO_MATCHING_EDGE"),
        (json!([extrude(json!([stroke("rect",[0,0],[20,20]),stroke("circle",[2,5],[4,5])]))]), "CONTOURS_TOUCH"),
    ] {
        assert_eq!(check(features.clone()).await, Err(code), "{features}");
    }
    for features in [
        json!([arch(3)]),
        json!([plate,cut(14)]),
        json!([pair,cut(50)]),
        json!([plate,edge]),
        json!([plate,{"kind":"chamfer","value":1,"edges":["xmin+ymax|xmax+ymax"]}]),
        json!([extrude(json!([stroke("rect",[0,0],[20,20]),stroke("circle",[3,5],[5,5])]))]),
        json!([extrude(json!([circle,stroke("circle",[40,5],[42,5])]))]),
    ] {
        assert_eq!(check(features.clone()).await, Ok(()), "{features}");
    }
    let req=serde_json::from_value(json!({"features":[plate,{"kind":"fillet","value":40,
        "edges":["xmin+ymax|xmax+ymax"]}]})).unwrap();
    let (_,error)=generate(req).await.unwrap_err();
    assert_eq!(error["code"],"FILLET_FAILED");
    let tested=error["testedSizeMm"].as_f64().unwrap();
    assert!(tested>9.9 && tested<=10.,"{error}");
    let missing=serde_json::from_value(json!({"features":[disk,{"kind":"fillet","value":1,
        "edges":["zmax|xmin+ymin"]}]})).unwrap();
    let (_,error)=generate(missing).await.unwrap_err();
    assert_eq!(error["other"],2);
}

#[cfg(feature = "native-step")]
#[tokio::test]
async fn primitive_reports_native_diagnostics() {
    use axum::response::IntoResponse;
    use serde_json::{json, Value};
    let sketch =
        |strokes: Value| json!({"plane":{"origin":[0,0,0],"normal":[0,0,1]},"strokes":strokes});
    let stroke = |kind: &str, x: i32| json!({"kind":kind,"a":[x,0],"b":[x+10,10],"sides":6,"width":1,"sweep":90});
    let rect = stroke("rect", 0);
    let line = stroke("line", 0);
    let extrude = |strokes: Value| json!({"kind":"extrude","value":5,"sketch":sketch(strokes)});
    let request =
        |features: Value| serde_json::from_value::<Request>(json!({"features":features})).unwrap();
    let base = extrude(json!([rect]));
    let far = sketch(json!([stroke("rect", 20)]));
    let mut open = base.clone();
    open["kind"] = json!("loft");
    open["second"] = sketch(json!([line]));
    for (features, code, step, sketch, stroke, contour, other) in [
        (
            json!([extrude(json!([line]))]),
            "OPEN_PROFILE",
            1,
            1,
            0,
            1,
            0,
        ),
        (
            json!([extrude(json!([line, stroke("line", 20)]))]),
            "DISCONNECTED_STROKE",
            1,
            1,
            2,
            1,
            0,
        ),
        (
            json!([extrude(json!([rect, stroke("rect", 10)]))]),
            "CONTOURS_TOUCH",
            1,
            1,
            0,
            2,
            1,
        ),
        (json!([open]), "OPEN_PROFILE", 1, 2, 0, 0, 0),
        (
            json!([base,{"kind":"common","value":5,"sketch":far}]),
            "INVALID_SOLID",
            2,
            1,
            0,
            0,
            0,
        ),
        (
            json!([base,{"kind":"cut","value":5,"sketch":far}]),
            "CUT_NO_EFFECT",
            2,
            1,
            1,
            1,
            0,
        ),
    ] {
        let response = create(axum::Json(request(features)))
            .await
            .unwrap()
            .into_response();
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(response.headers()["x-failed-feature"], step.to_string());
        let body = axum::body::to_bytes(response.into_body(), 1024)
            .await
            .unwrap();
        let mut diagnostic = serde_json::from_slice::<Value>(&body).unwrap();
        if matches!(code, "OPEN_PROFILE" | "DISCONNECTED_STROKE") {
            let gap = diagnostic.as_object_mut().unwrap().remove("errorMm").unwrap();
            assert!((gap.as_f64().unwrap() - 10_f64.hypot(10.)).abs() < 1e-6);
        }
        if code == "CUT_NO_EFFECT" {
            let gap = diagnostic.as_object_mut().unwrap().remove("errorMm").unwrap();
            assert!((gap.as_f64().unwrap()-10.).abs()<1e-6);
            let nearest=diagnostic.as_object_mut().unwrap().remove("nearest").unwrap();
            let delta:[f64;3]=serde_json::from_value(nearest["delta"].clone()).unwrap();
            assert!((delta.iter().map(|v|v*v).sum::<f64>().sqrt()-10.).abs()<1e-6);
        }
        assert_eq!(
            diagnostic,
            json!({
                "code":code, "step":step, "sketch":sketch, "stroke":stroke, "contour":contour, "other":other
            })
        );
    }
    // Exercise the native guard without relaxing the public API's minimum length.
    let mut p = request(json!([base])).program().unwrap();
    p[9] = 0.;
    let (status, failure) = run(p).await.unwrap_err();
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(failure.code, "EXTRUDE_FAILED");
}

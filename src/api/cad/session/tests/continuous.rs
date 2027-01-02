use super::*;

fn compile_path(strokes: Value) -> anyhow::Result<Value> {
    let cmd = json!({"op":"program","sketches":[{"key":"p","strokes":strokes}],
        "parts":[{"name":"Cap","features":[{"kind":"extrude","sketch":"p","value":5}]}]});
    Ok(compiler::compile(&json!({"name":"QA","parts":[]}), &cmd, None)?["doc"].clone())
}

#[test]
fn directed_arcs_and_repeated_contours() {
    let doc = compile_path(json!([
        {"kind":"moveTo","to":[1,0]},
        {"kind":"threePointArc","via":[0,-1],"to":[0,1]},
        {"kind":"lineTo","to":[1,0]},{"kind":"close"},
        {"kind":"moveTo","to":[11,0]},
        {"kind":"threePointArc","via":[10,1],"to":[10,-1]},
        {"kind":"close"}
    ]))
    .unwrap();
    let s = &doc["sketches"][0]["strokes"];
    assert_eq!(s.as_array().unwrap().len(), 4);
    assert_eq!(s[0]["sweep"].as_f64(), Some(-270.));
    assert_eq!(s[2]["sweep"].as_f64(), Some(270.));
    assert_eq!(s[3]["b"], s[2]["b"]);
}

#[test]
fn packed_bezier_endpoint() {
    let mut path = json!([
        {"kind":"moveTo","to":[0,110]}, {"kind":"lineTo","to":[45,110]},
        {"kind":"bezierTo","controls":[[37,118],[19,124],[6,125]]},
        {"kind":"lineTo","to":[0,125]}, {"kind":"close"}
    ]);
    let packed = compile_path(path.clone()).unwrap();
    path[2]["controls"].as_array_mut().unwrap().pop();
    assert!(compile_path(path.clone()).is_err());
    path[2]["to"] = json!([6,125]);
    let canonical = compile_path(path.clone()).unwrap();
    assert_eq!(packed["sketches"][0]["strokes"], canonical["sketches"][0]["strokes"]);
    path[2]["controls"] = json!([[37,118],[19,124],[6,125]]);
    path[2]["to"] = Value::Null;
    assert!(compile_path(path.clone()).is_err());
    path[2].as_object_mut().unwrap().remove("to");
    for bad in [json!([[1,2],[3,4],[5,6],[7,8]]), json!([[1,2],[3,4],[5]]),
                json!([[1,2],[3,4],[45,110]]), json!([[1,2],[3,4],[5,1e8]])] {
        path[2]["controls"] = bad;
        assert!(compile_path(path.clone()).is_err());
    }
}

#[test]
fn repeated_bezier_endpoint() {
    let mut path = json!([
        {"kind":"moveTo","to":[0,0]}, {"kind":"lineTo","to":[48,0]},
        {"kind":"bezierTo","controls":[[64,0],[80,24],[80,58]],"to":[80,58]},
        {"kind":"lineTo","to":[0,58]}, {"kind":"close"}
    ]);
    let doc = compile_path(path.clone()).unwrap();
    let curve = &doc["sketches"][0]["strokes"][1];
    assert_eq!(curve["controls"], json!([[64.0,0.0],[80.0,24.0]]));
    assert_eq!(curve["b"], json!([80.0,58.0]));
    path[2]["controls"][2] = json!([80,57.999]);
    assert!(compile_path(path)
        .unwrap_err()
        .to_string()
        .contains("Stroke 3"));
}

#[test]
fn invalid_paths() {
    for stroke in [
        json!({"kind":"bezierTo","controls":[[1,2]],"to":[4,0]}),
        json!({"kind":"bezierTo","controls":[[1,2],[3,1e8]],"to":[4,0]}),
        json!({"kind":"bezierTo","controls":[[1,2],[3,1]],"to":[0,0]}),
        json!({"kind":"close"}),
        json!({"kind":"lineTo","to":[0,0]}),
        json!({"kind":"threePointArc","via":[1,1],"to":[2,2]}),
        json!({"kind":"threePointArc","via":[0,0],"to":[2,1]}),
        json!({"kind":"lineTo","to":[1]}),
        json!({"kind":"moveTo","to":[2,1]}),
    ] {
        assert!(compile_path(json!([{"kind":"moveTo","to":[0,0]},stroke])).is_err());
    }
    assert!(compile_path(json!([{"kind":"lineTo","to":[1,1]}])).is_err());
}

#[cfg(feature = "native-step")]
#[tokio::test]
async fn native_cap() {
    let doc = compile_path(json!([
        {"kind":"moveTo","to":[0,0]},{"kind":"lineTo","to":[10,0]},
        {"kind":"threePointArc","via":[15,5],"to":[10,10]},
        {"kind":"lineTo","to":[0,10]},{"kind":"close"}
    ]))
    .unwrap();
    let mut features = doc["parts"][0]["features"].clone();
    let s = &doc["sketches"][0];
    features[0]["sketch"] = json!({"plane":s["plane"],"strokes":s["strokes"]});
    let req = serde_json::from_value(json!({"features":features})).unwrap();
    let (_, _, m) = crate::api::cad::native_step::generate(req).await.unwrap();
    println!("cap {m:?}");
    for (j, size) in [15., 10., 5.].iter().enumerate() {
        assert!((m[j + 3] - m[j] - size).abs() < 1e-5);
    }
    assert!((m[6] - (100. + 12.5 * std::f64::consts::PI) * 5.).abs() < 1e-5);
}

#[cfg(feature = "native-step")]
#[tokio::test]
async fn native_bezier() {
    for (kind, value, strokes, sizes, volume) in [
        (
            "extrude",
            5,
            json!([
                {"kind":"moveTo","to":[0,0]},{"kind":"lineTo","to":[10,0]},
                {"kind":"bezierTo","controls":[[10,8],[0,8]],"to":[0,0]},{"kind":"close"}
            ]),
            [10., 6., 5.],
            240.,
        ),
        // Radius 4 + 6t(1-t), height 12t. Integrate pi*r^2 over height.
        (
            "revolve",
            360,
            json!([
                {"kind":"moveTo","to":[0,0]},{"kind":"lineTo","to":[4,0]},
                {"kind":"bezierTo","controls":[[6,4],[6,8]],"to":[4,12]},
                {"kind":"lineTo","to":[0,12]},{"kind":"close"}
            ]),
            [11., 12., 11.],
            302.4 * std::f64::consts::PI,
        ),
    ] {
        let doc = compile_path(strokes).unwrap();
        let s = &doc["sketches"][0];
        assert_eq!(s["strokes"][1]["kind"], "bezier");
        let req = serde_json::from_value(json!({"features":[{
            "kind":kind,"value":value,"axis":1,"sketch":{"plane":s["plane"],"strokes":s["strokes"]}
        }]}))
        .unwrap();
        let (_, _, m) = crate::api::cad::native_step::generate(req).await.unwrap();
        println!("{kind} {m:?}");
        for (j, size) in sizes.iter().enumerate() {
            assert!((m[j + 3] - m[j] - size).abs() < 1e-5);
        }
        assert!((m[6] - volume).abs() < 1e-5);
    }
}

#[test]
fn a_program_can_turn_and_bend_its_cuts() {
    let ring = |a: f64, b: f64| json!([{"kind":"rect","a":[a,0],"b":[b,40]}]);
    let points = json!([[0,0,20,3],[15,0,22,3],[40,0,30,3]]);
    let cmd = json!({"op":"program","sketches":[
        {"key":"outer","name":"Outer","plane":{"origin":[0,0,0],"normal":[0,-1,0]},"strokes":ring(0.,30.)},
        {"key":"inner","name":"Inner","plane":{"origin":[0,0,0],"normal":[0,-1,0]},"strokes":ring(0.,27.)}],
        "parts":[{"name":"Pot","features":[
            {"kind":"revolve","sketch":"outer","axis":1,"value":360},
            {"kind":"revolvecut","sketch":"inner","axis":1,"value":360},
            {"kind":"curvedcut","points":points},
            {"kind":"ring","count":3,"value":120,"axis":2},
            {"kind":"symmetry","axis":0}]}]});
    let built = compiler::compile(&json!({"name":"P","sketches":[],"parts":[]}), &cmd, None).unwrap();
    assert_eq!(built["doc"]["parts"][0]["features"][2]["kind"], "curvedcut");
    assert_eq!(built["doc"]["parts"][0]["features"][3]["count"], 3);
    assert_eq!(built["doc"]["parts"][0]["features"][4]["kind"], "symmetry");
}

#[test]
fn a_lid_on_a_revolve_cut_is_a_contact_fit() {
    let ring = |r: f64, z: f64| json!([{"kind":"rect","a":[0,z],"b":[r,40]}]);
    let cmd = json!({"op":"program","construction":{"body":"Pot","integral":[],"separate":["Lid"],
        "fits":[{"part":"Lid","host":"Pot","kind":"opening","feature":2,"depth":5}],
        "uncertain":[],"sequence":["pot","lid"]},"sketches":[
        {"key":"outer","name":"Outer","plane":{"origin":[0,0,0],"normal":[0,-1,0]},"strokes":ring(30.,0.)},
        {"key":"inner","name":"Inner","plane":{"origin":[0,0,0],"normal":[0,-1,0]},"strokes":ring(27.,3.)}],
        "parts":[{"name":"Pot","features":[{"kind":"revolve","sketch":"outer","axis":1,"value":360},
            {"kind":"revolvecut","sketch":"inner","axis":1,"value":360}]},
            {"name":"Lid","xyz":[0,0,40],"features":[{"kind":"revolve","sketch":"outer","axis":1,"value":360}]}]});
    let empty = json!({"name":"P","sketches":[],"parts":[]});
    let refused = compiler::compile(&empty, &cmd, None).unwrap_err().to_string();
    assert!(refused.contains("needs a receiving cut") && refused.contains("contact"), "{refused}");
    let mut cmd = cmd;
    cmd["construction"]["fits"] = json!([{"part":"Lid","host":"Pot","kind":"contact"}]);
    let built = compiler::compile(&empty, &cmd, None).unwrap();
    assert_eq!(built["doc"]["parts"][1]["fits"][0]["kind"], "contact");
}

#[test]
fn a_stroke_number_that_counted_the_move_to_needs_no_ai_call() {
    let cmd = |kind: &str| json!({"op":"program","construction":{"body":"Pot","integral":[],"separate":[],
        "uncertain":[],"sequence":["pot"],"views":[{"outline":"side","hidden":[],"perspective":"photo",
        "edges":[{"plane":"XZ","feature":1,"stroke":3,"kind":kind}]}]},
        "sketches":[{"key":"p","name":"P","plane":{"origin":[0,0,0],"normal":[0,-1,0]},"strokes":[
            {"kind":"moveTo","to":[0,0]},{"kind":"lineTo","to":[40,0]},{"kind":"lineTo","to":[40,10]},
            {"kind":"lineTo","to":[0,10]},{"kind":"close"}]}],
        "parts":[{"name":"Pot","features":[{"kind":"revolve","sketch":"p","axis":1,"value":360}]}]});
    let empty = json!({"name":"P","sketches":[],"parts":[]});
    // Stroke 3 is the third entry (the upright wall) but the second drawn line.
    let built = compiler::compile_with_repairs(&empty, cmd("vertical"), None, &[]).unwrap();
    assert!(built["doc"].is_object(), "{built}");
    // No line near that number is inclined, so the AI is still asked, about its own number.
    let asked = compiler::compile_with_repairs(&empty, cmd("inclined"), None, &[]).unwrap();
    assert_eq!(asked["outlineRepair"]["diagnostic"]["stroke"], 3, "{asked}");
}

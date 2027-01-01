use super::*;

#[tokio::test]
async fn quality_detects_split_and_size_mismatch() {
    let rect = |x,y| json!({"kind":"rect","a":[x,0],"b":[y,10],"width":1,"sides":6,"sweep":90});
    let mut proposal = json!({"expected":[30,10,5],"doc":{
        "parts":[{"id":"p","name":"Panel","xyz":[0,0,0],"yaw":0,
                  "features":[{"kind":"extrude","value":5,"sketch":"s"}]}],
        "sketches":[{"id":"s","plane":{"origin":[0,0,0],"normal":[0,0,1]},
                     "strokes":[rect(0,30)]}]
    }});
    let whole = verify(&proposal).await.unwrap();
    assert_eq!(whole.solids["p"], 1);
    proposal["doc"]["sketches"][0]["strokes"] = json!([rect(0,10),rect(20,30)]);
    let split = verify(&proposal).await.unwrap();
    assert_eq!(split.solids["p"], 2);
    assert!(split.preserves(&split));
    assert!(!whole.preserves(&split));
    assert!(!split.preserves(&whole));
    proposal["expected"] = json!([40,10,5]);
    assert!(matches!(verify(&proposal).await, Err(StatusCode::UNPROCESSABLE_ENTITY)));
}

#[tokio::test]
#[ignore = "local four-part teapot snapshot from the image benchmark"]
async fn replay_revolve_teapot() {
    let raw = std::fs::read("target/test-reports/cad-3way/result-mscad-spacesift.json").unwrap();
    let snapshot: Value = serde_json::from_slice(&raw).unwrap();
    let mut input: Input = serde_json::from_value(snapshot["doc"].clone()).unwrap();
    assert_eq!(input.parts.len(), 4);
    for i in 0..4 {
        let solid = build_part(&input, i).await.unwrap();
        assert_eq!(solid.meta["solidCount"], 1);
        assert!(solid.meta["volume"].as_f64().unwrap() > 0.);
        let bounds = &solid.meta["bounds"];
        println!("{} {bounds}", input.parts[i]["name"]);
        if i == 0 {
            let diameter = bounds[4].as_f64().unwrap() - bounds[1].as_f64().unwrap();
            assert!((diameter - 140.).abs() < 1e-5);
        }
    }
    assert_eq!(input.sketches, snapshot["doc"]["sketches"].as_array().unwrap().clone());
    let mut primitive = input.request(0).unwrap();
    primitive["features"][0]["sketch"].as_object_mut().unwrap().remove("bound_fields");
    assert!(run(primitive).await.is_ok());
    assert!(input.protected_revolve(0));
    input.bindings.push(json!({"id":input.sketches[0]["id"],"field":"strokes.4.a.0"}));
    assert_eq!(build_part(&input,0).await.err().unwrap()["code"], "DISCONNECTED_STROKE");
    input.bindings.pop();
    input.sketches[0]["strokes"][4]["a"][0] = json!(43.206);
    let error = build_part(&input,0).await.err().unwrap();
    assert_eq!(error["code"], "DISCONNECTED_STROKE");
    assert_eq!(error["stroke"], 5);
    assert!(error["errorMm"].as_f64().unwrap() > 0.19);
}

#[tokio::test]
#[ignore = "local diagnostic: MSCAD_DRAFT is a read-only session snapshot"]
async fn replay_box_draft() {
    let Some(file) = std::env::var_os("MSCAD_DRAFT") else {
        return;
    };
    let snapshot: Value = serde_json::from_slice(&std::fs::read(file).unwrap()).unwrap();
    let mut doc = snapshot["pending"]["doc"].clone();
    let key = doc["parts"][0]["features"][13]["sketch"].clone();
    let mut input: Input = serde_json::from_value(doc.clone()).unwrap();
    input.repair = true;
    let failure = build_part(&input, 0).await.err().unwrap();
    println!("original {failure}");
    assert_eq!(failure["code"], "CUT_NO_EFFECT");
    assert_eq!(failure["step"], 14);
    assert_eq!(failure["partialPositions"].as_array().unwrap().len(), 6);
    assert!(matches!(failure["stroke"].as_u64(), Some(11 | 12)));
    assert!((failure["errorMm"].as_f64().unwrap() - 0.156683).abs() < 1e-5);
    let sketch = doc["sketches"]
        .as_array_mut()
        .unwrap()
        .iter_mut()
        .find(|s| s["id"] == key)
        .unwrap();
    for point in ["a", "b"] {
        sketch["strokes"][4][point][1] = json!(396.5);
    }
    // Place the latch against the ear and seat the loose pins on the lower bore walls.
    doc["parts"][4]["xyz"][0] = json!(293);
    for i in [2, 3] {
        doc["parts"][i]["xyz"][2] = json!(-0.2);
    }
    let input: Input = serde_json::from_value(doc.clone()).unwrap();
    let mut archive = vec![];
    let mut frame = |bytes: &[u8]| {
        archive.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        archive.extend_from_slice(bytes);
    };
    frame(json!({"format":"mscad","version":1,"unit":"mm","history":{"past":[],"current":doc,"future":[]}}).to_string().as_bytes());
    frame(&[]);
    for i in 0..input.parts.len() {
        let solid = build_part(&input, i).await.unwrap();
        let bounds = &solid.meta["bounds"];
        println!("part {i}: {bounds}");
        if i >= 5 {
            for k in 0..2 {
                let center = (bounds[k].as_f64().unwrap() + bounds[k + 3].as_f64().unwrap()) / 2.;
                assert!((center - input.parts[i]["xyz"][k].as_f64().unwrap()).abs() < 0.001);
            }
        }
        let split = solid.meta["stepSize"].as_u64().unwrap() as usize;
        frame(&solid.data[..split]);
        frame(&solid.data[split..]);
    }
    let packed = super::super::mscad::pack(archive.clone().into())
        .await
        .unwrap();
    let manifest = super::super::mscad::open(packed.clone().into())
        .await
        .unwrap();
    assert_eq!(
        serde_json::from_slice::<Value>(&manifest).unwrap()["history"]["current"],
        doc
    );
    std::fs::write("target/box-repaired.mscad", packed).unwrap();
    let report = assembly::check(&input, false).await.unwrap();
    for issue in report["issues"].as_array().unwrap() {
        println!(
            "issue {} {} {:?}",
            issue["partId"],
            issue["code"],
            issue["targets"]
                .as_array()
                .unwrap()
                .iter()
                .map(|p| &p["name"])
                .collect::<Vec<_>>()
        );
    }
    assert_eq!(report["issues"], json!([]));
    if let Some(path) = std::env::var_os("MSCAD_COMPAT_CHECK") {
        let manifest = super::super::mscad::open(std::fs::read(path).unwrap().into()).await.unwrap();
        let history: Value = serde_json::from_slice(&manifest).unwrap();
        let compatible = &history["history"]["current"];
        assert_eq!(compatible["parts"].as_array().unwrap().len(),7);
        super::verify(&json!({"doc":compatible,"expected":[321,419,167]})).await.unwrap();
        println!("Compatibility archive verified (321 x 419 x 167 mm including hardware)");
    }
}

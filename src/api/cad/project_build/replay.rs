use super::*;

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

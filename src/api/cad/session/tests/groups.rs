use super::*;
use crate::api::cad::mates::groups::resolve;

#[cfg(feature = "native-step")]
#[tokio::test]
async fn projector_hinge_travel() {
    use crate::api::cad::project_build::group_travel;
    let cmd = json!({"op":"program","parameters":{"tilt":0},
        "groups":[{"id":"body","parent":"pivot"},{"id":"pivot","xyz":[10,20,30],
            "hinge":{"axis":"X","min":-45,"max":45,"angle":"=tilt"}}],
        "parts":[{"name":"Body","group":"body","xyz":[-1,9,-1],"shape":{"kind":"box","length":2,"width":2,"height":2}},
            {"name":"Support","xyz":[9,19,29],"shape":{"kind":"box","length":2,"width":2,"height":2}},
            {"name":"Stop","xyz":[9,39,29],"shape":{"kind":"box","length":2,"width":2,"height":2}}]});
    let doc =
        compiler::compile(&json!({"name":"Test","parts":[]}), &cmd, None).unwrap()["doc"].clone();
    let mut limits = doc["groups"].clone();
    limits[1]["hinge"]["max"] = json!(60);
    let edited = compiler::compile(&doc, &json!({"op":"program","groups":limits}), None).unwrap();
    assert_eq!(edited["doc"]["groups"][1]["hinge"]["max"], 60);
    assert_eq!(edited["doc"]["parts"], doc["parts"]);
    for angle in [-46, 46] {
        assert!(compiler::compile(
            &doc,
            &json!({"op":"program","parameters":{"tilt":angle}}),
            None
        )
        .is_err());
    }
    let rotated = compiler::compile(
        &doc,
        &json!({"op":"program","parameters":{"tilt":45}}),
        None,
    )
    .unwrap();
    assert_eq!(rotated["changed"], 1);
    assert!(
        (rotated["doc"]["parts"][0]["mount"]["rotation"][0]
            .as_f64()
            .unwrap()
            - 45.)
            .abs()
            < 1e-8
    );
    let app = axum::Router::new().route("/api/cad/group-travel", axum::routing::post(group_travel));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!(
        "http://{}/api/cad/group-travel",
        listener.local_addr().unwrap()
    );
    let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let mut body = json!({"doc":doc,"group":"pivot","steps":6});
    let send = |v: &Value| client.post(&url).json(v).send();
    let free = send(&body)
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(free["samples"], 7);
    assert_eq!(free["hits"], json!([]));
    body["doc"]["parts"][2]["xyz"] = json!([9, 29, 29]);
    let blocked = send(&body)
        .await
        .unwrap()
        .error_for_status()
        .unwrap()
        .json::<Value>()
        .await
        .unwrap();
    assert_eq!(
        blocked["hits"],
        json!([{"partId":doc["parts"][0]["id"],"otherId":doc["parts"][2]["id"],"angle":0.0}])
    );
    body["steps"] = json!(0);
    assert_eq!(send(&body).await.unwrap().status(), 422);
    body["steps"] = json!(6);
    body["group"] = json!("missing");
    assert_eq!(send(&body).await.unwrap().status(), 422);
    server.abort();
}

#[cfg(feature = "native-step")]
#[tokio::test]
async fn linked_supports_and_button() {
    use crate::api::cad::{native_step, project_build::Input};
    let cmd = json!({"op":"program","parameters":{"W":100,"D":8,"gap":0.25},
        "groups":[{"id":"left","xyz":["=-W/2-6",0,0]},{"id":"right","xyz":["=W/2+2",0,0]}],
        "sketches":[{"key":"hole","plane":{"label":"XY","origin":[0,0,5],"normal":[0,0,1]},
            "strokes":[{"kind":"circle","a":[0,0],"b":["=D/2+gap",0]}]}],
        "parts":[{"name":"Body","xyz":["=-W/2",-10,0],"shape":{"kind":"box","length":"=W","width":20,"height":5},
            "features":[{"kind":"cut","sketch":"hole","value":-6}]},
            {"name":"Left","group":"left","shape":{"kind":"box","length":4,"width":5,"height":12}},
            {"name":"Right","group":"right","shape":{"kind":"box","length":4,"width":5,"height":12}},
            {"name":"Button","shape":{"kind":"cylinder","radius":"=D/2","height":7}}]});
    let mut doc =
        compiler::compile(&json!({"name":"Test","parts":[]}), &cmd, None).unwrap()["doc"].clone();
    for (w, d) in [(100., 8.), (140., 12.)] {
        if w > 100. {
            doc = compiler::compile(
                &doc,
                &json!({"op":"program","parameters":{"W":w,"D":d}}),
                None,
            )
            .unwrap()["doc"]
                .clone();
        }
        let input: Input = serde_json::from_value(doc.clone()).unwrap();
        let mut data = Vec::new();
        let mut push = |b: &[u8]| {
            data.extend((b.len() as u32).to_le_bytes());
            data.extend_from_slice(b)
        };
        push(
            &serde_json::to_vec(
                &json!({"format":"mscad","version":1,"unit":"mm","history":{"current":doc}}),
            )
            .unwrap(),
        );
        push(&[]);
        let mut bounds = vec![];
        for i in 0..4 {
            let req = serde_json::from_value(input.request(i).unwrap()).unwrap();
            let (bytes, start, m) = native_step::generate(req).await.unwrap();
            push(&bytes[..start]);
            push(&bytes[start..]);
            bounds.push(m);
        }
        let [body, left, right, button] = bounds.as_slice() else {
            unreachable!()
        };
        let radius = ((w * 20. - body[6] / 5.) / std::f64::consts::PI).sqrt();
        for error in [
            body[3] - body[0] - w,
            body[0] - left[3] - 2.,
            right[0] - body[3] - 2.,
            button[3] - button[0] - d,
            radius - button[3] - 0.25,
        ] {
            assert!(error.abs() < 1e-5, "{bounds:?}");
        }
        let zip = mutis_cad::io::write(&data).unwrap();
        let saved: Value =
            serde_json::from_slice(&crate::api::cad::mscad::open(zip.into()).await.unwrap())
                .unwrap();
        doc = saved["history"]["current"].clone();
    }
}

#[tokio::test]
async fn reject_cycle_in_archive() {
    let manifest = json!({"format":"mscad","version":1,"unit":"mm","history":{"current":{
        "parts":[],"groups":[{"id":"loop","parent":"loop"}]}}})
    .to_string();
    let mut data = (manifest.len() as u32).to_le_bytes().to_vec();
    data.extend(manifest.as_bytes());
    data.extend(0u32.to_le_bytes());
    let zip = mutis_cad::io::write(&data).unwrap();
    assert_eq!(
        crate::api::cad::mscad::open(zip.into()).await.unwrap_err(),
        axum::http::StatusCode::UNPROCESSABLE_ENTITY
    );
}

fn lens() -> Value {
    let cmd = json!({"op":"program","groups":[{"id":"lens","parent":"front","xyz":[3,0,0]},{"id":"front"}],
        "parts":[{"name":"Body","shape":{"kind":"box","length":2,"width":4,"height":6}},
        {"op":"ring","name":"Rim","group":"lens","center":[2,0,0],"outer":2,"inner":1,"depth":2},
        {"name":"Glass","group":"lens","xyz":[2,0,4],"shape":{"kind":"cylinder","radius":1,"height":2}}]});
    compiler::compile(&json!({"name":"Test","parts":[]}), &cmd, None).unwrap()["doc"].clone()
}

#[test]
fn invalid_hierarchy() {
    let doc = lens();
    for groups in [
        json!([{"id":"lens","parent":"missing"}]),
        json!([{"id":"lens","parent":"a"},{"id":"a","parent":"lens"}]),
        json!([{"id":"lens"},{"id":"lens"}]),
        json!([]),
        json!([{"id":"lens","xyz":[1]}]),
    ] {
        assert!(compiler::compile(&doc, &json!({"op":"program","groups":groups}), None).is_err());
    }
}

#[tokio::test]
#[ignore = "requires local projector archives"]
async fn projector_placements() {
    for (file, count) in [
        ("p2/space/Projector-SpaceSift.mscad", 74),
        ("p3/space/replay/Projector-P3-fixed.mscad", 89),
    ] {
        let bytes = std::fs::read(format!("target/projector/{file}")).unwrap();
        let manifest: Value =
            serde_json::from_slice(&crate::api::cad::mscad::open(bytes.into()).await.unwrap())
                .unwrap();
        let original = &manifest["history"]["current"];
        assert_eq!(original["parts"].as_array().unwrap().len(), count);
        let mut doc = original.clone();
        resolve(&mut doc, &mut Default::default()).unwrap();
        assert_eq!(&doc, original);
    }
}

#[cfg(feature = "native-step")]
#[tokio::test]
async fn moved_lens_archive() {
    use crate::api::cad::{native_step, project_build::Input};
    let doc = lens();
    let edit = json!({"op":"program","groups":[{"id":"lens","parent":"front","xyz":[3,0,0]},
        {"id":"front","xyz":[10,20,30],"rotation":[0,90,0]}]});
    let moved = compiler::compile(&doc, &edit, None).unwrap();
    assert_eq!(moved["changed"], 2);
    let current = &moved["doc"];
    assert_eq!(current["parts"][0], doc["parts"][0]);
    let mut data = Vec::new();
    let mut push = |bytes: &[u8]| {
        data.extend((bytes.len() as u32).to_le_bytes());
        data.extend_from_slice(bytes)
    };
    push(
        &serde_json::to_vec(
            &json!({"format":"mscad","version":1,"unit":"mm","history":{"current":current}}),
        )
        .unwrap(),
    );
    push(&[]);
    for (project, expected) in [
        (&doc, [[1., 2., 3.], [5., 0., 1.], [5., 0., 5.]]),
        (current, [[1., 2., 3.], [11., 20., 25.], [15., 20., 25.]]),
    ] {
        let input: Input = serde_json::from_value(project.clone()).unwrap();
        for (i, center) in expected.iter().enumerate() {
            let req = serde_json::from_value(input.request(i).unwrap()).unwrap();
            let (bytes, start, m) = native_step::generate(req).await.unwrap();
            for k in 0..3 {
                assert!(
                    ((m[k] + m[k + 3]) / 2. - center[k]).abs() < 1e-5,
                    "{i}: {m:?}"
                );
            }
            if project == current {
                push(&bytes[..start]);
                push(&bytes[start..]);
            }
        }
    }
    let zip = mutis_cad::io::write(&data).unwrap();
    let saved: Value =
        serde_json::from_slice(&crate::api::cad::mscad::open(zip.into()).await.unwrap()).unwrap();
    let mut reopened = saved["history"]["current"].clone();
    assert_eq!(&reopened, current);
    resolve(&mut reopened, &mut Default::default()).unwrap();
    assert_eq!(&reopened, current);
}

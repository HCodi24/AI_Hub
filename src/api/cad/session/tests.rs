use super::*;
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
    for (text, face, expected) in [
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
    }
    // Simulate interruption between persisting the deletion and removing the last copy.
    std::fs::write(&paths[0], b"QA incomplete session").unwrap();
    for id in [json!(chat), json!(other_chat), Value::Null, json!(Uuid::new_v4())] {
        assert_eq!(call(json!({"op":"open","chat":id,"history":adopted["history"]})).await, Err(StatusCode::GONE));
    }
    assert_eq!(call(json!({"op":"change","revision":cancelled["revision"],"doc":doc})).await, Err(StatusCode::GONE));
    assert!(paths.iter().all(|path| !path.exists()));
    assert_eq!(call(other_open).await.unwrap(), unrelated);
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
fn edge_planes_are_bounded_and_operation_specific() {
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

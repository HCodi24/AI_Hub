use super::*;

#[tokio::test]
async fn revolved_arc_at_pole_survives_step_import() {
    // A rounded three-point arc can leave the circle centre a few nanometres off-axis.
    let req: Request = serde_json::from_value(serde_json::json!({"features":[{
        "kind":"revolve","axis":1,"value":360,"sketch":{
            "plane":{"origin":[0,0,112],"normal":[0,-1,0]},
            "strokes":[
                {"kind":"line","a":[0,0],"b":[6,0],"width":1,"sides":6,"sweep":90},
                {"kind":"line","a":[6,0],"b":[6,16.6893],"width":1,"sides":6,"sweep":90},
                {"kind":"arc","a":[0.000005405043532746845,26.50000540504353],"b":[6,16.6893],"width":1,"sides":6,"sweep":148.551060636725},
                {"kind":"line","a":[0,38],"b":[0,0],"width":1,"sides":6,"sweep":90}
            ]
        }
    }]})).unwrap();
    let (data, n, _) = run(req.program().unwrap()).await.unwrap();
    let _permit = SLOT.acquire().await.unwrap();
    let imported = decode(&data[..n]).unwrap();
    for packet in [&data[n..], &imported[..]] {
        check_packet(packet, r#"
            const z = meshes[0].attributes.position.array.filter((_,i)=>i%3===2);
            assert.ok(Math.abs(Math.max(...z)-150)<0.01, String(Math.max(...z)));
        "#);
    }
}

#[tokio::test]
async fn a_thin_round_on_a_large_ring_meshes_without_folds() {
    use std::io::{Cursor, Read};
    // Four rings in one part, as in the reported relief: the default mesh follows the size of the whole part.
    let rings: Vec<_> = [[0, 137], [0, -137], [137, 0], [-137, 0]].iter().flat_map(|&[x, y]| [86, 61].map(|r|
        serde_json::json!({"kind":"circle","a":[x,y],"b":[x + r,y],"construction":false,"sides":6,"width":1,"sweep":90}))).collect();
    let ring = serde_json::json!([
        {"kind":"extrude","value":5,"sketch":{"plane":{"origin":[0,0,26],"normal":[0,0,1]},"strokes":rings}},
        {"kind":"fillet","value":2,"edges":["zmax"]}
    ]);
    let request: Request = serde_json::from_value(serde_json::json!({ "features": ring })).unwrap();
    let (data, step, _) = run(request.program().unwrap()).await.unwrap();
    // Exercise the actual .mscad archive, including its embedded STEP and mesh.
    let id = "12345678-1234-4123-8123-123456789012";
    let manifest = serde_json::to_vec(&serde_json::json!({
        "format": "mscad", "version": 1, "unit": "mm",
        "history": {"current": {"parts": [{"id": id, "features": ring}]}}
    })).unwrap();
    let mut frames = Vec::new();
    for frame in [manifest.as_slice(), b"", &data[..step], &data[step..]] {
        frames.extend((frame.len() as u32).to_le_bytes());
        frames.extend_from_slice(frame);
    }
    let file = mutis_cad::io::write(&frames).unwrap();
    assert_eq!(mutis_cad::io::read(&file).unwrap(), manifest);
    let mut archive = zip::ZipArchive::new(Cursor::new(file)).unwrap();
    let mut source = Vec::new();
    let mut cached = Vec::new();
    archive.by_name(&format!("geometry/{id}.step")).unwrap().read_to_end(&mut source).unwrap();
    archive.by_name(&format!("cache/{id}.bin")).unwrap().read_to_end(&mut cached).unwrap();
    assert!(std::str::from_utf8(&source).unwrap().contains("TOROIDAL_SURFACE"));
    assert_eq!(cached.as_slice(), &data[step..]);
    let reloaded = {
        let _permit = SLOT.acquire().await.unwrap();
        decode(&source).expect("read exported STEP")
    };
    for packet in [&cached, &reloaded] {
        check_packet(packet, r#"
            // The two 2 mm fillets run on circles of radius 61+2 and 86-2 at Z=29.
            let error = 0, rounds = 0;
            for (const mesh of meshes) {
                const p = mesh.attributes.position.array, index = mesh.index.array;
                for (const {first, last} of mesh.brep_faces) {
                    let low = Infinity, high = -Infinity;
                    for (let i = 3*first; i < 3*(last+1); i++) {
                        const z = p[3*index[i]+2];
                        low = Math.min(low,z);
                        high = Math.max(high,z);
                    }
                    if (Math.abs(low-29) > 1e-4 || Math.abs(high-31) > 1e-4) continue;
                    rounds++;
                    for (let t = first; t <= last; t++) for (let j = 0; j < 3; j++) {
                        const a = 3*index[3*t+j], b = 3*index[3*t+(j+1)%3];
                        const x = (p[a]+p[b])/2, y = (p[a+1]+p[b+1])/2, z = (p[a+2]+p[b+2])/2;
                        const r = Math.min(Math.hypot(Math.abs(x)-137,y), Math.hypot(x,Math.abs(y)-137));
                        const distance = Math.hypot(Math.min(Math.abs(r-63),Math.abs(r-84)),z-29);
                        error = Math.max(error, Math.abs(distance-2));
                    }
                }
            }
            console.log({rounds, maxChordErrorMm: error, bytes: data.length});
            assert.equal(rounds,8);
            assert.ok(error <= 0.025);
        "#);
    }
    let words: Vec<u32> = data[step..].chunks_exact(4).map(|b| u32::from_le_bytes(b.try_into().unwrap())).collect();
    let mut at = 0;
    let mut word = || { at += 1; words[at - 1] as usize };
    for _ in 0..2 {
        word();
        for _ in 0..word().div_ceil(4) { word(); }
    }
    assert_eq!(word(), 0, "solid colour");
    let mut folded = 0;
    while word() == 1 {
        assert_eq!(word(), 0, "face colour");
        let [size, normals, indices] = [word() / 4, word() / 4, word() / 4];
        let mut floats = |n| (0..n).map(|_| f64::from(f32::from_bits(word() as u32))).collect::<Vec<_>>();
        let (points, facing) = (floats(size), floats(normals));
        for _ in 0..indices / 3 {
            let corners = [word(), word(), word()];
            let p = corners.map(|i| [0, 1, 2].map(|k| points[i * 3 + k]));
            let [e, f] = [1, 2].map(|i| [0, 1, 2].map(|k| p[i][k] - p[0][k]));
            let cross = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
            let mean = [0, 1, 2].map(|k| corners.iter().map(|i| facing[i * 3 + k]).sum::<f64>());
            let length = |v: [f64; 3]| v.iter().map(|x| x * x).sum::<f64>().sqrt();
            let cosine = (0..3).map(|k| cross[k] * mean[k]).sum::<f64>() / length(cross) / length(mean);
            folded += usize::from(length(cross) > 1e-3 && cosine < 0.5);
        }
    }
    assert_eq!(folded, 0);
}

#[tokio::test]
async fn step_reference_delta() {
    fn compare(a:&[u8], b:&[u8]) -> [f64;4] {
        unsafe extern "C" {
            fn mutis_step_delta(a:*const u8,na:usize,b:*const u8,nb:usize,out:*mut f64)->bool;
        }
        let mut out=[0.;4];
        // Synchronous OCCT read. Neither input is stored or sent to the AI.
        assert!(unsafe {mutis_step_delta(a.as_ptr(),a.len(),b.as_ptr(),b.len(),out.as_mut_ptr())});
        out
    }
    async fn block(x:f64,width:f64)->Vec<u8>{
        let req=serde_json::from_value(serde_json::json!({"shape":{"kind":"box","length":width,"width":10,"height":10},"transform":[x,0,0,0,0,0,1]})).unwrap();
        let (mut data,n,_)=generate(req).await.unwrap();
        data.truncate(n);
        data
    }
    let reference=block(0.,10.).await;
    for (x,w,missing,extra) in [(0.,10.,0.,0.),(5.,10.,500.,500.),(0.,10.5,0.,50.)] {
        let delta=compare(&reference,&block(x,w).await);
        assert!((delta[2]-missing).abs()<1e-5 && (delta[3]-extra).abs()<1e-5,"{delta:?}");
    }
    if let Some(path)=std::env::var_os("MSCAD_REFERENCE_STEP") {
        let a=std::fs::read(path).unwrap();
        let b=std::fs::read(std::env::var_os("MSCAD_CANDIDATE_STEP").unwrap()).unwrap();
        let [reference,candidate,missing,extra]=compare(&a,&b);
        println!("STEP mm3 reference={reference} candidate={candidate} missing={missing} extra={extra}");
    }
}

#[tokio::test]
async fn feature_geometry() {
    use serde_json::json;
    let cube = |x: f64| -> Request {
        serde_json::from_value(json!({"shape":{"kind":"box","length":10,"width":10,"height":10},"transform":[x,0,0,0,0,0,1]})).unwrap()
    };
    for (x, expected) in [(5., 500.), (10., 0.), (25., 0.)] {
        let vol = overlap(axum::Json([cube(0.), cube(x)])).await.unwrap().0;
        assert!((vol - expected).abs() < 1e-6);
    }
    let sketch = |kind: &str, a: [i32; 2], b: [i32; 2], z: i32| {
        json!({
            "plane":{"origin":[0,0,z],"normal":[0,0,1]},
            "strokes":[{"kind":kind,"a":a,"b":b,"sides":6,"width":10,"sweep":90}]
        })
    };
    let rect = sketch("rect", [0, 0], [100, 50], 0);
    let disk = sketch("circle", [50, 25], [55, 25], 20);
    let base = json!({"kind":"extrude","value":20,"sketch":rect});
    let mut path = sketch("line", [0, 0], [0, 20], 0);
    path["plane"]["normal"] = json!([0, -1, 0]);
    let pi = std::f64::consts::PI;
    let mut plate = vec![json!({"kind":"extrude","value":5,
        "sketch":sketch("rect",[0,0],[500,300],0)})];
    for (x, y) in [(20, 20), (480, 20), (480, 280), (20, 280)] {
        plate.push(json!({"kind":"cut","support":"through","value":-5,
            "sketch":sketch("circle",[x,y],[x+5,y],5)}));
    }
    plate.push(json!({"kind":"fillet","vertical":true,"value":15}));
    let mut island = disk.clone();
    island["strokes"].as_array_mut().unwrap().push(sketch("circle",[50,25],[52,25],20)["strokes"][0].clone());
    let mut close = disk.clone();
    close["strokes"].as_array_mut().unwrap().push(sketch("circle",[61,25],[66,25],20)["strokes"][0].clone());
    let block = json!({"kind":"extrude","value":5,"sketch":sketch("rect",[-10,-20],[30,20],0)});
    let bezier = json!({"plane":{"origin":[0,0,3.5],"normal":[0,0,1]},"strokes":[
        {"kind":"bezier","a":[0,0],"b":[20,0],"controls":[[3,12],[17,12]],"construction":false,"width":1,"sides":6,"sweep":90},
        {"kind":"bezier","a":[20,0],"b":[0,0],"controls":[[17,-12],[3,-12]],"construction":false,"width":1,"sides":6,"sweep":90}
    ]});
    // Convex parallel area = area + perimeter * radius + pi * radius².
    let grown_area = 266.4 + 58.1279654 * 0.15 + pi * 0.15_f64.powi(2);
    let requests = [
        (
            "plate",
            json!(plate),
            (500. * 300. - (4. - pi) * 225. - 100. * pi) * 5.,
        ),
        ("bezier", json!([block,{"kind":"cut","value":1.5,"grow":0.15,"sketch":bezier}]), 8000. - 1.5 * grown_area),
        ("grown", json!([base,{"kind":"cut","value":-2,"grow":1,"sketch":disk}]), 100000.-72.*pi),
        ("island", json!([base,{"kind":"cut","value":-2,"grow":1,"sketch":island}]), 100000.-70.*pi),
        ("close", json!([base,{"kind":"cut","value":-2,"grow":1,"sketch":close}]), 0.),
        ("collapsed", json!([base,{"kind":"cut","value":-2,"grow":2,"sketch":island}]), 0.),
        ("extrude", json!([base]), 100000.),
        (
            "linked30",
            json!([{"kind":"extrude","value":30,"sketch":rect},
                {"kind":"cut","value":-20,"support":"through","sketch":disk}]),
            150000. - 750. * pi,
        ),
        (
            "blind30",
            json!([{"kind":"extrude","value":30,"sketch":rect},
                {"kind":"cut","value":-5,"support":"end","sketch":disk}]),
            150000. - 125. * pi,
        ),
        (
            "cut",
            json!([base,{"kind":"cut","value":-20,"sketch":disk}]),
            100000. - 500. * pi,
        ),
        (
            "fuse",
            json!([base,{"kind":"fuse","value":10,"sketch":disk}]),
            100000. + 250. * pi,
        ),
        (
            "common",
            json!([base,{"kind":"common","value":-10,"sketch":disk}]),
            250. * pi,
        ),
        (
            "revolve",
            json!([{"kind":"revolve","sketch":rect,"value":360}]),
            250000. * pi,
        ),
        (
            "loft",
            json!([{"kind":"loft","sketch":rect,"second":sketch("rect",[0,0],[100,50],20),"value":0}]),
            100000.,
        ),
        (
            "sweep",
            json!([{"kind":"sweep","sketch":sketch("circle",[0,0],[5,0],0),"second":path,"value":0}]),
            500. * pi,
        ),
        (
            "curvedrod",
            json!([{"kind":"curvedrod","value":0,"points":[[0,0,0,5],[15,5,50,7],[0,10,100,8]]}]),
            -1.,
        ),
        (
            "two rear corners R25",
            json!([base,{"kind":"fillet","value":25,"edges":["xmin+ymax|xmax+ymax"]}]),
            100000. - 2.*625.*(1.-pi/4.)*20.,
        ),
        (
            "one corner",
            json!([base,{"kind":"fillet","value":2,"edges":["xmin","ymax"]}]),
            100000. - (4. - pi) * 20.,
        ),
        (
            "top rim",
            json!([base,{"kind":"chamfer","value":2,"edges":["zmax"]}]),
            100000. - 600. + 32. / 3.,
        ),
        (
            "no edge",
            json!([{"kind":"extrude","sketch":disk,"value":20},{"kind":"fillet","value":1,"edges":["xmin","ymin"]}]),
            0.,
        ),
        ("fillet", json!([base,{"kind":"fillet","value":2}]), -1.),
        ("chamfer", json!([base,{"kind":"chamfer","value":2}]), -1.),
        (
            "shell",
            json!([base,{"kind":"shell","axis":2,"value":2}]),
            100000. - 96. * 46. * 18.,
        ),
        (
            "pattern",
            json!([base,{"kind":"pattern","value":110,"count":3}]),
            300000.,
        ),
        ("mirror", json!([base,{"kind":"mirror","value":0}]), 100000.),
        (
            "open",
            json!([{"kind":"extrude","sketch":sketch("line",[0,0],[1,1],0),"value":1}]),
            0.,
        ),
        (
            "miss",
            json!([base,{"kind":"cut","sketch":disk,"value":10}]),
            0.,
        ),
    ];
    use axum::response::IntoResponse;
    let bad: Request =
        serde_json::from_value(json!({"features":[base,{"kind":"cut","sketch":disk,"value":10}]}))
            .unwrap();
    let response = create(axum::Json(bad)).await.unwrap().into_response();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(response.headers()["x-failed-feature"], "2");
    let _permit = SLOT.acquire().await.unwrap();
    for (name, list, expected) in requests {
        let req: Request = serde_json::from_value(json!({"features":list})).unwrap();
        let result =
            build(mutis_cad::features::program(req.shape, req.placement, &req.features).unwrap());
        if expected == 0. {
            let failure = result.unwrap_err();
            if matches!(name, "close" | "collapsed") {
                assert_eq!(failure.code, "CUT_OFFSET_FAILED");
            }
            assert_eq!(
                failure.location.step,
                if name == "open" { 1 } else { 2 },
                "{name}"
            );
            continue;
        }
        let (data, n, m) = result.unwrap_or_else(|error| panic!("{name} failed: {error:?}"));
        eprintln!("measured {name} {m:?}");
        if name == "curvedrod" {
            assert!(m[3] > 20. && m[6] > 8000.);
        }
        if name == "plate" {
            for (a, b) in m.iter().zip([0., 0., 0., 500., 300., 5.]) {
                assert!((a - b).abs() < 1e-6);
            }
        }
        if expected > 0. {
            assert!((m[6] - expected).abs() < 1e-4, "{name}");
        } else {
            assert!(m[6] > 0. && m[6] < 100000.);
        }
        if matches!(name, "extrude" | "cut" | "linked30" | "blind30") {
            let height = if name.ends_with("30") { 30. } else { 20. };
            for (a, b) in m.iter().zip([0., 0., 0., 100., 50., height]) {
                assert!((a - b).abs() < 1e-6);
            }
        }
        assert!(decode(&data[..n]).is_some(), "{name} STEP");
    }
}

#[tokio::test]
async fn revolve_cut_hollows_and_trims_a_fused_rod() {
    use serde_json::json;
    // XZ half profiles, turned about sketch Y (world Z).
    let half = |x0: i32, x1: i32, z0: i32, z1: i32| {
        json!({"plane":{"origin":[0,0,0],"normal":[0,-1,0]},
            "strokes":[{"kind":"rect","a":[x0,z0],"b":[x1,z1],"sides":6,"width":10,"sweep":90}]})
    };
    let turn = |kind: &str, value: i32, sketch: serde_json::Value| {
        json!({"kind":kind,"value":value,"axis":1,"sketch":sketch})
    };
    let build = |features: serde_json::Value| async move {
        generate(serde_json::from_value(json!({"features":features})).unwrap()).await
    };
    let pi = std::f64::consts::PI;
    let body = turn("revolve", 360, half(0, 30, 0, 50));
    let rod = json!({"kind":"curvedrod","value":0,"points":[[0,0,25,3],[25,0,25,3],[50,0,25,3]]});
    let (_, _, m) = build(json!([body, rod, turn("revolvecut", 360, half(0, 27, 3, 51))]))
        .await
        .unwrap();
    // Shell plus the rod outside R30. The stub left inside the cavity would add about 760 mm3.
    let expected = pi * (900. * 50. - 729. * 47.) + pi * 9. * 20.;
    assert!((m[6] - expected).abs() < 5., "{m:?}");
    assert!((m[3] - 50.).abs() < 1e-6 && m[7] == 1., "{m:?}");
    // A profile away from the axis turns into a ring groove, here only half way round.
    let (_, _, m) = build(json!([body, turn("revolvecut", 180, half(25, 31, 20, 24))]))
        .await
        .unwrap();
    assert!((m[6] - pi * (900. * 50. - (900. - 625.) * 4. / 2.)).abs() < 1e-4, "{m:?}");
    let missed = build(json!([body, turn("revolvecut", 360, half(40, 45, 0, 10))])).await;
    assert_eq!(missed.unwrap_err().1["code"], "CUT_NO_EFFECT");
    let first = build(json!([turn("revolvecut", 360, half(0, 30, 0, 50))])).await;
    assert_eq!(first.unwrap_err().1["code"], "INVALID_OPERATION");
}

#[tokio::test]
async fn curved_cut_bores_along_the_rod_that_made_the_part() {
    use serde_json::json;
    let bend = |kind: &str, radius: f64| {
        // A gentle arc in XZ, ends pushed past the rod so the bore is open.
        let points: Vec<_> = (-1..=9)
            .map(|i| {
                let t = f64::from(i) * 0.1;
                json!([100. * t.sin(), 0., 100. * (1. - t.cos()), radius])
            })
            .collect();
        let points = if kind == "curvedrod" { points[1..10].to_vec() } else { points };
        json!({"kind":kind,"value":0,"points":points})
    };
    let build = |features: serde_json::Value| async move {
        generate(serde_json::from_value(json!({"features":features})).unwrap()).await
    };
    let (_, _, m) = build(json!([bend("curvedrod", 10.), bend("curvedcut", 7.)])).await.unwrap();
    // A tube: annulus area times the 80 mm arc.
    let expected = std::f64::consts::PI * (100. - 49.) * 80.;
    assert!((m[6] - expected).abs() < expected * 0.005 && m[7] == 1., "{m:?}");
    let away = json!({"kind":"curvedcut","value":0,"points":[[0,50,0,2],[10,50,0,2],[20,50,0,2]]});
    let missed = build(json!([bend("curvedrod", 10.), away.clone()])).await;
    assert_eq!(missed.unwrap_err().1["code"], "CUT_NO_EFFECT");
    let first = build(json!([away])).await;
    assert_eq!(first.unwrap_err().1["code"], "INVALID_OPERATION");
}

#[tokio::test]
async fn bottom_finishes_follow_the_outline_across_coplanar_fuse_seams() {
    use serde_json::json;
    let rect = |a: [i32; 2], b: [i32; 2]| {
        json!({"plane":{"origin":[0,0,0],"normal":[0,0,1]},
            "strokes":[{"kind":"rect","a":a,"b":b,"sides":6,"width":10,"sweep":90}]})
    };
    for (kind, area) in [("chamfer", 0.5), ("fillet", 1. - std::f64::consts::PI / 4.)] {
        let part = json!({"features":[
            {"kind":"extrude","value":8,"sketch":rect([0,0],[20,20])},
            {"kind":"fuse","value":5,"sketch":rect([15,5],[25,15])},
            {"kind":kind,"edges":["zmin"],"value":1}
        ]});
        let (_, _, m) = generate(serde_json::from_value(part).unwrap()).await.unwrap();
        // Sweep along the 90 mm perimeter, allowing for overlap at corners.
        assert!((3450. - m[6] - 90. * area).abs() < 2., "{kind} {m:?}");
    }
}

#[tokio::test]
async fn a_joint_selection_rounds_only_where_fused_material_meets() {
    use serde_json::json;
    let sketch = |kind: &str, a: [i32; 2], b: [i32; 2], z: i32| {
        json!({"plane":{"origin":[0,0,z],"normal":[0,0,1]},
            "strokes":[{"kind":kind,"a":a,"b":b,"sides":6,"width":10,"sweep":90}]})
    };
    let build = |features: serde_json::Value| async move {
        generate(serde_json::from_value(json!({"features":features})).unwrap()).await
    };
    let plate = json!({"kind":"extrude","value":10,"sketch":sketch("rect",[-20,-20],[20,20],0)});
    let boss = json!({"kind":"fuse","value":10,"sketch":sketch("circle",[0,0],[5,0],10)});
    // A later cut elsewhere must not lose the remembered edges.
    let hole = json!({"kind":"cut","value":-10,"sketch":sketch("circle",[12,12],[15,12],10)});
    let round = json!({"kind":"fillet","value":2,"edges":["joint"]});
    let (_, _, plain) = build(json!([plate, boss, hole])).await.unwrap();
    let (_, _, m) = build(json!([plate, boss, hole, round])).await.unwrap();
    // Area (1 - pi/4) r^2 swept round the boss at its centroid radius.
    let pi = std::f64::consts::PI;
    let added = (1. - pi / 4.) * 4. * 2. * pi * (5. + 0.2234 * 2.);
    assert!((m[6] - plain[6] - added).abs() < added * 0.01, "{} {added}", m[6] - plain[6]);
    let rod = json!({"kind":"curvedrod","value":0,"points":[[0,0,5,4],[25,0,8,4],[40,0,20,4]]});
    let (_, _, plain) = build(json!([plate, rod])).await.unwrap();
    let (_, _, m) = build(json!([plate, rod, round])).await.unwrap();
    assert!(m[6] > plain[6] && m[7] == 1., "{m:?} {plain:?}");
    let none = build(json!([plate, round])).await;
    assert_eq!(none.unwrap_err().1["code"], "NO_MATCHING_EDGE");
}

#[tokio::test]
async fn a_ring_repeats_the_last_cut_or_join_and_symmetry_keeps_the_original() {
    use serde_json::json;
    let sketch = |a: [i32; 2], b: [i32; 2], z: i32| {
        json!({"plane":{"origin":[0,0,z],"normal":[0,0,1]},
            "strokes":[{"kind":"circle","a":a,"b":b,"sides":6,"width":10,"sweep":90}]})
    };
    let build = |features: serde_json::Value| async move {
        generate(serde_json::from_value(json!({"features":features})).unwrap()).await
    };
    let pi = std::f64::consts::PI;
    let disc = json!({"kind":"extrude","value":10,"sketch":sketch([0,0],[30,0],0)});
    let hole = json!({"kind":"cut","value":-10,"sketch":sketch([20,0],[23,0],10)});
    let ring = json!({"kind":"ring","count":6,"value":60,"axis":2});
    let (_, _, m) = build(json!([disc, hole, ring])).await.unwrap();
    assert!((m[6] - (pi * 900. * 10. - 6. * pi * 9. * 10.)).abs() < 1e-3, "{}", m[6]);
    let boss = json!({"kind":"fuse","value":5,"sketch":sketch([20,0],[23,0],10)});
    let round = json!({"kind":"fillet","value":1,"edges":["joint"]});
    let (_, _, sharp) = build(json!([disc, boss, ring])).await.unwrap();
    assert!((sharp[6] - (pi * 900. * 10. + 6. * pi * 9. * 5.)).abs() < 1e-3, "{}", sharp[6]);
    let (_, _, rounded) = build(json!([disc, boss, ring, round])).await.unwrap();
    // All six copies are joints, not just the first.
    let (_, _, one) = build(json!([disc, boss, round])).await.unwrap();
    let each = one[6] - (pi * 900. * 10. + pi * 9. * 5.);
    assert!((rounded[6] - sharp[6] - 6. * each).abs() < 6. * each * 0.01, "{each}");
    let alone = build(json!([disc, ring])).await;
    assert_eq!(alone.unwrap_err().1["code"], "INVALID_OPERATION");
    let half = json!({"kind":"extrude","value":10,"sketch":sketch([8,0],[18,0],0)});
    let both = json!({"kind":"symmetry","value":0,"axis":0});
    let (_, _, m) = build(json!([half, both])).await.unwrap();
    // Two radius-10 circles centred 16 apart, overlapping in the middle.
    let lens = 2. * 100. * (0.8_f64).acos() - 8. * (400_f64 - 256.).sqrt();
    assert!((m[6] - (2. * pi * 100. - lens) * 10.).abs() < 1e-3, "{}", m[6]);
    assert!((m[0] + 18.).abs() < 1e-3 && (m[3] - 18.).abs() < 1e-3, "{m:?}");
    // Copies keep their joints, so both sides get rounded.
    let plate = json!({"kind":"extrude","value":10,"sketch":sketch([0,0],[30,0],0)});
    let rib = json!({"kind":"fuse","value":5,"sketch":sketch([18,0],[21,0],10)});
    let (_, _, plain) = build(json!([plate, rib])).await.unwrap();
    let (_, _, one) = build(json!([plate, rib, round])).await.unwrap();
    let each = one[6] - plain[6];
    for (copy, value) in [("symmetry", 0), ("pattern", 80)] {
        let again = json!({"kind":copy,"value":value,"count":2,"axis":0});
        let (_, _, sharp) = build(json!([plate, rib, again])).await.unwrap();
        let (_, _, m) = build(json!([plate, rib, again, round])).await.unwrap();
        assert!((m[6] - sharp[6] - 2. * each).abs() < each * 0.02, "{copy} {} {each}", m[6] - sharp[6]);
    }
}

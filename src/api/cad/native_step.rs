use axum::{body::Bytes, http::StatusCode};

#[cfg(not(feature = "native-step"))]
pub(crate) async fn disk_packet(_: Bytes) -> Bytes {
    Bytes::new()
}

// Keep one large assembly only. Compare the bytes actually read, not path/mtime.
#[cfg(feature = "native-step")]
pub(crate) async fn disk_packet(source: Bytes) -> Bytes {
    use std::time::{Duration, Instant};
    struct Entry {
        source: Bytes,
        packet: Bytes,
        created: Instant,
        used: Instant,
    }
    static LAST: tokio::sync::Mutex<Option<Entry>> = tokio::sync::Mutex::const_new(None);
    const LIMIT: usize = 160 * 1024 * 1024;
    const TTL: Duration = Duration::from_secs(180);
    let mut cache = LAST.lock().await;
    if let Some(entry) = cache.as_mut() {
        if entry.used.elapsed() < TTL && entry.source == source {
            entry.used = Instant::now();
            return entry.packet.clone();
        }
    }
    *cache = None;
    let Ok(permit) = SLOT.acquire().await else {
        return Bytes::new();
    };
    let input = source.clone();
    let Ok(Some(raw)) = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        decode(&input)
    })
    .await
    else {
        return Bytes::new();
    };
    let packet = Bytes::from(raw);
    if source.len() + packet.len() <= LIMIT {
        let stamp = Instant::now();
        *cache = Some(Entry {
            source,
            packet: packet.clone(),
            created: stamp,
            used: stamp,
        });
        tokio::spawn(async move {
            let mut delay = TTL;
            loop {
                tokio::time::sleep(delay).await;
                let mut slot = LAST.lock().await;
                let Some(entry) = slot.as_ref() else { break };
                if entry.created != stamp {
                    break;
                }
                let elapsed = entry.used.elapsed();
                if elapsed >= TTL {
                    *slot = None;
                    break;
                }
                delay = TTL - elapsed;
            }
        });
    }
    packet
}

pub(crate) async fn available() -> &'static str {
    if cfg!(feature = "native-step") {
        "occt-v1"
    } else {
        "wasm"
    }
}

#[cfg(not(feature = "native-step"))]
pub(crate) async fn parse(_: Bytes) -> Result<Vec<u8>, StatusCode> {
    Err(StatusCode::NOT_IMPLEMENTED)
}

#[cfg(feature = "native-step")]
pub(crate) async fn parse(input: Bytes) -> Result<Vec<u8>, StatusCode> {
    // OCCT uses process-wide STEP settings. Do not mutate them concurrently.
    let permit = SLOT
        .try_acquire()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        decode(&input).ok_or(StatusCode::UNPROCESSABLE_ENTITY)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

#[cfg(feature = "native-step")]
fn decode(input: &[u8]) -> Option<Vec<u8>> {
    use std::ffi::c_void;
    unsafe extern "C" {
        fn mutis_step(
            data: *const u8,
            len: usize,
            context: *mut c_void,
            send: unsafe extern "C" fn(*mut c_void, *const u8, usize),
        ) -> bool;
    }
    unsafe extern "C" fn collect(context: *mut c_void, data: *const u8, len: usize) {
        // The bridge invokes this synchronously, before its output vector is dropped.
        unsafe {
            (*context.cast::<Vec<u8>>()).extend_from_slice(std::slice::from_raw_parts(data, len));
        }
    }
    if !input.trim_ascii_start().starts_with(b"ISO-10303-21;")
        || input
            .windows(13)
            .any(|s| s.eq_ignore_ascii_case(b"DOCUMENT_FILE"))
    {
        return None;
    }
    let mut output = Vec::<u8>::new();
    // Both slices stay alive for the call and no pointers are retained.
    let ok = unsafe {
        mutis_step(
            input.as_ptr(),
            input.len(),
            (&mut output as *mut Vec<u8>).cast(),
            collect,
        )
    };
    ok.then_some(output)
}

#[cfg(feature = "native-step")]
static SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    shape: Option<mutis_cad::Primitive>,
    #[serde(default)]
    features: Vec<mutis_cad::features::Feature>,
    #[serde(default)]
    placement: mutis_cad::Placement,
    transform: Option<[f64; 7]>,
}

impl Request {
    fn program(self) -> Result<Vec<f64>, StatusCode> {
        let mut p = mutis_cad::features::program(self.shape, self.placement, &self.features)
            .ok_or(StatusCode::BAD_REQUEST)?;
        mutis_cad::assembly::append_transform(&mut p, self.transform)
            .ok_or(StatusCode::BAD_REQUEST)?;
        Ok(p)
    }
}

#[cfg(not(feature = "native-step"))]
pub(crate) async fn overlap(_: axum::Json<[Request; 2]>) -> Result<axum::Json<f64>, StatusCode> {
    Err(StatusCode::NOT_IMPLEMENTED)
}
#[cfg(feature = "native-step")]
pub(crate) async fn overlap(
    axum::Json([left, right]): axum::Json<[Request; 2]>,
) -> Result<axum::Json<f64>, StatusCode> {
    let (a, b) = (left.program()?, right.program()?);
    let permit = SLOT
        .acquire()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        unsafe extern "C" {
            fn mutis_overlap(a: *const f64, na: usize, b: *const f64, nb: usize) -> f64;
        }
        // Both programs are borrowed only for the synchronous call.
        let volume = unsafe { mutis_overlap(a.as_ptr(), a.len(), b.as_ptr(), b.len()) };
        if volume.is_finite() && volume >= 0. {
            Ok(axum::Json(volume))
        } else {
            Err(StatusCode::UNPROCESSABLE_ENTITY)
        }
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

type Output = (Vec<u8>, usize, [f64; 7]);

pub(crate) async fn create(
    axum::Json(req): axum::Json<Request>,
) -> Result<impl axum::response::IntoResponse, StatusCode> {
    let p = req.program()?;
    use axum::response::IntoResponse;
    let (data, size, metrics) = match run(p).await {
        Ok(output) => output,
        Err((status, 0)) => return Err(status),
        Err((status, step)) => {
            return Ok((status, [("x-failed-feature", step.to_string())]).into_response());
        }
    };
    Ok((
        [
            ("x-step-size", size.to_string()),
            ("x-volume-mm3", metrics[6].to_string()),
        ],
        data,
    )
        .into_response())
}

#[cfg(not(feature = "native-step"))]
async fn run(_: Vec<f64>) -> Result<Output, (StatusCode, usize)> {
    Err((StatusCode::NOT_IMPLEMENTED, 0))
}

#[cfg(feature = "native-step")]
async fn run(p: Vec<f64>) -> Result<Output, (StatusCode, usize)> {
    let permit = SLOT
        .acquire()
        .await
        .map_err(|_| (StatusCode::SERVICE_UNAVAILABLE, 0))?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        build(p).map_err(|step| (StatusCode::UNPROCESSABLE_ENTITY, step))
    })
    .await
    .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, 0))?
}

#[cfg(feature = "native-step")]
fn build(p: Vec<f64>) -> Result<Output, usize> {
    use std::ffi::c_void;
    unsafe extern "C" {
        fn mutis_primitive(
            params: *const f64,
            count: usize,
            metrics: *mut f64,
            failed: *mut usize,
            ctx: *mut c_void,
            send: unsafe extern "C" fn(*mut c_void, *const u8, usize, *const u8, usize),
        ) -> bool;
    }
    unsafe extern "C" fn collect(
        ctx: *mut c_void,
        step: *const u8,
        n: usize,
        mesh: *const u8,
        m: usize,
    ) {
        // Both buffers are borrowed only for this synchronous callback.
        unsafe {
            let out = &mut *ctx.cast::<(Vec<u8>, usize)>();
            out.0.extend_from_slice(std::slice::from_raw_parts(step, n));
            out.1 = n;
            out.0.extend_from_slice(std::slice::from_raw_parts(mesh, m));
        }
    }
    let mut failed = 0;
    let mut metrics = [0.; 7];
    let mut out = (Vec::<u8>::new(), 0usize);
    // Length-delimited feature program, seven outputs. No pointers escape the call.
    let ok = unsafe {
        mutis_primitive(
            p.as_ptr(),
            p.len(),
            metrics.as_mut_ptr(),
            &mut failed,
            std::ptr::from_mut(&mut out).cast(),
            collect,
        )
    };
    ok.then_some((out.0, out.1, metrics)).ok_or(failed)
}

#[cfg(all(test, feature = "native-step"))]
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
    let requests = [
        (
            "plate",
            json!(plate),
            (500. * 300. - (4. - pi) * 225. - 100. * pi) * 5.,
        ),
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
            assert_eq!(
                result.unwrap_err(),
                if name == "open" { 1 } else { 2 },
                "{name}"
            );
            continue;
        }
        let (data, n, m) = result.unwrap_or_else(|step| panic!("{name} failed at {step}"));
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

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn primitives_round_trip() {
    use mutis_cad::{Placement, Primitive};
    use std::f64::consts::PI;
    for (shape, volume) in [
        (
            Primitive::Box {
                length: 100.,
                width: 50.,
                height: 20.,
            },
            100000.,
        ),
        (
            Primitive::Cylinder {
                radius: 10.,
                height: 30.,
            },
            3000. * PI,
        ),
        (
            Primitive::Cone {
                radius: 10.,
                height: 30.,
            },
            1000. * PI,
        ),
        (Primitive::Sphere { radius: 3. }, 36. * PI),
    ] {
        let (bytes, n, m) = run(shape.parameters(Placement::default()).unwrap().to_vec())
            .await
            .unwrap();
        println!("bounds and volume: {m:?}");
        assert!((m[6] - volume).abs() < 1e-6);
        if matches!(shape, Primitive::Box { .. }) {
            tests::check_cube_packet(&bytes[n..]);
            for (a, b) in m.iter().zip([0., 0., 0., 100., 50., 20.]) {
                assert!((a - b).abs() < 1e-6);
            }
        }
        assert!(bytes[..n].starts_with(b"ISO-10303-21;"));
        assert!(bytes[n..].starts_with(&1u32.to_le_bytes()));
        let _permit = SLOT.acquire().await.unwrap();
        let round_trip = decode(&bytes[..n]).unwrap();
        assert!(round_trip.len() > 100);
        if matches!(shape, Primitive::Box { .. }) {
            tests::check_cube_packet(&round_trip);
        }
    }
}

#[tokio::test]
async fn primitive_invalid_radius() {
    let req = Request {
        transform: None,
        shape: Some(mutis_cad::Primitive::Sphere { radius: -1. }),
        features: vec![],
        placement: Default::default(),
    };
    assert!(matches!(
        create(axum::Json(req)).await,
        Err(StatusCode::BAD_REQUEST)
    ));
}

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn contours_make_holes_and_separate_bodies() {
    use serde_json::{Value, json};
    use std::f64::consts::PI;
    let stroke = |kind: &str, a: [f64; 2], b: [f64; 2], grid: Option<[f64; 4]>| json!({"kind":kind,"a":a,"b":b,"sides":6,"width":1,"sweep":90,"grid":grid});
    let sketch = |strokes: Vec<Value>| json!({"plane":{"origin":[0,0,0],"normal":[0,0,1]},"strokes":strokes});
    async fn volume(features: Value) -> Result<f64, StatusCode> {
        let request: Request = serde_json::from_value(json!({"features":features})).unwrap();
        run(request.program()?)
            .await
            .map(|(_, _, m)| m[6])
            .map_err(|e| e.0)
    }
    let extrude =
        |strokes: Vec<Value>| json!([{"kind":"extrude","value":10,"sketch":sketch(strokes)}]);
    let plate = stroke("rect", [0., 0.], [100., 50.], None);
    let hole = stroke("circle", [20., 15.], [25., 15.], None);
    let grid = stroke("circle", [20., 15.], [25., 15.], Some([4., 2., 20., 20.]));
    let disc = PI * 25. * 10.;
    for (strokes, expected) in [
        (vec![plate.clone(), hole.clone()], 50_000. - disc),
        // The outline is the outer contour, not the first one listed.
        (vec![hole.clone(), plate.clone()], 50_000. - disc),
        (vec![plate.clone(), grid.clone()], 50_000. - 8. * disc),
        // Separate contours are separate bodies: slats from one stroke.
        (
            vec![stroke("rect", [0., 0.], [2., 50.], Some([10., 1., 8., 0.]))],
            10. * 1000.,
        ),
    ] {
        let got = volume(extrude(strokes)).await.unwrap();
        assert!((got - expected).abs() < 1e-3, "{got} != {expected}");
    }
    let mut bolted = extrude(vec![plate.clone()]);
    bolted
        .as_array_mut()
        .unwrap()
        .push(json!({"kind":"cut","value":10,"sketch":sketch(vec![grid.clone()])}));
    assert!((volume(bolted).await.unwrap() - (50_000. - 8. * disc)).abs() < 1e-3);
    // A perforated panel: hundreds of holes from one stroke.
    let started = std::time::Instant::now();
    let panel = vec![
        stroke("rect", [0., 0.], [390., 230.], None),
        stroke(
            "polygon",
            [12., 12.],
            [16., 12.],
            Some([31., 18., 12., 12.]),
        ),
    ];
    let got = volume(extrude(panel)).await.unwrap();
    assert!(got > 0. && got < 390. * 230. * 10.);
    println!("558 octagon holes: {:?}", started.elapsed());
    for (columns, rows) in [(10., 10.), (20., 10.), (20., 20.)] {
        let started = std::time::Instant::now();
        let panel = vec![
            stroke("rect", [0., 0.], [390., 230.], None),
            stroke(
                "circle",
                [12., 12.],
                [15., 12.],
                Some([columns, rows, 18., 11.]),
            ),
        ];
        volume(extrude(panel)).await.unwrap();
        println!("{} round holes: {:?}", columns * rows, started.elapsed());
    }
    // A rounded frame: outline and opening are each four lines and four arcs.
    let rounded = |x: f64, y: f64, w: f64, h: f64, r: f64| {
        let (x1, y1) = (x + w, y + h);
        let arc = |centre: [f64; 2], start: [f64; 2]| stroke("arc", centre, start, None);
        let line = |a: [f64; 2], b: [f64; 2]| stroke("line", a, b, None);
        vec![
            line([x + r, y], [x1 - r, y]),
            arc([x1 - r, y + r], [x1 - r, y]),
            line([x1, y + r], [x1, y1 - r]),
            arc([x1 - r, y1 - r], [x1, y1 - r]),
            line([x1 - r, y1], [x + r, y1]),
            arc([x + r, y1 - r], [x + r, y1]),
            line([x, y1 - r], [x, y + r]),
            arc([x + r, y + r], [x, y + r]),
        ]
    };
    let area = |w: f64, h: f64, r: f64| w * h - (4. - PI) * r * r;
    let frame = [
        rounded(0., 0., 430., 260., 55.),
        rounded(30., 30., 370., 200., 30.),
    ]
    .concat();
    let got = volume(extrude(frame)).await.unwrap();
    assert!((got - (area(430., 260., 55.) - area(370., 200., 30.)) * 10.).abs() < 1e-2);
    // A tube along a path: the profile keeps its hole.
    let section = sketch(vec![
        stroke("circle", [0., 0.], [10., 0.], None),
        stroke("circle", [0., 0.], [8., 0.], None),
    ]);
    let path = json!({"plane":{"origin":[0,0,0],"normal":[0,-1,0]},"strokes":[stroke("line", [0., 0.], [0., 100.], None)]});
    let got = volume(json!([{"kind":"sweep","value":0,"sketch":section,"second":path}]))
        .await
        .unwrap();
    assert!((got - 3600. * PI).abs() < 1e-2, "{got}");
    for bad in [
        // Crossing contours.
        vec![hole.clone(), stroke("circle", [26., 15.], [31., 15.], None)],
        vec![
            plate.clone(),
            stroke("circle", [100., 25.], [105., 25.], None),
        ],
        // A contour inside a hole.
        vec![
            plate.clone(),
            stroke("circle", [50., 25.], [70., 25.], None),
            stroke("circle", [50., 25.], [55., 25.], None),
        ],
        // An open line next to a closed outline.
        vec![plate.clone(), stroke("line", [10., 10.], [20., 10.], None)],
        // A grid on an open stroke.
        vec![stroke("line", [0., 0.], [10., 0.], Some([2., 1., 20., 0.]))],
    ] {
        assert!(volume(extrude(bad.clone())).await.is_err(), "{bad:?}");
    }
}

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn primitive_api_response() {
    use axum::{handler::Handler, response::IntoResponse};
    let pair = serde_json::json!([
        {"shape":{"kind":"box","length":10,"width":20,"height":30}},
        {"shape":{"kind":"box","length":10,"width":20,"height":30},
        "transform":[20,0,0,0,0,0.7071067811865476,0.7071067811865476]}
    ]);
    for (rotation, status) in [
        (0.7071067811865476, StatusCode::OK),
        (0., StatusCode::BAD_REQUEST),
    ] {
        let mut body = pair.clone();
        body[1]["transform"][6] = serde_json::json!(rotation);
        let request = axum::http::Request::post("/api/cad/overlap")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(body.to_string()))
            .unwrap();
        let response = overlap.call(request, ()).await.into_response();
        assert_eq!(response.status(), status);
        if status == StatusCode::OK {
            let bytes = axum::body::to_bytes(response.into_body(), 256)
                .await
                .unwrap();
            let volume: f64 = serde_json::from_slice(&bytes).unwrap();
            assert!((volume - 3000.).abs() < 1e-6);
        }
    }
    let req = axum::http::Request::post("/api/cad/primitive")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"shape":{"kind":"box","length":100,"width":50,"height":20}}"#,
        ))
        .unwrap();
    let response = create.call(req, ()).await.into_response();
    assert_eq!(response.status(), StatusCode::OK);
    let size: usize = response.headers()["x-step-size"]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    let data = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    assert!(data[..size].starts_with(b"ISO-10303-21;"));
    tests::check_cube_packet(&data[size..]);
}

#[cfg(test)]
mod tests {
    #[cfg(feature = "native-step")]
    #[tokio::test]
    #[ignore = "set MUTIS_BENCH_STEP to a local STEP assembly"]
    async fn benchmark_disk_preview() {
        use axum::{body::to_bytes, extract::Query};
        let path = std::env::var("MUTIS_BENCH_STEP").unwrap();
        let query = serde_json::from_value(serde_json::json!({"path":path,"native":true})).unwrap();
        let start = std::time::Instant::now();
        let response = crate::api::folder::read_model(Query(query)).await.unwrap();
        let n: usize = response.headers()["x-step-source-length"]
            .to_str()
            .unwrap()
            .parse()
            .unwrap();
        let bytes = to_bytes(response.into_body(), 768 * 1024 * 1024)
            .await
            .unwrap();
        eprintln!(
            "Native disk preview {:?}, source {n}, packet {}",
            start.elapsed(),
            bytes.len() - n
        );
        assert!(bytes.len() > n);
        assert_eq!(bytes[..n], std::fs::read(&path).unwrap());
        let query = serde_json::from_value(serde_json::json!({"path":path,"native":true})).unwrap();
        let start = std::time::Instant::now();
        let response = crate::api::folder::read_model(Query(query)).await.unwrap();
        let repeat = to_bytes(response.into_body(), 768 * 1024 * 1024)
            .await
            .unwrap();
        eprintln!("Repeated disk preview {:?}", start.elapsed());
        assert!(bytes == repeat);
        assert!(
            super::disk_packet(axum::body::Bytes::from_static(b"invalid"))
                .await
                .is_empty()
        );
        if let Ok(out) = std::env::var("MUTIS_BENCH_PACKET") {
            use std::io::Write;
            std::fs::File::create_new(out)
                .unwrap()
                .write_all(&bytes[n..])
                .unwrap();
        }
    }

    #[cfg(feature = "native-step")]
    #[tokio::test]
    async fn imports_cube_with_occt() {
        let _permit = super::SLOT.acquire().await.unwrap();
        let source = include_bytes!(
            "../../../web/node_modules/occt-import-js/test/testfiles/cube-fcstd/cube.step"
        );
        let packet = super::decode(source).expect("read native STEP cube");
        assert_eq!(packet[..4], 1u32.to_le_bytes());
        check_cube_packet(&packet);
    }

    #[cfg(feature = "native-step")]
    pub(super) fn check_cube_packet(packet: &[u8]) {
        // Exercise the binary contract with the actual Preview decoder.
        use std::io::Write;
        use std::process::{Command, Stdio};
        let mut node = Command::new("node")
            .args(["-e", r#"
                global.self = global;
                require('./web/public/native-step.js');
                const data = require('node:fs').readFileSync(0);
                const { meshes } = decodeNativeStep(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
                const assert = require('node:assert/strict');
                assert.equal(meshes.length, 1);
                assert.equal(meshes[0].brep_faces.length, 6);
                assert.equal(meshes[0].index.array.length, 36);
                assert.ok(meshes[0].attributes.position.array.every(Number.isFinite));
            "#])
            .stdin(Stdio::piped())
            .spawn().unwrap();
        node.stdin.take().unwrap().write_all(packet).unwrap();
        assert!(node.wait().unwrap().success());
    }

    #[tokio::test]
    async fn engine_matches_build() {
        assert_eq!(
            super::available().await == "occt-v1",
            cfg!(feature = "native-step")
        );
        assert!(
            super::parse(axum::body::Bytes::from_static(b"bad"))
                .await
                .is_err()
        );
    }
}

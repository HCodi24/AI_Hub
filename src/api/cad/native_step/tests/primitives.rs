use super::*;

#[cfg(feature = "native-step")]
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
            check_cube_packet(&bytes[n..]);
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
            check_cube_packet(&round_trip);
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

#[cfg(feature = "native-step")]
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

#[cfg(feature = "native-step")]
#[tokio::test]
async fn primitive_api_response() {
    use axum::{handler::Handler, response::IntoResponse};
    for (failed,expected) in [(0,422),(1,200),(2,422)] {
        let body=serde_json::json!({"failed":failed,"request":{
            "shape":{"kind":"box","length":100,"width":50,"height":20},
            "features":[{"kind":"invalid"}]}});
        let req=axum::http::Request::post("/api/cad/preview-step")
            .header("content-type","application/json")
            .body(axum::body::Body::from(body.to_string())).unwrap();
        let response=preview_step.call(req,()).await;
        assert_eq!(response.status().as_u16(),expected);
        if expected==200 { assert!(response.headers().contains_key("x-bounds-mm")); }
    }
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
    let bounds: Vec<f64> = response.headers()["x-bounds-mm"].to_str().unwrap()
        .split(',').map(|v| v.parse().unwrap()).collect();
    assert_eq!(bounds.len(), 6);
    let input = serde_json::json!({"parts":[{"id":"box","bounds":bounds}],"expected":[100,50,20]});
    let check = crate::api::cad::dimensions::check(axum::Json(serde_json::from_value(input).unwrap())).await.unwrap();
    assert_eq!(check.0["status"], "built");
    let size: usize = response.headers()["x-step-size"]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    let data = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    assert!(data[..size].starts_with(b"ISO-10303-21;"));
    check_cube_packet(&data[size..]);
}

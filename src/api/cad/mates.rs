use serde_json::Value;
pub(super) mod groups;
type V = [f64; 3];
type Q = [f64; 4];
type Frame = (V, Q);

fn mul([a, b, c, d]: Q, [x, y, z, w]: Q) -> Q {
    [
        d * x + a * w + b * z - c * y,
        d * y - a * z + b * w + c * x,
        d * z + a * y - b * x + c * w,
        d * w - a * x - b * y - c * z,
    ]
}
fn inv([x, y, z, w]: Q) -> Q {
    [-x, -y, -z, w]
}
fn compose((t, q): Frame, ([x, y, z], r): Frame) -> Frame {
    let v = mul(mul(q, [x, y, z, 0.]), inv(q));
    (std::array::from_fn(|i| t[i] + v[i]), mul(q, r))
}
fn rot(axis: usize, radians: f64) -> Q {
    let (s, c) = (radians / 2.).sin_cos();
    let mut q = [0., 0., 0., c];
    q[axis] = s;
    q
}
fn vector(v: &Value) -> Option<V> {
    let xyz: V = serde_json::from_value(v.clone()).ok()?;
    xyz.iter().all(|n| n.abs() <= 1e7).then_some(xyz)
}
fn frame(p: &Value, sketches: &[Value]) -> Option<Frame> {
    if !p["shape"].is_null() {
        return Some((vector(&p["xyz"])?, rot(2, p["yaw"].as_f64()?)));
    }
    let id = &p["features"][0]["sketch"];
    let origin = match sketches.iter().find(|s| &s["id"] == id) {
        Some(s) => vector(&s["plane"]["origin"])?,
        None => [0.; 3],
    };
    Some((origin, rot(2, 0.)))
}
// A mounted offset is relative to the parent frame, not the world origin.
pub(super) fn panel_offset(
    parts: &[Value],
    sketches: &[Value],
    parent: usize,
    child: usize,
    pivot: V,
    normal: V,
    gap: f64,
    angle: f64,
) -> Option<V> {
    let (base, q) = world(parts, sketches, parent, 0)?;
    if q[..3].iter().any(|v| v.abs() > 1e-8) {
        return None;
    }
    let part = &parts[child];
    if part["yaw"].as_f64()? != 0. {
        return None;
    }
    let (mut anchor, _) = frame(part, sketches)?;
    if part["shape"].is_null() {
        let xyz = vector(&part["xyz"])?;
        for k in 0..3 {
            anchor[k] += xyz[k];
        }
    }
    let relative = std::array::from_fn(|k| anchor[k] - pivot[k]);
    let (pos, _) = compose((pivot, rot(0, angle)), (relative, rot(2, 0.)));
    Some(std::array::from_fn(|k| pos[k] - gap * normal[k] - base[k]))
}

fn world(parts: &[Value], sketches: &[Value], i: usize, depth: usize) -> Option<Frame> {
    if depth >= parts.len() {
        return None;
    }
    let p = &parts[i];
    let m = &p["mount"];
    if m.is_null() {
        let local = frame(p, sketches)?;
        if p["shape"].is_null() {
            let placement = (vector(&p["xyz"])?, rot(2, p["yaw"].as_f64()?));
            return Some(compose(placement, local));
        }
        return Some(local);
    }
    let mut t = vector(&m["offset"])?;
    let mut r = vector(&m["rotation"])?;
    let kind = m["kind"].as_str()?;
    let mut base = ([0.; 3], rot(2, 0.));
    if kind != "free" {
        if m["fixed"].as_bool()? {
            return None;
        }
        let parent = m["parent"].as_str()?;
        let j = parts.iter().position(|p| p["id"] == parent)?;
        base = world(parts, sketches, j, depth + 1)?;
        r[0] = 0.;
        r[1] = 0.;
        match kind {
            "concentric" => {
                t[0] = 0.;
                t[1] = 0.
            }
            "plane" => t[2] = 0.,
            "distance" => t[2] = m["value"].as_f64()?,
            "angle" => r = [m["value"].as_f64()?, 0., 0.],
            _ => return None,
        }
    }
    Some(compose(base, (t, orientation(r))))
}
fn orientation(r: V) -> Q {
    let [x, y, z] = r.map(f64::to_radians);
    mul(mul(rot(2, z), rot(1, y)), rot(0, x))
}
pub(super) fn transform(parts: &[Value], sketches: &[Value], i: usize) -> Option<[f64; 7]> {
    let (t, q) = frame(&parts[i], sketches)?;
    let (pos, r) = world(parts, sketches, i, 0)?;
    let delta = mul(r, inv(q));
    let ([x, y, z], [a, b, c, d]) = compose((pos, delta), (t.map(|x| -x), rot(2, 0.)));
    Some([x, y, z, a, b, c, d])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    #[test]
    fn mates_and_cycles() {
        let mut p = [
            json!({"id":"a","shape":{},"xyz":[10,20,30],"yaw":0}),
            json!({"id":"b","shape":{},"xyz":[0,0,0],"yaw":0,"mount":{"parent":"a","fixed":false,"offset":[2,3,5],"rotation":[0,0,0],"value":7}}),
        ];
        for (kind, xyz) in [
            ("distance", [12., 23., 37.]),
            ("plane", [12., 23., 30.]),
            ("concentric", [10., 20., 35.]),
            ("angle", [12., 23., 35.]),
        ] {
            p[1]["mount"]["kind"] = json!(kind);
            assert_eq!(transform(&p, &[], 1).unwrap()[..3], xyz);
        }
        p[0]["mount"] = json!({"kind":"free","offset":[50,10,5],"rotation":[0,0,90]});
        let t = transform(&p, &[], 1).unwrap();
        assert!((t[0] - 47.).abs() < 1e-8 && (t[1] - 12.).abs() < 1e-8);
        p[0]["mount"] = p[1]["mount"].clone();
        p[0]["mount"]["parent"] = json!("b");
        assert!(transform(&p, &[], 1).is_none());
    }
    #[cfg(feature = "native-step")]
    #[tokio::test]
    async fn collision_uses_real_placement() {
        let p = json!({"id":"a","shape":{"kind":"box","length":10,"width":10,"height":5},"xyz":[0,0,0],"yaw":0});
        let mut b = p.clone();
        b["id"] = json!("b");
        b["mount"] = json!({"kind":"free","offset":[5,0,0],"rotation":[0,0,0]});
        let input = serde_json::from_value(json!({"parts":[p,b],"only":0})).unwrap();
        let hits = super::super::project_build::collisions(axum::Json(input))
            .await
            .unwrap()
            .0;
        assert!((hits[0]["volume"].as_f64().unwrap() - 250.).abs() < 1e-5);
    }
}

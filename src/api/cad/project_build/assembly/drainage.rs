use super::*;

pub(super) fn names(p: &Value, terms: &[&str]) -> bool {
    let name = p["name"].as_str().unwrap_or("").to_lowercase();
    terms.iter().any(|s| name.contains(s))
}
pub(super) fn filter(p: &Value) -> bool {
    names(
        p,
        &[
            "lưới lọc",
            "lưới chắn",
            "lưới thoát",
            "nắp lọc",
            "strainer",
            "grille",
            "filter mesh",
            "drain screen",
        ],
    )
}
pub(super) fn pipe(p: &Value) -> bool {
    !filter(p)
        && names(
            p,
            &[
                "ống thoát",
                "ống tràn",
                "ống xả",
                "ống đứng",
                "drain",
                "overflow",
                "standpipe",
            ],
        )
}

// Automatic mounts require an upright circular base whose local origin is the axis.
// A name or a square bounding box alone cannot establish that.
pub(super) fn upright(input: &Input, i: usize, b: &Bounds) -> bool {
    let p = &input.parts[i];
    if !p["mount"].is_null() || (span(b, 0) - span(b, 1)).abs() > EPS {
        return false;
    }
    let origin = if p["shape"]["kind"] == "cylinder" {
        &p["xyz"]
    } else {
        let f = &p["features"][0];
        if f["kind"] != "extrude" {
            return false;
        }
        let Some(s) = input.sketch(&f["sketch"]) else {
            return false;
        };
        if s["plane"]["normal"][2]
            .as_f64()
            .is_none_or(|z| z.abs() < 0.9999999)
            || !list(&s["strokes"]).iter().any(|v| {
                v["kind"] == "circle"
                    && v["a"][0].as_f64() == Some(0.)
                    && v["a"][1].as_f64() == Some(0.)
            })
        {
            return false;
        }
        if p["yaw"].as_f64() != Some(0.) {
            return false;
        }
        return (0..2).all(|k| {
            s["plane"]["origin"][k]
                .as_f64()
                .zip(p["xyz"][k].as_f64())
                .is_some_and(|(x, shift)| (x + shift - center(b, k)).abs() <= EPS)
        });
    };
    (0..2).all(|k| {
        origin[k]
            .as_f64()
            .is_some_and(|x| (x - center(b, k)).abs() <= EPS)
    })
}

// Only infer a seat from one nearby circular cut crossing the seating plane.
pub(super) fn drain_offset(input: &Input, base: usize, b: &Bounds) -> Option<f64> {
    let p = &input.parts[base];
    if !p["mount"].is_null()
        || p["yaw"].as_f64() != Some(0.)
        || !(0..3).all(|k| p["xyz"][k].as_f64() == Some(0.))
    {
        return None;
    }
    let mut nearby = list(&p["features"])
        .iter()
        .filter_map(|f| {
            if f["kind"] != "cut" {
                return None;
            }
            let s = input.sketch(&f["sketch"])?;
            if s["plane"]["normal"][2].as_f64()? != 1. {
                return None;
            }
            if f["support"] != "through" {
                if f["support"] == "end" {
                    return None;
                }
                let z = s["plane"]["origin"][2].as_f64()?;
                let end = z + f["value"].as_f64()?;
                if b[2] < z.min(end) - EPS || b[2] > z.max(end) + EPS {
                    return None;
                }
            }
            Some(s)
        })
        .flat_map(|s| {
            list(&s["strokes"]).iter().filter_map(move |c| {
                if c["kind"] != "circle" || !c["grid"].is_null() || c["construction"] == true {
                    return None;
                }
                let delta = |k: usize| {
                    Some(s["plane"]["origin"][k].as_f64()? + c["a"][k].as_f64()? - center(b, k))
                };
                let distance = delta(0)?.hypot(delta(1)?);
                (distance < span(b, 0) * 0.5).then_some(distance)
            })
        });
    let distance = nearby.next()?;
    nearby.next().is_none().then_some(distance)
}

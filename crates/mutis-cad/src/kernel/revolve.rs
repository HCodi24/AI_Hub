use crate::sketch::{Kind, Sketch, Stroke};

fn distance(a: [f64; 2], b: [f64; 2]) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

// Work on the kernel input only. Never edit the stored parametric sketch.
pub(super) fn adjust(s: &Sketch, axis: usize) -> Option<Vec<Stroke>> {
    if s.preserve_profile || !s.constraints.is_empty() {
        return None;
    }
    let radial = 1 - axis;
    let mut strokes = s.strokes.clone();
    let mut changed = false;
    for i in 1..strokes.len().saturating_sub(1) {
        let (prev, arc, line) = (&strokes[i - 1], &strokes[i], &strokes[i + 1]);
        if (prev.kind, arc.kind, line.kind) != (Kind::Line, Kind::Arc, Kind::Line)
            || prev.construction
            || arc.construction
            || line.construction
            || distance(prev.b, arc.b) > 1e-7
            || arc.sweep.abs() >= 360.
            || (0..2).any(|k| s.bound_fields.contains(&format!("strokes.{}.a.{k}", i + 1)))
        {
            continue;
        }
        let [x, y] = arc.a;
        let (dx, dy) = (arc.b[0] - x, arc.b[1] - y);
        let angle = arc.sweep.to_radians();
        let (sin, cos) = angle.sin_cos();
        let mut end = [x + dx * cos - dy * sin, y + dx * sin + dy * cos];
        let radius = dx.hypot(dy);
        // At most 10 microns and 2% of either neighbouring segment.
        let limit = 0.01_f64
            .min(0.02 * distance(line.a, line.b))
            .min(0.02 * radius * angle.abs());
        let gap = distance(end, line.a);
        if gap > limit
            || strokes[..i].iter().any(|e| {
                !e.construction
                    && match e.kind {
                        Kind::Line => distance(e.a, end) < 1e-7,
                        Kind::Arc => distance(e.b, end) < 1e-7,
                        _ => false,
                    }
            })
        {
            continue;
        }
        let mut sweep = arc.sweep;
        if line.a[radial] == 0. && line.b[radial] == 0. && arc.a[radial] == 0. {
            // End a spherical cap on the axis without changing its radius.
            if s.bound_fields.contains(&format!("strokes.{i}.sweep")) || arc.sweep.abs() > 180. {
                continue;
            }
            let mut pole = arc.a;
            pole[axis] += (end[axis] - arc.a[axis]).signum() * radius;
            if distance(pole, line.a) > limit || distance(pole, end) > limit {
                continue;
            }
            let (u, v) = (pole[0] - x, pole[1] - y);
            sweep = (dx * v - dy * u).atan2(dx * u + dy * v).to_degrees();
            if sweep * arc.sweep <= 0. || (sweep - arc.sweep).abs() > 1. {
                continue;
            }
            end = pole;
        } else if end[radial] * line.a[radial] <= 0. {
            continue;
        }
        if distance(end, line.b) < 0.0001 || (gap < 1e-9 && sweep == arc.sweep) {
            continue;
        }
        strokes[i].sweep = sweep;
        strokes[i + 1].a = end;
        changed = true;
    }
    changed.then_some(strokes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn sketch(points: [[f64; 2]; 5], sweep: f64) -> Sketch {
        let [start, rim, center, next, finish] = points;
        let stroke = |kind: &str, a: [f64; 2], b: [f64; 2]| {
            json!({
                "kind":kind,"a":a,"b":b,"width":1,"sides":6,"sweep":sweep
            })
        };
        serde_json::from_value(json!({
            "plane":{"origin":[0,0,0],"normal":[0,0,1]},
            "strokes":[stroke("line",start,rim),stroke("arc",center,rim),stroke("line",next,finish)]
        }))
        .unwrap()
    }

    #[test]
    fn joins_only_small_unlocked_gaps() {
        let mut s = sketch(
            [[1., 0.], [11., 0.], [11., 10.], [21.005, 10.], [21., 20.]],
            90.,
        );
        assert_eq!(adjust(&s, 1).unwrap()[2].a, [21., 10.]);
        assert_eq!(s.strokes[2].a, [21.005, 10.]);
        s.preserve_profile = true;
        assert!(adjust(&s, 1).is_none());
        s.preserve_profile = false;
        s.bound_fields.insert("strokes.2.a.0".into());
        assert!(adjust(&s, 1).is_none());
        s.bound_fields.clear();
        s.strokes[2].a[0] = 21.02;
        assert!(adjust(&s, 1).is_none());
        s.strokes[2].a[0] = 21.005;
        s.strokes[2].b[1] = 10.01;
        assert!(adjust(&s, 1).is_none());
    }

    #[test]
    fn pole_preserves_radius_on_both_axes() {
        for axis in [0, 1] {
            let mut rim = [0.; 2];
            rim[1 - axis] = 10.;
            let mut pole = [0.; 2];
            pole[axis] = 10.;
            let sign = if axis == 1 { 1. } else { -1. };
            let mut s = sketch([[0.; 2], rim, [0.; 2], pole, [0.; 2]], sign * 90.003);
            let fixed = adjust(&s, axis).unwrap();
            assert_eq!(fixed[1].sweep, sign * 90.);
            assert_eq!(fixed[2].a, pole);
            s.strokes[1].sweep = sign * 93.;
            assert!(adjust(&s, axis).is_none());
        }
    }
}

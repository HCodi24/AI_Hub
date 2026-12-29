//! Conservative candidates for failed planar profiles. The caller must rebuild
//! the entire part with the normal validator and OCCT before accepting one.
use super::{Kind, Sketch, Stroke};

// Millimetres, matching the solver residual and OCCT contour contact threshold.
const TOL: f64 = 1e-6;
type Point = [f64; 2];

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Repair {
    strokes: Vec<Stroke>,
    removed: usize,
    joined: usize,
    max_shift_mm: f64,
}

fn distance(a: Point, b: Point) -> f64 {
    (a[0] - b[0]).hypot(a[1] - b[1])
}

fn bounds(lines: &[Stroke]) -> [Point; 2] {
    let mut lo = lines[0].a;
    let mut hi = lo;
    for p in lines.iter().flat_map(|s| [s.a, s.b]) {
        for k in 0..2 {
            lo[k] = lo[k].min(p[k]);
            hi[k] = hi[k].max(p[k]);
        }
    }
    [lo, hi]
}

// A circular contour must be strictly inside the single outer polygon.
// Keep a margin larger than any endpoint motion. Never move or resize a hole.
fn inside(lines: &[Stroke], circle: &Stroke) -> bool {
    let [x, y] = circle.a;
    let radius = distance(circle.a, circle.b);
    let mut odd = false;
    for s in lines {
        let [u, v] = s.a;
        let dx = s.b[0] - u;
        let dy = s.b[1] - v;
        let t = (((x - u) * dx + (y - v) * dy) / (dx * dx + dy * dy)).clamp(0., 1.);
        if distance([u + t * dx, v + t * dy], circle.a) <= radius + 2. * TOL {
            return false;
        }
        if (v > y) != (s.b[1] > y) && x < u + (y - v) * dx / dy {
            odd = !odd;
        }
    }
    odd
}

impl Sketch {
    pub(crate) fn repair(&self) -> Option<Repair> {
        if !self.constraints.is_empty() || !self.valid() {
            return None;
        }
        let mut lines: Vec<Stroke> = Vec::new();
        let mut holes = Vec::new();
        let mut removed = 0;
        for s in &self.strokes {
            if s.construction || s.grid.is_some() {
                return None;
            }
            match s.kind {
                Kind::Circle => holes.push(s.clone()),
                Kind::Line => {
                    // Near-parallel edges are not duplicates, even within tolerance.
                    if lines
                        .iter()
                        .any(|e| (e.a == s.a && e.b == s.b) || (e.a == s.b && e.b == s.a))
                    {
                        removed += 1;
                    } else {
                        lines.push(s.clone());
                    }
                }
                _ => return None,
            }
        }
        if lines.len() < 3 {
            return None;
        }
        let extent = bounds(&lines);
        let points: Vec<_> = lines.iter().flat_map(|s| [s.a, s.b]).collect();
        let mut mate = vec![None; points.len()];
        for (i, &p) in points.iter().enumerate() {
            for (j, &q) in points.iter().enumerate().skip(i + 1) {
                if distance(p, q) > TOL {
                    continue;
                }
                if i / 2 == j / 2 || mate[i].is_some() || mate[j].is_some() {
                    return None;
                }
                mate[i] = Some(j);
                mate[j] = Some(i);
            }
        }
        let mut ordered = Vec::with_capacity(lines.len());
        let mut used = vec![false; lines.len()];
        let (mut joined, mut max_shift_mm) = (0, 0_f64);
        let mut start = 0;
        for _ in 0..lines.len() {
            if used[start / 2] {
                return None;
            } // a second independent loop
            used[start / 2] = true;
            let mut edge = lines[start / 2].clone();
            let end = start ^ 1;
            edge.a = points[start];
            edge.b = points[end];
            start = mate[end]?;
            let shift = distance(edge.b, points[start]);
            if shift > 0. {
                joined += 1;
                max_shift_mm = max_shift_mm.max(shift);
                edge.b = points[start];
            }
            if !edge.valid()
                || (distance(edge.a, edge.b) - distance(points[end], edge.a)).abs() > TOL
            {
                return None;
            }
            ordered.push(edge);
        }
        if start != 0 || bounds(&ordered) != extent || holes.iter().any(|h| !inside(&ordered, h)) {
            return None;
        }
        let origin = ordered[0].a;
        let area2: f64 = ordered
            .iter()
            .map(|e| {
                (e.a[0] - origin[0]) * (e.b[1] - origin[1])
                    - (e.a[1] - origin[1]) * (e.b[0] - origin[0])
            })
            .sum();
        if area2.abs() <= TOL * TOL {
            return None;
        }
        if area2 < 0. {
            ordered.reverse();
            for s in &mut ordered {
                std::mem::swap(&mut s.a, &mut s.b);
            }
        }
        ordered.extend(holes);
        if ordered == self.strokes {
            return None;
        }
        Some(Repair {
            strokes: ordered,
            removed,
            joined,
            max_shift_mm,
        })
    }
}

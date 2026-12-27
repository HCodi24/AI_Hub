//! Encode analytical profiles for the OCCT bridge.
use crate::sketch::{Kind, Sketch};
pub(crate) fn profile(s: &Sketch, out: &mut Vec<f64>) -> Option<()> {
    if !s.valid() {
        return None;
    }
    let strokes: Vec<_> = s.strokes.iter().filter(|e| !e.construction).collect();
    if strokes.is_empty() || strokes.len() > 256 {
        return None;
    }
    out.extend(s.plane.origin);
    out.extend(s.plane.normal);
    out.push(strokes.len() as f64);
    for e in strokes {
        let kind = match e.kind {
            Kind::Line => 0.,
            Kind::Arc => 1.,
            Kind::Circle => 2.,
            Kind::Rect => 3.,
            Kind::Polygon => 4.,
            Kind::Slot => 5.,
        };
        out.extend([
            kind,
            e.a[0],
            e.a[1],
            e.b[0],
            e.b[1],
            e.width,
            e.sides as f64,
            e.sweep.to_radians(),
        ]);
    }
    Some(())
}

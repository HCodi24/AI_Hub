//! Encode analytical profiles for the OCCT bridge.
use crate::sketch::{Kind, Sketch};
mod revolve;
pub(crate) fn profile(s: &Sketch, out: &mut Vec<f64>, revolve: Option<usize>) -> Result<(), (&'static str, usize)> {
    s.validate()?;
    let adjusted = revolve.and_then(|axis| revolve::adjust(s, axis));
    let strokes: Vec<_> = adjusted.as_deref().unwrap_or(&s.strokes)
        .iter()
        .filter(|e| !e.construction)
        .flat_map(|e| {
            let [columns, rows, u, v] = e.grid.unwrap_or([1., 1., 0., 0.]);
            (0..rows as u32).flat_map(move |row| {
                (0..columns as u32)
                    .map(move |column| (e, f64::from(column) * u, f64::from(row) * v))
            })
        })
        .take(1001)
        .collect();
    if strokes.is_empty() || strokes.len() > 1000 {
        return Err(("INVALID_SKETCH", 0));
    }
    out.extend(s.plane.origin);
    out.extend(s.plane.normal);
    out.push(strokes.len() as f64);
    for (e, du, dv) in strokes {
        let kind = match e.kind {
            Kind::Line => 0.,
            Kind::Arc => 1.,
            Kind::Circle => 2.,
            Kind::Rect => 3.,
            Kind::Polygon => 4.,
            Kind::Slot => 5.,
            Kind::Bezier => 6.,
        };
        out.extend([
            kind,
            e.a[0] + du,
            e.a[1] + dv,
            e.b[0] + du,
            e.b[1] + dv,
            e.width,
            e.sides as f64,
            e.sweep.to_radians(),
        ]);
        if let Some([c1, c2]) = e.controls {
            out.extend(c1);
            out.extend(c2);
        }
    }
    Ok(())
}

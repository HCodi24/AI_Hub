//! Validate feature order and encode analytical profiles for the native kernel.
use crate::{Placement, Primitive};
use crate::{kernel::profile, sketch::Sketch};
use serde::Deserialize;

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Op {
    Extrude,
    Cut,
    Fuse,
    Common,
    Revolve,
    Curvedrod,
    Loft,
    Sweep,
    Fillet,
    Chamfer,
    Shell,
    Pattern,
    Mirror,
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Feature {
    kind: Op,
    value: f64,
    #[serde(default)]
    axis: u8,
    #[serde(default)]
    count: u8,
    sketch: Option<Sketch>,
    second: Option<Sketch>,
    #[serde(default)]
    support: Support,
    #[serde(default)]
    vertical: bool,
    points: Option<Vec<[f64; 4]>>,
    edges: Option<Vec<String>>,
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Support {
    #[default]
    Fixed,
    End,
    Through,
}

impl Feature {
    // Low three bits are minima, high three maxima, in XYZ order.
    pub fn edge_mask(&self) -> Option<u8> {
        let Some(edges) = &self.edges else {
            return Some(0);
        };
        if self.vertical
            || !matches!(self.kind, Op::Fillet | Op::Chamfer)
            || !(1..=2).contains(&edges.len())
        {
            return None;
        }
        let mut mask = 0;
        for edge in edges {
            let bit = ["xmin", "ymin", "zmin", "xmax", "ymax", "zmax"]
                .iter()
                .position(|s| *s == edge)?;
            if mask & (9 << (bit % 3)) != 0 {
                return None;
            }
            mask |= 1 << bit;
        }
        Some(mask)
    }
}

pub fn program(
    base: Option<Primitive>,
    placement: Placement,
    steps: &[Feature],
) -> Option<Vec<f64>> {
    use Op::*;
    if steps.len() > 32 || (base.is_none() && steps.is_empty()) {
        return None;
    }
    let mut out = match base {
        Some(b) => b.parameters(placement)?,
        None => [-1., 0., 0., 0., 0., 0., 0., 0.],
    }
    .to_vec();
    let mut instances = 1usize;
    for (i, f) in steps.iter().enumerate() {
        let starts = matches!(f.kind, Extrude | Revolve | Curvedrod | Loft | Sweep);
        if starts != (i == 0 && base.is_none())
            || f.axis > 2
            || !f.value.is_finite()
            || f.value.abs() > 1e6
        {
            return None;
        }
        if !matches!(f.kind, Mirror | Curvedrod | Loft | Sweep) && f.value.abs() < 0.001 {
            return None;
        }
        if matches!(f.kind, Fillet | Chamfer | Shell) && f.value <= 0. {
            return None;
        }
        if matches!(f.kind, Revolve) && f.value.abs() > 360. {
            return None;
        }
        if matches!(f.kind, Pattern) {
            if f.count < 2 {
                return None;
            }
            instances *= f.count as usize;
        }
        if instances > 64 {
            return None;
        }
        if f.vertical && !matches!(f.kind, Fillet) {
            return None;
        }
        let mask = f.edge_mask()?;
        let code = match f.kind {
            Extrude => 1.,
            Cut => 2.,
            Fuse => 3.,
            Common => 4.,
            Revolve => 5.,
            Curvedrod => 15.,
            Loft => 6.,
            Sweep => 7.,
            Fillet if mask != 0 => 16.,
            Chamfer if mask != 0 => 17.,
            Fillet if f.vertical => 13.,
            Fillet => 8.,
            Chamfer => 9.,
            Shell => 10.,
            Pattern => 11.,
            Mirror => 12.,
        };
        let mut value = f.value;
        let mut origin = None;
        if !matches!(f.support, Support::Fixed) {
            // Reference the generating plane, never a tessellation face number.
            let root = &steps[0];
            if !matches!(root.kind, Extrude) || !matches!(f.kind, Cut | Fuse | Common) {
                return None;
            }
            let plane = &root.sketch.as_ref()?.plane;
            let target = &f.sketch.as_ref()?.plane;
            let (point, alignment) = crate::parametric::end_plane(plane, target, root.value)?;
            origin = Some(point);
            if matches!(f.support, Support::Through) {
                if !matches!(f.kind, Cut) {
                    return None;
                }
                value = -root.value * alignment.signum();
            }
        }
        if matches!(f.kind, Curvedrod) != f.points.is_some() {
            return None;
        }
        if let Some(points) = &f.points {
            if !(3..=16).contains(&points.len())
                || points.iter().any(|p| {
                    !p[..3].iter().all(|v| v.abs() <= 1e7) || !(0.001..=1e6).contains(&p[3])
                })
                || points
                    .windows(2)
                    .any(|w| (0..3).map(|k| (w[1][k] - w[0][k]).powi(2)).sum::<f64>() < 1e-6)
            {
                return None;
            }
            out.extend([code, value, 0., points.len() as f64]);
            out.extend(points.iter().flatten());
            continue;
        }
        let count = if mask == 0 { f.count } else { mask };
        out.extend([code, value, f.axis as f64, count as f64]);
        if code <= 7. {
            let at = out.len();
            profile(f.sketch.as_ref()?, &mut out)?;
            if let Some(point) = origin {
                out[at..at + 3].copy_from_slice(&point);
            }
        }
        if matches!(f.kind, Loft | Sweep) {
            profile(f.second.as_ref()?, &mut out)?;
        }
    }
    Some(out)
}

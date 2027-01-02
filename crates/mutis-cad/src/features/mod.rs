//! Validate feature order and encode analytical profiles for the native kernel.
use crate::{kernel::profile, sketch::Sketch};
use crate::{Placement, Primitive};
use serde::Deserialize;

#[derive(Deserialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Op {
    Extrude,
    Cut,
    Fuse,
    Common,
    Revolve,
    RevolveCut,
    Curvedrod,
    CurvedCut,
    Loft,
    Sweep,
    Fillet,
    Chamfer,
    Shell,
    Pattern,
    Mirror,
    Ring,
    Symmetry,
}
impl Op {
    fn uses_profile(self) -> bool {
        matches!(self, Self::Extrude | Self::Cut | Self::Fuse | Self::Common
            | Self::Revolve | Self::RevolveCut
            | Self::Loft | Self::Sweep)
    }
}

/// The primary sketch is a profile. A sweep's second sketch is only its path.
pub fn uses_profile(kind: &serde_json::Value) -> bool {
    Op::deserialize(kind).is_ok_and(Op::uses_profile)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Feature {
    kind: Op,
    value: f64,
    #[serde(default, deserialize_with = "deserialize_grow")]
    grow: Option<f64>,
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
    #[serde(default)]
    optional: bool,
    #[serde(default)]
    suppressed: bool,
    #[serde(rename="edgeBase")]
    edge_base: Option<usize>,
}

#[derive(Deserialize, Default, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Support {
    #[default]
    Fixed,
    End,
    Through,
}

fn deserialize_grow<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> {
    Ok(Some(serde_json::Value::deserialize(d)?.as_f64().unwrap_or(f64::NAN)))
}

impl Feature {
    pub fn repair_profile(&self) -> Option<crate::sketch::Repair> {
        // Paths and loft sections have direction/seam semantics.
        match self.kind {
            Op::Extrude | Op::Cut | Op::Fuse | Op::Common => self.sketch.as_ref()?.repair(),
            _ => None,
        }
    }

    // Low three bits are minima, high three maxima, in XYZ order.
    pub fn edge_masks(&self) -> Option<Vec<u8>> {
        let Some(edges) = &self.edges else {
            return Some(vec![]);
        };
        if self.vertical
            || !matches!(self.kind, Op::Fillet | Op::Chamfer)
            || !(1..=2).contains(&edges.len())
        {
            return None;
        }
        // Legacy flat pairs are intersections. Each union term is independently required.
        if edges.iter().any(|e| e.len() > 179 || (edges.len() == 2 && e.len() != 4)) {
            return None;
        }
        let expression = edges.join("+");
        let mut masks = Vec::new();
        for term in expression.split('|') {
            // Bit 6: the edges where fused material meets the part.
            if term == "joint" {
                masks.push(64);
                continue;
            }
            let mut mask = 0u8;
            for edge in term.split('+') {
                let bit = ["xmin", "ymin", "zmin", "xmax", "ymax", "zmax"]
                    .iter()
                    .position(|s| *s == edge)?;
                if mask & (9 << (bit % 3)) != 0 {
                    return None;
                }
                mask |= 1 << bit;
            }
            if mask.count_ones() > 2 || masks.len() >= 18 {
                return None;
            }
            masks.push(mask);
        }
        Some(masks)
    }
}

pub fn program(
    base: Option<Primitive>,
    placement: Placement,
    steps: &[Feature],
) -> Option<Vec<f64>> {
    checked_program(base, placement, steps).ok()
}

#[derive(Debug, Default)]
pub struct ProgramError {
    pub code: &'static str,
    pub step: usize,
    pub sketch: usize,
    pub stroke: usize,
}

pub fn checked_program(
    base: Option<Primitive>,
    placement: Placement,
    steps: &[Feature],
) -> Result<Vec<f64>, ProgramError> {
    use Op::*;
    if steps.len() > 32 || (base.is_none() && steps.is_empty()) {
        return Err(ProgramError::default());
    }
    let mut out = match base {
        Some(b) => b.parameters(placement).ok_or_else(ProgramError::default)?,
        None => [-1., 0., 0., 0., 0., 0., 0., 0.],
    }
    .to_vec();
    let mut instances = 1usize;
    for (i, f) in steps.iter().enumerate() {
        let error = |code| ProgramError {
            code,
            step: i + 1,
            ..Default::default()
        };
        if f.grow.is_some_and(|g| !matches!(f.kind, Cut) || !(g > 0. && g <= 2.)) {
            return Err(error("INVALID_GROW"));
        }
        let radius = matches!(f.kind, Fillet | Chamfer);
        let groove = matches!(f.kind, Cut) && matches!(f.support, Support::Fixed)
            && f.value.abs() <= 1. && i + 1 == steps.len();
        if (f.optional && !radius && !groove) || (f.suppressed && !f.optional) {
            return Err(error("INVALID_OPERATION"));
        }
        let starts = matches!(f.kind, Extrude | Revolve | Loft | Sweep);
        if (!matches!(f.kind, Curvedrod) && starts != (i == 0 && base.is_none())) || f.axis > 2 {
            return Err(error("INVALID_OPERATION"));
        }
        if !f.value.is_finite()
            || f.value.abs() > 1e6
            || (!matches!(f.kind, Mirror | Symmetry | Curvedrod | CurvedCut | Loft | Sweep) && f.value.abs() < 0.001)
            || (matches!(f.kind, Fillet | Chamfer | Shell) && f.value <= 0.)
            || (matches!(f.kind, Revolve | RevolveCut | Ring) && f.value.abs() > 360.)
        {
            return Err(error(if radius {
                "INVALID_RADIUS"
            } else {
                "INVALID_VALUE"
            }));
        }
        if matches!(f.kind, Pattern) {
            if f.count < 2 {
                return Err(error("INVALID_VALUE"));
            }
            instances *= f.count as usize;
        }
        if matches!(f.kind, Ring) && !(2..=64).contains(&f.count) {
            return Err(error("INVALID_VALUE"));
        }
        if instances > 64 {
            return Err(error("INVALID_VALUE"));
        }
        if f.vertical && !matches!(f.kind, Fillet) {
            return Err(error("INVALID_EDGE_SELECTION"));
        }
        let masks = f
            .edge_masks()
            .ok_or_else(|| error("INVALID_EDGE_SELECTION"))?;
        let mask=masks.first().copied().unwrap_or_default();
        let code = match f.kind {
            Extrude => 1.,
            Cut if f.grow.is_some() => 25.,
            Cut => 2.,
            Fuse => 3.,
            Common => 4.,
            Revolve => 5.,
            RevolveCut => 21.,
            Curvedrod => 15.,
            CurvedCut => 22.,
            Loft => 6.,
            Sweep => 7.,
            Fillet if masks.len()>1 => 18.,
            Chamfer if masks.len()>1 => 19.,
            Fillet if mask != 0 => 16.,
            Chamfer if mask != 0 => 17.,
            Fillet if f.vertical => 13.,
            Fillet => 8.,
            Chamfer => 9.,
            Shell => 10.,
            Pattern => 11.,
            Mirror => 12.,
            Ring => 23.,
            Symmetry => 24.,
        };
        let linked = !matches!(f.support, Support::Fixed);
        if linked
            && (!matches!(steps[0].kind, Extrude)
                || !matches!(f.kind, Cut | Fuse | Common)
                || (matches!(f.support, Support::Through) && !matches!(f.kind, Cut)))
        {
            return Err(error("INVALID_SUPPORT"));
        }
        if matches!(f.kind, Curvedrod | CurvedCut) != f.points.is_some() {
            return Err(error("INVALID_OPERATION"));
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
                return Err(error("INVALID_VALUE"));
            }
            out.extend([code, f.value, 0., points.len() as f64]);
            out.extend(points.iter().flatten());
            continue;
        }
        // Finishes have no direction. Negative axis encodes the 1-based
        // operation whose input solid supplied the original corner planes.
        let axis = if let Some(step) = f.edge_base {
            if step == 0 || step > i || masks.is_empty() || masks.iter().any(|m| m.count_ones()!=2)
                || !steps[step-1..i].iter().all(|s| matches!(s.kind,Cut|Fuse)) {
                return Err(error("INVALID_EDGE_SELECTION"));
            }
            -(step as f64)
        } else { f.axis as f64 };
        if f.suppressed {
            out.extend([20.,0.,0.,0.]);
            continue;
        }
        if masks.len()>1 {
            out.extend([code,f.value,axis,masks.len() as f64]);
            out.extend(masks.into_iter().map(f64::from));
            continue;
        }
        let count = if mask == 0 { f.count } else { mask };
        let value_index = out.len() + 1;
        out.extend([code, f.value, axis, count as f64]);
        if let Some(grow) = f.grow {
            out.push(grow);
        }
        let at = out.len();
        let mut append = |input: &Option<Sketch>, sketch| {
            let missing = || ProgramError {
                sketch,
                ..error("MISSING_SKETCH")
            };
            let revolve = matches!(f.kind, Revolve | RevolveCut).then_some(usize::from(f.axis != 0));
            profile(input.as_ref().ok_or_else(missing)?, &mut out, revolve).map_err(|(code, stroke)| {
                ProgramError {
                    sketch,
                    stroke,
                    ..error(code)
                }
            })
        };
        if f.kind.uses_profile() {
            append(&f.sketch, 1)?;
        }
        if matches!(f.kind, Loft | Sweep) {
            append(&f.second, 2)?;
        }
        if linked {
            // Resolve the end plane only after validating both sketches.
            let root = &steps[0];
            let invalid = || error("INVALID_SUPPORT");
            let plane = &root.sketch.as_ref().ok_or_else(invalid)?.plane;
            let target = &f.sketch.as_ref().ok_or_else(invalid)?.plane;
            let (point, alignment) =
                crate::parametric::end_plane(plane, target, root.value).ok_or_else(invalid)?;
            out[at..at + 3].copy_from_slice(&point);
            if matches!(f.support, Support::Through) {
                out[value_index] = -root.value * alignment.signum();
            }
        }
    }
    Ok(out)
}

#[test]
fn grow_is_positive_bounded_and_cut_only() {
    use serde_json::json;
    for (kind, grow) in [
        ("cut", json!(-0.1)), ("cut", json!(0)), ("cut", json!(2.01)),
        ("cut", json!(null)), ("cut", json!("1")), ("extrude", json!(0.15)),
    ] {
        let f = serde_json::from_value(json!({"kind":kind,"value":1,"grow":grow})).unwrap();
        assert_eq!(checked_program(None, Default::default(), &[f]).unwrap_err().code, "INVALID_GROW");
    }
}

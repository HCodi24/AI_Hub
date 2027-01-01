//! Parametric 2D entities in millimetres on a fixed world plane.
pub use crate::{features as feature, solver};
use serde::Deserialize;
mod repair;
pub use repair::Repair;

#[derive(Deserialize)]
pub struct Sketch {
    #[serde(default)]
    pub(crate) preserve_profile: bool,
    #[serde(default)]
    pub(crate) bound_fields: std::collections::HashSet<String>,
    pub(crate) plane: Plane,
    pub(crate) strokes: Vec<Stroke>,
    #[serde(default)]
    pub(crate) constraints: Vec<solver::Constraint>,
}

#[derive(Deserialize)]
pub(crate) struct Plane {
    pub(crate) origin: [f64; 3],
    pub(crate) normal: [f64; 3],
}

#[derive(Deserialize, serde::Serialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Line,
    Rect,
    Circle,
    Arc,
    Bezier,
    Polygon,
    Slot,
}

#[derive(Deserialize, serde::Serialize, Clone, PartialEq)]
pub(crate) struct Stroke {
    #[serde(default)]
    pub(crate) construction: bool,
    pub(crate) kind: Kind,
    pub(crate) a: [f64; 2],
    pub(crate) b: [f64; 2],
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) controls: Option<[[f64; 2]; 2]>,
    pub(crate) width: f64,
    pub(crate) sides: u8,
    pub(crate) sweep: f64,
    /// [columns, rows, step u, step v]: this closed stroke repeated over a lattice.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) grid: Option<[f64; 4]>,
}

impl Sketch {
    pub fn valid(&self) -> bool {
        self.validate().is_ok()
    }

    // Stroke indices refer to the original sketch, before filtering or expanding grids.
    pub(crate) fn validate(&self) -> Result<(), (&'static str, usize)> {
        let plane = &self.plane;
        let [x, y, z] = plane.normal;
        if !plane.origin.iter().all(|n| n.abs() <= 1e7)
            || !((x.hypot(y).hypot(z) - 1.).abs() < 1e-5)
        {
            return Err(("INVALID_PLANE", 0));
        }
        if self.strokes.len() > 1000 {
            return Err(("INVALID_SKETCH", 0));
        }
        for (i, s) in self.strokes.iter().enumerate() {
            if !s.valid() {
                let degenerate = s.a == s.b
                    || (s.kind == Kind::Rect && (s.a[0] == s.b[0] || s.a[1] == s.b[1]))
                    || (s.kind == Kind::Arc && s.sweep == 0.);
                return Err((
                    if degenerate {
                        "ZERO_LENGTH"
                    } else {
                        "INVALID_STROKE"
                    },
                    i + 1,
                ));
            }
        }
        if !solver::satisfied(&self.strokes, &self.constraints) {
            return Err(("INVALID_CONSTRAINTS", 0));
        }
        Ok(())
    }
}
impl Stroke {
    pub(crate) fn valid(&self) -> bool {
        let dx = self.b[0] - self.a[0];
        let dy = self.b[1] - self.a[1];
        self.a.iter().chain(&self.b).all(|n| n.abs() <= 1e7)
            && dx.hypot(dy) >= 0.0001
            && (0.001..=1e6).contains(&self.width)
            && (3..=64).contains(&self.sides)
            && self.sweep.abs() <= 360.
            && self.grid.is_none_or(|[columns, rows, u, v]| {
                // Only a stroke that is a contour by itself keeps the copies apart.
                !matches!(self.kind, Kind::Line | Kind::Arc | Kind::Bezier)
                    && [columns, rows]
                        .iter()
                        .all(|n| n.fract() == 0. && (1. ..=100.).contains(n))
                    && columns * rows <= 1000.
                    && [u, v].iter().all(|n| n.abs() <= 1e6)
            })
            && (self.kind == Kind::Bezier) == self.controls.is_some()
            && self.controls.is_none_or(|c| c.iter().flatten().all(|n| n.abs() <= 1e7))
            && match self.kind {
                Kind::Rect => dx != 0. && dy != 0.,
                Kind::Arc => self.sweep != 0.,
                _ => true,
            }
    }
}

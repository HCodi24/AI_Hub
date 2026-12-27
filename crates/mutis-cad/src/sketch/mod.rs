//! Parametric 2D entities in millimetres on a fixed world plane.
pub use crate::{features as feature, solver};
use serde::Deserialize;

#[derive(Deserialize)]
pub struct Sketch {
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

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub(crate) enum Kind {
    Line,
    Rect,
    Circle,
    Arc,
    Polygon,
    Slot,
}

#[derive(Deserialize, Clone)]
pub(crate) struct Stroke {
    #[serde(default)]
    pub(crate) construction: bool,
    pub(crate) kind: Kind,
    pub(crate) a: [f64; 2],
    pub(crate) b: [f64; 2],
    pub(crate) width: f64,
    pub(crate) sides: u8,
    pub(crate) sweep: f64,
}

impl Sketch {
    pub fn valid(&self) -> bool {
        let plane = &self.plane;
        let [x, y, z] = plane.normal;
        plane.origin.iter().all(|n| n.abs() <= 1e7)
            && (x.hypot(y).hypot(z) - 1.).abs() < 1e-5
            && self.strokes.len() <= 1000
            && self.strokes.iter().all(Stroke::valid)
            && solver::satisfied(&self.strokes, &self.constraints)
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
            && match self.kind {
                Kind::Rect => dx != 0. && dy != 0.,
                Kind::Arc => self.sweep != 0.,
                _ => true,
            }
    }
}

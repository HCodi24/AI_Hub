//! Solve only on committed edits. Distances in mm, input angles in degrees.
use crate::sketch::{Kind, Stroke};
use serde::{Deserialize, Serialize};
use std::f64::consts::{FRAC_PI_2, PI, TAU};

#[derive(Deserialize, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Rule {
    Horizontal,
    Vertical,
    Parallel,
    Perpendicular,
    Coincident,
    Concentric,
    Tangent,
    Equal,
    Length,
    Radius,
    Diameter,
    Angle,
    Width,
    Height,
    Distance,
    Fix,
}

#[derive(Deserialize, Clone, Copy)]
pub(super) struct Constraint {
    kind: Rule,
    i: usize,
    j: Option<usize>,
    value: Option<f64>,
    y: Option<f64>,
    #[serde(default)]
    end: bool,
    #[serde(default)]
    other: bool,
}
#[derive(Deserialize)]
pub struct Input {
    strokes: Vec<Stroke>,
    constraints: Vec<Constraint>,
    pin: Option<usize>,
}
#[derive(Serialize)]
pub struct Solution {
    points: Vec<[[f64; 2]; 2]>,
    free: usize,
    redundant: usize,
}

// Anchor, length/radius and direction. A circle's reference angle is not a degree of freedom.
type Vars = [f64; 4];
fn vars(s: &Stroke) -> Vars {
    let x = s.b[0] - s.a[0];
    let y = s.b[1] - s.a[1];
    [s.a[0], s.a[1], x.hypot(y), y.atan2(x)]
}
fn point(v: Vars, end: bool) -> [f64; 2] {
    if end {
        [v[0] + v[2] * v[3].cos(), v[1] + v[2] * v[3].sin()]
    } else {
        [v[0], v[1]]
    }
}
fn angle(a: f64, period: f64) -> f64 {
    (a + period / 2.).rem_euclid(period) - period / 2.
}
fn round(k: Kind) -> bool {
    matches!(k, Kind::Circle | Kind::Arc)
}
fn linear(k: Kind) -> bool {
    matches!(k, Kind::Line | Kind::Slot)
}
impl Constraint {
    fn valid(self, s: &[Stroke]) -> bool {
        use Rule::*;
        let Some(a) = s.get(self.i) else { return false };
        let pair = matches!(
            self.kind,
            Parallel | Perpendicular | Coincident | Concentric | Tangent | Equal | Distance
        );
        if (self.kind != Angle && pair != self.j.is_some()) || self.j == Some(self.i) {
            return false;
        }
        let Some(b) = s.get(self.j.unwrap_or(self.i)) else {
            return false;
        };
        let value = self.value.unwrap_or(f64::NAN);
        match self.kind {
            Horizontal | Vertical => linear(a.kind),
            Parallel | Perpendicular => linear(a.kind) && linear(b.kind),
            Equal => (linear(a.kind) && linear(b.kind)) || (round(a.kind) && round(b.kind)),
            Coincident | Distance => {
                (!self.end || linear(a.kind))
                    && (!self.other || linear(b.kind))
                    && (self.kind == Coincident || value > 0.)
            }
            Concentric => round(a.kind) && round(b.kind),
            Tangent => (linear(a.kind) || a.kind == Kind::Circle) && b.kind == Kind::Circle,
            Length => linear(a.kind) && value > 0.,
            Radius | Diameter => round(a.kind) && value > 0.,
            Angle => linear(a.kind) && linear(b.kind) && value.abs() <= 360.,
            Width | Height => a.kind == Kind::Rect && value > 0.,
            Fix => value.abs() <= 1e7 && self.y.is_some_and(|y| y.abs() <= 1e7),
        }
    }
    fn residual(self, v: &[Vars], s: &[Stroke]) -> ([f64; 2], usize) {
        use Rule::*;
        let a = v[self.i];
        let b = v[self.j.unwrap_or(self.i)];
        let x = self.value.unwrap_or_default();
        let p = point(a, self.end);
        let q = point(b, self.other);
        let d = (a[0] - b[0]).hypot(a[1] - b[1]);
        let r = match self.kind {
            Horizontal => angle(a[3], PI),
            Vertical => angle(a[3] - FRAC_PI_2, PI),
            Parallel => angle(b[3] - a[3], PI),
            Perpendicular => angle(b[3] - a[3] - FRAC_PI_2, PI),
            Angle if self.j.is_some() => angle(b[3] - a[3] - x.to_radians(), TAU),
            Angle => angle(a[3] - x.to_radians(), TAU),
            Width => a[2] * a[3].cos().abs() - x,
            Height => a[2] * a[3].sin().abs() - x,
            Coincident => return ([p[0] - q[0], p[1] - q[1]], 2),
            Concentric => return ([a[0] - b[0], a[1] - b[1]], 2),
            Fix => return ([a[0] - x, a[1] - self.y.unwrap()], 2),
            Equal => a[2] - b[2],
            Radius | Length => a[2] - x,
            Diameter => a[2] - x / 2.,
            Distance => (p[0] - q[0]).hypot(p[1] - q[1]) - x,
            Tangent if linear(s[self.i].kind) => {
                ((b[0] - a[0]) * a[3].sin() - (b[1] - a[1]) * a[3].cos()).abs() - b[2]
            }
            Tangent => d - a[2] - b[2],
        };
        ([r, 0.], 1)
    }
}
pub(super) fn satisfied(strokes: &[Stroke], rules: &[Constraint]) -> bool {
    if rules.is_empty() {
        return true;
    }
    let v: Vec<_> = strokes.iter().map(vars).collect();
    rules.len() <= 64
        && rules
            .iter()
            .all(|c| c.valid(strokes) && c.residual(&v, strokes).0.iter().all(|r| r.abs() < 1e-6))
}
fn dot(a: &[f64], b: &[f64]) -> f64 {
    a.iter().zip(b).map(|(x, y)| x * y).sum()
}
impl Input {
    pub fn solve(self) -> Option<Solution> {
        let s = &self.strokes;
        if s.len() > 1000
            || self.constraints.len() > 64
            || self.pin.is_some_and(|i| i >= s.len())
            || !s.iter().all(Stroke::valid)
            || !self.constraints.iter().all(|c| c.valid(s))
        {
            return None;
        }
        let mut ids: Vec<_> = self
            .constraints
            .iter()
            .flat_map(|c| [Some(c.i), c.j])
            .flatten()
            .collect();
        ids.sort_unstable();
        ids.dedup();
        let mut cols = vec![0; s.len()];
        for (k, &id) in ids.iter().enumerate() {
            cols[id] = k * 4;
        }
        let mut v: Vec<_> = s.iter().map(vars).collect();
        let dof: usize = s
            .iter()
            .map(|e| match e.kind {
                Kind::Circle => 3,
                Kind::Arc | Kind::Slot => 5,
                _ => 4,
            })
            .sum();
        // Orthonormalize independent Jacobian rows. Dependent rows count as
        // redundant only after all residuals have converged.
        for _ in 0..32 {
            let mut basis: Vec<Vec<f64>> = vec![];
            let mut delta = vec![0.; ids.len() * 4];
            let errors = self
                .constraints
                .iter()
                .flat_map(|c| c.residual(&v, s).0)
                .map(f64::abs)
                .fold(0.0, f64::max);
            let mut rows = 0;
            for &c in &self.constraints {
                let (res, n) = c.residual(&v, s);
                for (axis, &r) in res[..n].iter().enumerate() {
                    rows += 1;
                    let mut g = vec![0.; delta.len()];
                    for i in [Some(c.i), c.j].into_iter().flatten() {
                        if self.pin == Some(i) && errors > 1e-8 {
                            continue;
                        }
                        for k in 0..4 {
                            if k == 3 && s[i].kind == Kind::Circle {
                                continue;
                            }
                            let old = v[i][k];
                            let h = if k == 3 {
                                1e-8
                            } else {
                                1e-6_f64.max(old.abs() * 1e-8)
                            };
                            v[i][k] = old + h;
                            let mut diff = c.residual(&v, s).0[axis] - r;
                            v[i][k] = old;
                            if diff.abs() > 3.
                                && matches!(
                                    c.kind,
                                    Rule::Horizontal
                                        | Rule::Vertical
                                        | Rule::Parallel
                                        | Rule::Perpendicular
                                        | Rule::Angle
                                )
                            {
                                diff = angle(diff, if c.kind == Rule::Angle { TAU } else { PI });
                            }
                            g[cols[i] + k] = diff / h / if k == 3 { v[i][2].max(1.) } else { 1. };
                        }
                    }
                    let need = -r - dot(&g, &delta);
                    let scale = dot(&g, &g).sqrt();
                    for q in &basis {
                        let factor = dot(&g, q);
                        if factor != 0. {
                            for (a, b) in g.iter_mut().zip(q) {
                                *a -= factor * b;
                            }
                        }
                    }
                    let norm = dot(&g, &g).sqrt();
                    if norm <= 1e-7 * scale.max(1.) {
                        continue;
                    }
                    for (a, b) in g.iter_mut().zip(&mut delta) {
                        *a /= norm;
                        *b += *a * need / norm;
                    }
                    basis.push(g);
                }
            }
            if errors <= 1e-8 {
                let mut points = Vec::new();
                for (i, orig) in s.iter().enumerate() {
                    if !v[i].iter().all(|x| x.is_finite()) || v[i][2] < 0.0001 {
                        return None;
                    }
                    let mut e = orig.clone();
                    if v[i] != vars(orig) {
                        e.a = point(v[i], false);
                        e.b = point(v[i], true);
                    }
                    if !e.valid() {
                        return None;
                    }
                    points.push([e.a, e.b]);
                }
                return Some(Solution {
                    points,
                    free: dof.saturating_sub(basis.len()),
                    redundant: rows - basis.len(),
                });
            }
            for &i in &ids {
                if self.pin == Some(i) {
                    continue;
                }
                let weight = v[i][2].max(1.);
                for k in 0..4 {
                    v[i][k] += delta[cols[i] + k] / if k == 3 { weight } else { 1. };
                }
                if v[i][2] < 0.0001 {
                    v[i][2] = 0.0001;
                }
            }
        }
        None
    }
}

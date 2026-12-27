//! Resolve linked end planes independently of mesh indices.
use crate::sketch::Plane;
pub(crate) fn end_plane(plane: &Plane, target: &Plane, depth: f64) -> Option<([f64; 3], f64)> {
    let n = plane.normal;
    let mut point = target.origin;
    let dot = |v: [f64; 3]| n[0] * v[0] + n[1] * v[1] + n[2] * v[2];
    let alignment = dot(target.normal);
    if (alignment.abs() - 1.).abs() > 1e-8 {
        return None;
    }
    let shift = depth + (dot(plane.origin) - dot(point)) / dot(n);
    for j in 0..3 {
        point[j] += shift * n[j];
    }
    if point.iter().any(|x| !x.is_finite() || x.abs() > 1e7) {
        return None;
    }
    Some((point, alignment))
}

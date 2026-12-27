use crate::Placement;
use serde::Deserialize;
#[derive(Deserialize, Clone, Copy)]
#[serde(tag = "kind", rename_all = "lowercase", deny_unknown_fields)]
pub enum Primitive {
    Box {
        length: f64,
        width: f64,
        height: f64,
    },
    Cylinder {
        radius: f64,
        height: f64,
    },
    Sphere {
        radius: f64,
    },
    Cone {
        radius: f64,
        height: f64,
    },
}

impl Primitive {
    /// Native ABI: kind, three dimensions, origin and rotation about Z.
    pub fn parameters(self, pose: Placement) -> Option<[f64; 8]> {
        let (kind, dims) = match self {
            Self::Box {
                length,
                width,
                height,
            } => (0., [length, width, height]),
            Self::Cylinder { radius, height } => (1., [radius, height, 1.]),
            Self::Sphere { radius } => (2., [radius, 1., 1.]),
            Self::Cone { radius, height } => (3., [radius, height, 1.]),
        };
        if !dims.iter().all(|d| (0.001..=1e6).contains(d))
            || !pose.xyz.iter().all(|v| v.abs() <= 1e7)
            || !pose.yaw.is_finite()
        {
            return None;
        }
        let [x, y, z] = pose.xyz;
        Some([
            kind,
            dims[0],
            dims[1],
            dims[2],
            x,
            y,
            z,
            pose.yaw.rem_euclid(std::f64::consts::TAU),
        ])
    }
}

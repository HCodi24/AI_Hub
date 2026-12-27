use serde::Deserialize;
#[derive(Deserialize, Clone, Copy, Default)]
#[serde(deny_unknown_fields)]
pub struct Placement {
    #[serde(default)]
    pub xyz: [f64; 3],
    #[serde(default)]
    pub yaw: f64,
}

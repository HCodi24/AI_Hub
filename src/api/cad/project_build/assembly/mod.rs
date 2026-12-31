use super::*;
use std::collections::HashSet;

mod clearance;
mod contacts;
mod drainage;
mod profiles;
#[cfg(feature = "native-step")]
mod repair;
#[cfg(feature = "native-step")]
mod mechanical;
#[cfg(all(test, feature = "native-step"))]
mod tests;

use clearance::{fit_request, named_vent};
#[cfg(feature = "native-step")]
use clearance::{is_sliding_fit, is_static_door_fit};
pub(super) use contacts::check;
use drainage::{drain_offset, filter, names, pipe, upright};
use profiles::profiles_valid;
#[cfg(feature = "native-step")]
pub(super) use profiles::{profile_failure, verify_cut_trial};
#[cfg(feature = "native-step")]
use repair::{panel_mount, try_axial_gap};

const BAD: StatusCode = StatusCode::UNPROCESSABLE_ENTITY;
const EPS: f64 = 0.05;
type Bounds = [f64; 6];

fn center(b: &Bounds, k: usize) -> f64 {
    (b[k] + b[k + 3]) * 0.5
}
fn span(b: &Bounds, k: usize) -> f64 {
    b[k + 3] - b[k]
}
fn area(b: &Bounds) -> f64 {
    span(b, 0) * span(b, 1) * span(b, 2)
}
fn coaxial(a: &Bounds, b: &Bounds) -> bool {
    (center(a, 0) - center(b, 0)).hypot(center(a, 1) - center(b, 1)) <= EPS
}

pub(crate) async fn inspect(Json(mut input): Json<Input>) -> Result<Json<Value>, StatusCode> {
    let mut result = check(&input, true).await?;
    // Preserve name-based classification without recording user labels in traces.
    result["traceRoles"] = json!({
        "filters": input.parts.iter().filter(|p|filter(p)).map(|p|&p["id"]).collect::<Vec<_>>(),
        "pipes": input.parts.iter().filter(|p|pipe(p)).map(|p|&p["id"]).collect::<Vec<_>>(),
        "vents": input.sketches.iter().filter(|s|named_vent(s)).map(|s|&s["id"]).collect::<Vec<_>>(),
    });
    #[cfg(feature="native-step")]
    if let Some(fixes)=mechanical::repair(&input,&result).await {
        result["corrections"]=json!(fixes);
        return Ok(Json(result));
    }
    let fixes = list(&result["corrections"]);
    if !fixes.is_empty() {
        for fix in fixes {
            let p = input
                .parts
                .iter_mut()
                .find(|p| p["id"] == fix["partId"])
                .ok_or(BAD)?;
            if fix["reverseHinges"] == true {
                for f in p["fits"].as_array_mut().ok_or(BAD)? {
                    if f["kind"] == "hinge" {
                        f["angle"] = json!(-f["angle"].as_f64().ok_or(BAD)?);
                    }
                }
            } else {
                p["mount"] = fix["mount"].clone();
            }
        }
        let verified = check(&input, false).await?;
        if !list(&verified["issues"]).is_empty() || !profiles_valid(&input).await {
            result["corrections"] = json!([]);
        }
    }
    Ok(Json(result))
}

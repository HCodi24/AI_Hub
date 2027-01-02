use axum::{body::Bytes, http::StatusCode};
mod contacts;
mod import;
#[cfg(test)]
mod tests;

pub(crate) use import::{available, disk_packet, parse};
pub(crate) use contacts::overlap;
pub(super) use contacts::contacts;
#[cfg(feature = "native-step")]
pub(super) use contacts::{joint, bore_center, cut_volume, full_stock, panel_planes, receiver};

#[cfg(feature = "native-step")]
static SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Request {
    shape: Option<mutis_cad::Primitive>,
    #[serde(default)]
    features: Vec<mutis_cad::features::Feature>,
    #[serde(default)]
    placement: mutis_cad::Placement,
    transform: Option<[f64; 7]>,
}

impl Request {
    #[cfg(feature = "native-step")]
    fn program(self) -> Result<Vec<f64>, StatusCode> {
        self.checked_program().map_err(|_| StatusCode::BAD_REQUEST)
    }

    fn checked_program(&self) -> Result<Vec<f64>, mutis_cad::features::ProgramError> {
        let mut p = mutis_cad::features::checked_program(self.shape, self.placement, &self.features)?;
        let mut transform = self.transform;
        if self.shape.is_none() && transform.is_none() {
            let [x,y,z] = self.placement.xyz;
            let yaw = self.placement.yaw;
            if [x,y,z] != [0.;3] || yaw != 0. {
                let (s,c) = (yaw/2.).sin_cos();
                transform = Some([x,y,z,0.,0.,s,c]);
            }
        }
        mutis_cad::assembly::append_transform(&mut p, transform)
            .ok_or_else(mutis_cad::features::ProgramError::default)?;
        Ok(p)
    }
}

// OCCT bounds, volume in mm³, distinct solid count. Matches mutis_primitive.
pub(super) type Output = (Vec<u8>, usize, [f64; 8]);

// Matches native/modeling/features.hxx. Zero means the location is unknown.
#[repr(C)]
#[derive(Debug, Default, serde::Serialize)]
struct FailureLocation {
    step: usize,
    sketch: usize,
    stroke: usize,
    contour: usize,
    other: usize,
    #[serde(skip)]
    gap: f64,
    #[serde(skip)]
    material: [f64;3],
    #[serde(skip)]
    cutter: [f64;3],
    #[serde(skip)]
    has_nearest: usize,
}

#[derive(Debug, Default, serde::Serialize)]
struct BuildFailure {
    code: &'static str,
    #[serde(flatten)]
    location: FailureLocation,
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct PreviewStep {
    failed: usize,
    request: serde_json::Value,
}

// Never deserialize or execute the rejected feature or anything after it.
pub(crate) async fn preview_step(
    axum::Json(mut input): axum::Json<PreviewStep>,
) -> Result<impl axum::response::IntoResponse, StatusCode> {
    let bad = StatusCode::UNPROCESSABLE_ENTITY;
    let steps = input.request["features"].as_array_mut().ok_or(bad)?;
    if !(1..=steps.len()).contains(&input.failed) || steps.len()>32 {
        return Err(bad);
    }
    steps.truncate(input.failed - 1);
    if input.failed == 1 && input.request["shape"].is_null() {
        return Err(bad);
    }
    let req = serde_json::from_value(input.request).map_err(|_| bad)?;
    create(axum::Json(req)).await
}

pub(crate) async fn create(
    axum::Json(req): axum::Json<Request>,
) -> Result<impl axum::response::IntoResponse, StatusCode> {
    use axum::response::IntoResponse;
    let (data, size, metrics) = match generate(req).await {
        Ok(output) => output,
        Err((status, detail)) => {
            if detail.is_null() { return Err(status); }
            let step = detail["step"].as_u64().unwrap_or_default() as u32;
            let mut response = (status, axum::Json(detail)).into_response();
            if step > 0 {
                response.headers_mut().insert("x-failed-feature", step.into());
            }
            return Ok(response);
        }
    };
    Ok(([
        ("x-step-size", size.to_string()),
        ("x-volume-mm3", metrics[6].to_string()),
        ("x-solid-count", (metrics[7] as usize).to_string()),
        ("x-bounds-mm", metrics[..6].iter().map(f64::to_string).collect::<Vec<_>>().join(",")),
    ], data).into_response())
}

pub(super) async fn generate(req: Request) -> Result<Output, (StatusCode, serde_json::Value)> {
    let p = match req.checked_program() {
        Ok(p) => p,
        Err(e) if e.step == 0 => return Err((StatusCode::BAD_REQUEST, serde_json::Value::Null)),
        Err(e) => {
            let detail = serde_json::json!({
                "source":"validation", "code":e.code, "step":e.step,
                "sketch":e.sketch, "stroke":e.stroke
            });
            return Err((StatusCode::UNPROCESSABLE_ENTITY, detail));
        }
    };
    match run(p).await {
        Ok(output) => Ok(output),
        Err((status, failure)) => {
            if status != StatusCode::UNPROCESSABLE_ENTITY {
                return Err((status, serde_json::Value::Null));
            }
            let step = failure.location.step;
            let mut detail = serde_json::json!(failure);
            if failure.location.gap > 0. {
                let key=if matches!(failure.code,"FILLET_FAILED"|"CHAMFER_FAILED") {
                    "testedSizeMm"
                } else {"errorMm"};
                detail[key] = serde_json::json!(failure.location.gap);
            }
            if failure.code=="CUT_NO_EFFECT" && failure.location.has_nearest!=0 {
                let l=&failure.location;
                let delta:[f64;3]=std::array::from_fn(|k|l.material[k]-l.cutter[k]);
                detail["nearest"]=serde_json::json!({"material":l.material,"cutter":l.cutter,"delta":delta});
            }
            // A candidate is applied only after checking project references and rebuilding.
            if failure.location.sketch == 1
                && matches!(failure.code, "OPEN_PROFILE" | "DISCONNECTED_STROKE" | "DUPLICATE_EDGE")
            {
                if let Some(candidate) = step.checked_sub(1)
                    .and_then(|i| req.features.get(i))
                    .and_then(|f| f.repair_profile())
                {
                    detail["repair"] = serde_json::json!(candidate);
                }
            }
            Err((status, detail))
        }
    }
}

#[cfg(not(feature = "native-step"))]
async fn run(_: Vec<f64>) -> Result<Output, (StatusCode, BuildFailure)> {
    Err((StatusCode::NOT_IMPLEMENTED, BuildFailure::default()))
}

#[cfg(feature = "native-step")]
mod solid_cache;
#[cfg(feature = "native-step")]
async fn run(p: Vec<f64>) -> Result<Output, (StatusCode, BuildFailure)> {
    let ticket = solid_cache::ADMISSION.try_acquire()
        .map_err(|_| (StatusCode::SERVICE_UNAVAILABLE, BuildFailure::default()))?;
    if let Some(hit) = solid_cache::get(&p) { return Ok(hit); }
    let permit = SLOT
        .acquire()
        .await
        .map_err(|_| (StatusCode::SERVICE_UNAVAILABLE, BuildFailure::default()))?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let _ticket = ticket;
        if let Some(hit) = solid_cache::get(&p) { return Ok(hit); }
        let output = build(p.clone()).map_err(|failure| (StatusCode::UNPROCESSABLE_ENTITY, failure))?;
        solid_cache::insert(p, &output);
        Ok(output)
    })
    .await
    .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, BuildFailure::default()))?
}

#[cfg(feature = "native-step")]
fn build(p: Vec<f64>) -> Result<Output, BuildFailure> {
    use std::ffi::c_void;
    unsafe extern "C" {
        fn mutis_primitive(
            params: *const f64,
            count: usize,
            metrics: *mut f64,
            failed: *mut FailureLocation,
            ctx: *mut c_void,
            send: unsafe extern "C" fn(*mut c_void, *const u8, usize, *const u8, usize),
        ) -> *const std::ffi::c_char;
    }
    unsafe extern "C" fn collect(
        ctx: *mut c_void,
        step: *const u8,
        n: usize,
        mesh: *const u8,
        m: usize,
    ) {
        // Both buffers are borrowed only for this synchronous callback.
        unsafe {
            let out = &mut *ctx.cast::<(Vec<u8>, usize)>();
            out.0.extend_from_slice(std::slice::from_raw_parts(step, n));
            out.1 = n;
            out.0.extend_from_slice(std::slice::from_raw_parts(mesh, m));
        }
    }
    let mut location = FailureLocation::default();
    let mut metrics = [0.; 8];
    let mut out = (Vec::<u8>::new(), 0usize);
    // Length-delimited feature program, seven outputs. No pointers escape the call.
    let error = unsafe {
        mutis_primitive(
            p.as_ptr(),
            p.len(),
            metrics.as_mut_ptr(),
            &mut location,
            std::ptr::from_mut(&mut out).cast(),
            collect,
        )
    };
    if error.is_null() {
        return Ok((out.0, out.1, metrics));
    }
    // mutis_primitive only returns pointers to static, NUL-terminated literals.
    let code = unsafe { std::ffi::CStr::from_ptr(error) }
        .to_str()
        .unwrap_or("UNKNOWN");
    Err(BuildFailure { code, location })
}

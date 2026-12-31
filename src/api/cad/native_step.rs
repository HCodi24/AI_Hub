use axum::{body::Bytes, http::StatusCode};

#[cfg(not(feature = "native-step"))]
pub(crate) async fn disk_packet(_: Bytes) -> Bytes {
    Bytes::new()
}

// Keep one large assembly only. Compare the bytes actually read, not path/mtime.
#[cfg(feature = "native-step")]
pub(crate) async fn disk_packet(source: Bytes) -> Bytes {
    use std::time::{Duration, Instant};
    struct Entry {
        source: Bytes,
        packet: Bytes,
        created: Instant,
        used: Instant,
    }
    static LAST: tokio::sync::Mutex<Option<Entry>> = tokio::sync::Mutex::const_new(None);
    const LIMIT: usize = 160 * 1024 * 1024;
    const TTL: Duration = Duration::from_secs(180);
    let mut cache = LAST.lock().await;
    if let Some(entry) = cache.as_mut() {
        if entry.used.elapsed() < TTL && entry.source == source {
            entry.used = Instant::now();
            return entry.packet.clone();
        }
    }
    *cache = None;
    let Ok(permit) = SLOT.acquire().await else {
        return Bytes::new();
    };
    let input = source.clone();
    let Ok(Some(raw)) = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        decode(&input)
    })
    .await
    else {
        return Bytes::new();
    };
    let packet = Bytes::from(raw);
    if source.len() + packet.len() <= LIMIT {
        let stamp = Instant::now();
        *cache = Some(Entry {
            source,
            packet: packet.clone(),
            created: stamp,
            used: stamp,
        });
        tokio::spawn(async move {
            let mut delay = TTL;
            loop {
                tokio::time::sleep(delay).await;
                let mut slot = LAST.lock().await;
                let Some(entry) = slot.as_ref() else { break };
                if entry.created != stamp {
                    break;
                }
                let elapsed = entry.used.elapsed();
                if elapsed >= TTL {
                    *slot = None;
                    break;
                }
                delay = TTL - elapsed;
            }
        });
    }
    packet
}

pub(crate) async fn available() -> &'static str {
    if cfg!(feature = "native-step") {
        "occt-v1"
    } else {
        "wasm"
    }
}

#[cfg(not(feature = "native-step"))]
pub(crate) async fn parse(_: Bytes) -> Result<Vec<u8>, StatusCode> {
    Err(StatusCode::NOT_IMPLEMENTED)
}

#[cfg(feature = "native-step")]
pub(crate) async fn parse(input: Bytes) -> Result<Vec<u8>, StatusCode> {
    // OCCT uses process-wide STEP settings. Do not mutate them concurrently.
    let permit = SLOT
        .try_acquire()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        decode(&input).ok_or(StatusCode::UNPROCESSABLE_ENTITY)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

#[cfg(feature = "native-step")]
fn decode(input: &[u8]) -> Option<Vec<u8>> {
    use std::ffi::c_void;
    unsafe extern "C" {
        fn mutis_step(
            data: *const u8,
            len: usize,
            context: *mut c_void,
            send: unsafe extern "C" fn(*mut c_void, *const u8, usize),
        ) -> bool;
    }
    unsafe extern "C" fn collect(context: *mut c_void, data: *const u8, len: usize) {
        // The bridge invokes this synchronously, before its output vector is dropped.
        unsafe {
            (*context.cast::<Vec<u8>>()).extend_from_slice(std::slice::from_raw_parts(data, len));
        }
    }
    if !input.trim_ascii_start().starts_with(b"ISO-10303-21;")
        || input
            .windows(13)
            .any(|s| s.eq_ignore_ascii_case(b"DOCUMENT_FILE"))
    {
        return None;
    }
    let mut output = Vec::<u8>::new();
    // Both slices stay alive for the call and no pointers are retained.
    let ok = unsafe {
        mutis_step(
            input.as_ptr(),
            input.len(),
            (&mut output as *mut Vec<u8>).cast(),
            collect,
        )
    };
    ok.then_some(output)
}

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

#[cfg(feature="native-step")]
pub(super) async fn bore_center(mut host:Request, step:usize, mut pin:Request, prefix:Option<usize>,
    radius:f64, gap:f64)->Option<[f64;8]> {
    host.features.truncate(step);
    if let Some(n)=prefix { pin.features.truncate(n); }
    let a=host.program().ok()?;
    let b=pin.program().ok()?;
    let ticket=solid_cache::ADMISSION.try_acquire().ok()?;
    let permit=SLOT.acquire().await.ok()?;
    tokio::task::spawn_blocking(move || {
        let _held=(ticket,permit);
        unsafe extern "C" {
            fn mutis_bore_center(p:*const f64,n:usize,step:usize,q:*const f64,m:usize,
                radius:f64,gap:f64,out:*mut f64)->bool;
        }
        let mut center=[0.;8];
        // Local XY, world point and unit direction. Buffers live through the call.
        let ok=unsafe {mutis_bore_center(a.as_ptr(),a.len(),step,b.as_ptr(),b.len(),radius,gap,center.as_mut_ptr())};
        (ok && center.iter().all(|x|x.is_finite() && x.abs()<=1e7)).then_some(center)
    }).await.ok()?
}

#[cfg(feature="native-step")]
pub(super) async fn receiver(mut host:Request,step:usize,insert:Request,depth:f64,gap:f64)->Option<[f64;5]> {
    host.features.truncate(step);
    let a=host.program().ok()?;
    let b=insert.program().ok()?;
    let ticket=solid_cache::ADMISSION.try_acquire().ok()?;
    let permit=SLOT.acquire().await.ok()?;
    tokio::task::spawn_blocking(move || {
        let _held=(ticket,permit);
        unsafe extern "C" {
            fn mutis_receiver(p:*const f64,n:usize,step:usize,q:*const f64,m:usize,
                depth:f64,gap:f64,out:*mut f64)->bool;
        }
        let mut result=[0.;5];
        // Both programs and the five output doubles live through this synchronous call.
        let ok=unsafe {mutis_receiver(a.as_ptr(),a.len(),step,b.as_ptr(),b.len(),depth,gap,result.as_mut_ptr())};
        (ok && result.iter().all(|x|x.is_finite())).then_some(result)
    }).await.ok()?
}

#[cfg(feature="native-step")]
pub(super) async fn cut_volume(mut request:Request,step:usize,depth:f64)->Option<f64>{
    request.features.truncate(step);
    let program=request.program().ok()?;
    let ticket=solid_cache::ADMISSION.try_acquire().ok()?;
    let permit=SLOT.acquire().await.ok()?;
    tokio::task::spawn_blocking(move || {
        let _held=(ticket,permit);
        unsafe extern "C" {
            fn mutis_cut_volume(p:*const f64,count:usize,step:usize,depth:f64)->f64;
        }
        // The checked program lives until the synchronous OCCT call returns.
        let removed=unsafe {mutis_cut_volume(program.as_ptr(),program.len(),step,depth)};
        (removed.is_finite() && removed>0.).then_some(removed)
    }).await.ok()?
}

#[cfg(feature="native-step")]
pub(super) async fn panel_planes(request:Request)->Option<Vec<[f64;9]>> {
    let program=request.program().ok()?;
    let ticket=solid_cache::ADMISSION.try_acquire().ok()?;
    let permit=SLOT.acquire().await.ok()?;
    tokio::task::spawn_blocking(move || {
        let _held=(ticket,permit);
        unsafe extern "C" {
            fn mutis_panel_planes(p:*const f64,n:usize,out:*mut f64,capacity:usize)->usize;
        }
        let mut planes=vec![[0.0_f64;9];128];
        // Native writes nine doubles per face, bounded by the supplied capacity.
        let n=unsafe {mutis_panel_planes(program.as_ptr(),program.len(),planes.as_mut_ptr().cast(),planes.len())};
        if n==0 || n>planes.len() {return None}
        planes.truncate(n);
        Some(planes)
    }).await.ok()?
}

#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(super) struct TravelHit {
    pub angle: f64,
    pub volume: f64,
    pub point: [f64;3],
    pub obstacle: u32,
    pub status: u32,
    pub moving_face: u32,
    pub obstacle_face: u32,
    pub axial_shift: [f64;3],
    pub moving_step_mask: u32,
    pub _pad: u32,
    pub endpoint_volume: f64,
}
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub(super) struct FitResult {
    pub pin_radius: f64,
    pub bore_radius: f64,
    pub offset: f64,
    pub engagement: f64,
    pub gap: f64,
    pub dx: f64,
    pub dy: f64,
    pub measured_depth: f64,
    pub covered_fraction: f64,
    pub reason: u32,
    pub status: u32,
    pub forward: TravelHit,
    pub reverse: TravelHit,
    pub missing_area: f64,
    pub missing_center: [f64;3],
    pub regions: [[f64;12];32],
    pub edge_mask: u32,
    pub region_count: u32,
}
pub(super) type Contacts = (Vec<[f64;6]>,Vec<u8>,Vec<FitResult>);
#[cfg(not(feature="native-step"))]
pub(super) async fn contacts(_:Vec<Request>,_:Vec<[f64;7]>)->Result<Contacts,StatusCode>{
    Err(StatusCode::NOT_IMPLEMENTED)
}
#[cfg(feature="native-step")]
pub(super) async fn contacts(requests:Vec<Request>,pairs:Vec<[f64;7]>)->Result<Contacts,StatusCode>{
    let ticket=solid_cache::ADMISSION.try_acquire().map_err(|_|StatusCode::SERVICE_UNAVAILABLE)?;
    let programs=requests.into_iter().map(Request::program).collect::<Result<Vec<_>,_>>()?;
    let permit=SLOT.acquire().await.map_err(|_|StatusCode::SERVICE_UNAVAILABLE)?;
    tokio::task::spawn_blocking(move||{
        let _held=(ticket,permit);
        unsafe extern "C" {
            fn mutis_contacts(p:*const *const f64,sizes:*const usize,n:usize,b:*mut f64,c:*mut u8,gaps:*mut f64,fits:*const f64,count:usize,results:*mut FitResult)->bool;
        }
        let n=programs.len();
        let ptrs:Vec<_>=programs.iter().map(|p|p.as_ptr()).collect();
        let sizes:Vec<_>=programs.iter().map(Vec::len).collect();
        let mut bounds=vec![[0.;6];n];
        let mut links=vec![0;n*n];
        let mut gaps=vec![-1.;n*n];
        let mut results=vec![FitResult::default();pairs.len()];
        for f in &pairs {
            let (i,j)=(f[0] as usize,f[1] as usize);
            if i>=n || j>=n || i==j {return Err(StatusCode::BAD_REQUEST)}
            gaps[i*n+j]=0.;gaps[j*n+i]=0.;
        }
        // All input slices and output buffers remain live for the synchronous call.
        if !unsafe {mutis_contacts(ptrs.as_ptr(),sizes.as_ptr(),n,bounds.as_mut_ptr().cast(),links.as_mut_ptr(),gaps.as_mut_ptr(),pairs.as_ptr().cast(),pairs.len(),results.as_mut_ptr())}{
            return Err(StatusCode::UNPROCESSABLE_ENTITY)
        }
        Ok((bounds,links,results))
    }).await.map_err(|_|StatusCode::INTERNAL_SERVER_ERROR)?
}

#[cfg(not(feature = "native-step"))]
pub(crate) async fn overlap(_: axum::Json<[Request; 2]>) -> Result<axum::Json<f64>, StatusCode> {
    Err(StatusCode::NOT_IMPLEMENTED)
}
#[cfg(feature = "native-step")]
pub(crate) async fn overlap(
    axum::Json([left, right]): axum::Json<[Request; 2]>,
) -> Result<axum::Json<f64>, StatusCode> {
    let (a, b) = (left.program()?, right.program()?);
    let ticket = solid_cache::ADMISSION.try_acquire().map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    let permit = SLOT
        .acquire()
        .await
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let _ticket = ticket;
        unsafe extern "C" {
            fn mutis_overlap(a: *const f64, na: usize, b: *const f64, nb: usize) -> f64;
        }
        // Both programs are borrowed only for the synchronous call.
        let volume = unsafe { mutis_overlap(a.as_ptr(), a.len(), b.as_ptr(), b.len()) };
        if volume.is_finite() && volume >= 0. {
            Ok(axum::Json(volume))
        } else {
            Err(StatusCode::UNPROCESSABLE_ENTITY)
        }
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

pub(super) type Output = (Vec<u8>, usize, [f64; 7]);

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
    let mut metrics = [0.; 7];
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

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn a_thin_round_on_a_large_ring_meshes_without_folds() {
    use std::io::{Cursor, Read};
    // Four rings in one part, as in the reported relief: the default mesh follows the size of the whole part.
    let rings: Vec<_> = [[0, 137], [0, -137], [137, 0], [-137, 0]].iter().flat_map(|&[x, y]| [86, 61].map(|r|
        serde_json::json!({"kind":"circle","a":[x,y],"b":[x + r,y],"construction":false,"sides":6,"width":1,"sweep":90}))).collect();
    let ring = serde_json::json!([
        {"kind":"extrude","value":5,"sketch":{"plane":{"origin":[0,0,26],"normal":[0,0,1]},"strokes":rings}},
        {"kind":"fillet","value":2,"edges":["zmax"]}
    ]);
    let request: Request = serde_json::from_value(serde_json::json!({ "features": ring })).unwrap();
    let (data, step, _) = run(request.program().unwrap()).await.unwrap();
    // Exercise the actual .mscad archive, including its embedded STEP and mesh.
    let id = "12345678-1234-4123-8123-123456789012";
    let manifest = serde_json::to_vec(&serde_json::json!({
        "format": "mscad", "version": 1, "unit": "mm",
        "history": {"current": {"parts": [{"id": id, "features": ring}]}}
    })).unwrap();
    let mut frames = Vec::new();
    for frame in [manifest.as_slice(), b"", &data[..step], &data[step..]] {
        frames.extend((frame.len() as u32).to_le_bytes());
        frames.extend_from_slice(frame);
    }
    let file = mutis_cad::io::write(&frames).unwrap();
    assert_eq!(mutis_cad::io::read(&file).unwrap(), manifest);
    let mut archive = zip::ZipArchive::new(Cursor::new(file)).unwrap();
    let mut source = Vec::new();
    let mut cached = Vec::new();
    archive.by_name(&format!("geometry/{id}.step")).unwrap().read_to_end(&mut source).unwrap();
    archive.by_name(&format!("cache/{id}.bin")).unwrap().read_to_end(&mut cached).unwrap();
    assert!(std::str::from_utf8(&source).unwrap().contains("TOROIDAL_SURFACE"));
    assert_eq!(cached.as_slice(), &data[step..]);
    let reloaded = {
        let _permit = SLOT.acquire().await.unwrap();
        decode(&source).expect("read exported STEP")
    };
    for packet in [&cached, &reloaded] {
        tests::check_packet(packet, r#"
            // The two 2 mm fillets run on circles of radius 61+2 and 86-2 at Z=29.
            let error = 0, rounds = 0;
            for (const mesh of meshes) {
                const p = mesh.attributes.position.array, index = mesh.index.array;
                for (const {first, last} of mesh.brep_faces) {
                    let low = Infinity, high = -Infinity;
                    for (let i = 3*first; i < 3*(last+1); i++) {
                        const z = p[3*index[i]+2];
                        low = Math.min(low,z);
                        high = Math.max(high,z);
                    }
                    if (Math.abs(low-29) > 1e-4 || Math.abs(high-31) > 1e-4) continue;
                    rounds++;
                    for (let t = first; t <= last; t++) for (let j = 0; j < 3; j++) {
                        const a = 3*index[3*t+j], b = 3*index[3*t+(j+1)%3];
                        const x = (p[a]+p[b])/2, y = (p[a+1]+p[b+1])/2, z = (p[a+2]+p[b+2])/2;
                        const r = Math.min(Math.hypot(Math.abs(x)-137,y), Math.hypot(x,Math.abs(y)-137));
                        const distance = Math.hypot(Math.min(Math.abs(r-63),Math.abs(r-84)),z-29);
                        error = Math.max(error, Math.abs(distance-2));
                    }
                }
            }
            console.log({rounds, maxChordErrorMm: error, bytes: data.length});
            assert.equal(rounds,8);
            assert.ok(error <= 0.025);
        "#);
    }
    let words: Vec<u32> = data[step..].chunks_exact(4).map(|b| u32::from_le_bytes(b.try_into().unwrap())).collect();
    let mut at = 0;
    let mut word = || { at += 1; words[at - 1] as usize };
    for _ in 0..2 {
        word();
        for _ in 0..word().div_ceil(4) { word(); }
    }
    assert_eq!(word(), 0, "solid colour");
    let mut folded = 0;
    while word() == 1 {
        assert_eq!(word(), 0, "face colour");
        let [size, normals, indices] = [word() / 4, word() / 4, word() / 4];
        let mut floats = |n| (0..n).map(|_| f64::from(f32::from_bits(word() as u32))).collect::<Vec<_>>();
        let (points, facing) = (floats(size), floats(normals));
        for _ in 0..indices / 3 {
            let corners = [word(), word(), word()];
            let p = corners.map(|i| [0, 1, 2].map(|k| points[i * 3 + k]));
            let [e, f] = [1, 2].map(|i| [0, 1, 2].map(|k| p[i][k] - p[0][k]));
            let cross = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
            let mean = [0, 1, 2].map(|k| corners.iter().map(|i| facing[i * 3 + k]).sum::<f64>());
            let length = |v: [f64; 3]| v.iter().map(|x| x * x).sum::<f64>().sqrt();
            let cosine = (0..3).map(|k| cross[k] * mean[k]).sum::<f64>() / length(cross) / length(mean);
            folded += usize::from(length(cross) > 1e-3 && cosine < 0.5);
        }
    }
    assert_eq!(folded, 0);
}

#[tokio::test]
async fn primitive_rejects_bad_inputs_before_occt() {
    use axum::response::IntoResponse;
    use serde_json::{json, Value};
    let sketch = json!({"plane":{"origin":[0,0,0],"normal":[0,0,1]},
        "strokes":[{"kind":"rect","a":[0,0],"b":[10,10],"sides":6,"width":1,"sweep":90}]});
    let base = json!({"kind":"extrude","value":5,"sketch":sketch});
    let mut side = sketch.clone();
    side["plane"]["normal"] = json!([0,1,0]);
    let mut bad_plane = base.clone();
    bad_plane["sketch"]["plane"]["normal"] = json!([0,0,0]);
    let mut flat = base.clone();
    flat["sketch"]["strokes"][0]["b"] = json!([0,10]);
    let mut line = flat.clone();
    line["sketch"]["strokes"][0]["kind"] = json!("line");
    line["sketch"]["strokes"][0]["b"] = json!([0,0]);
    for (features, code, step, stroke) in [
        (json!([bad_plane]), "INVALID_PLANE", 1, 0),
        (json!([flat]), "ZERO_LENGTH", 1, 1),
        (json!([line]), "ZERO_LENGTH", 1, 1),
        (json!([{"kind":"extrude","value":5}]), "MISSING_SKETCH", 1, 0),
        (json!([{"kind":"extrude","value":0,"sketch":sketch}]), "INVALID_VALUE", 1, 0),
        (json!([base,base]), "INVALID_OPERATION", 2, 0),
        (json!([base,{"kind":"cut","value":5,"support":"end","sketch":side}]), "INVALID_SUPPORT", 2, 0),
        (json!([base,{"kind":"fuse","value":5,"support":"through","sketch":sketch}]), "INVALID_SUPPORT", 2, 0),
        (json!([base,{"kind":"fillet","value":0}]), "INVALID_RADIUS", 2, 0),
        (json!([base,{"kind":"fillet","value":1,"edges":["xmin","xmax"]}]), "INVALID_EDGE_SELECTION", 2, 0),
    ] {
        let req = serde_json::from_value(json!({"features":features})).unwrap();
        let response = create(axum::Json(req)).await.unwrap().into_response();
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(response.headers()["x-failed-feature"], step.to_string());
        let body = axum::body::to_bytes(response.into_body(), 1024).await.unwrap();
        let detail: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(detail["source"], "validation");
        assert_eq!(detail["code"], code);
        assert_eq!(detail["stroke"], stroke);
    }
}

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn repair_candidates_preserve_geometry_and_require_a_valid_rebuild() {
    use axum::response::IntoResponse;
    use serde_json::{json, Value};
    let line = |a: [f64; 2], b: [f64; 2]| {
        json!({"kind":"line","a":a,"b":b,"width":1,"sides":6,"sweep":90})
    };
    let profile = |gap: f64| json!({
        "plane":{"origin":[0,0,0],"normal":[0,0,1]},
        "strokes":[line([0.,0.],[20.,0.]),line([20.,0.],[20.,10.]),
            line([20.,10.],[0.,10.]),line([0.,10.],[0.,gap]),
            {"kind":"circle","a":[5,5],"b":[7,5],"width":1,"sides":6,"sweep":90}]
    });
    let request = |s: &Value| serde_json::from_value::<Request>(
        json!({"features":[{"kind":"extrude","value":5,"sketch":s}]})
    ).unwrap();
    async fn rejection(req: Request) -> Value {
        let response = create(axum::Json(req)).await.unwrap().into_response();
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        serde_json::from_slice(&axum::body::to_bytes(response.into_body(), 512*1024).await.unwrap()).unwrap()
    }
    let reference = run(request(&profile(0.)).program().unwrap()).await.unwrap().2;
    assert!((reference[6] - (200. - 4.*std::f64::consts::PI)*5.).abs() < 1e-6);
    for gap in [5e-7, 1e-6, 1.01e-6] {
        let mut s = profile(gap);
        let detail = rejection(request(&s)).await;
        let repair = &detail["repair"];
        if gap > 1e-6 {
            assert!(repair.is_null());
            continue;
        }
        assert_eq!(repair["joined"], 1);
        assert_eq!(repair["maxShiftMm"], gap);
        s["strokes"] = repair["strokes"].clone();
        let req = request(&s);
        assert!(req.features[0].repair_profile().is_none());
        let measured = run(req.program().unwrap()).await.unwrap().2;
        for (actual,expected) in measured.iter().zip(reference) {
            assert!((actual-expected).abs() < 1e-6);
        }
    }
    let mut shuffled = profile(0.);
    let strokes = shuffled["strokes"].as_array_mut().unwrap();
    strokes.swap(1,2);
    strokes.insert(1,line([20.,0.],[0.,0.]));
    let repair = rejection(request(&shuffled)).await["repair"].clone();
    assert_eq!(repair["removed"], 1);
    shuffled["strokes"] = repair["strokes"].clone();
    assert_eq!(run(request(&shuffled).program().unwrap()).await.unwrap().2,reference);
    let mut protected = profile(5e-7);
    protected["constraints"] = json!([{"kind":"horizontal","i":0}]);
    assert!(rejection(request(&protected)).await.get("repair").is_none());
    let mut ambiguous = profile(5e-7);
    ambiguous["strokes"].as_array_mut().unwrap().push(line([0.,0.],[3.,3.]));
    assert!(request(&ambiguous).features[0].repair_profile().is_none());
    let mut outside = profile(5e-7);
    outside["strokes"][4]["a"] = json!([30,5]);
    outside["strokes"][4]["b"] = json!([32,5]);
    assert!(request(&outside).features[0].repair_profile().is_none());
    let mut changed_bounds = profile(5e-7);
    changed_bounds["strokes"][3]["b"] = json!([-0.0000005,0]);
    assert!(request(&changed_bounds).features[0].repair_profile().is_none());
    let mut gap = profile(5e-7);
    gap["strokes"][4]["kind"] = json!("slot");
    assert!(request(&gap).features[0].repair_profile().is_none());
    let sweep: Request = serde_json::from_value(json!({"features":[{
        "kind":"sweep","value":0,"sketch":profile(0.),"second":profile(5e-7)
    }]})).unwrap();
    assert!(sweep.features[0].repair_profile().is_none());
    let mut clockwise = profile(0.);
    let strokes = clockwise["strokes"].as_array_mut().unwrap();
    strokes[..4].reverse();
    for edge in &mut strokes[..4] {
        let start = edge["a"].clone();
        edge["a"] = edge["b"].clone();
        edge["b"] = start;
    }
    strokes.swap(1,2);
    let sorted = rejection(request(&clockwise)).await;
    clockwise["strokes"] = sorted["repair"]["strokes"].clone();
    assert_eq!(clockwise["strokes"][0]["a"], json!([0.,0.]));
    assert_eq!(clockwise["strokes"][0]["b"], json!([20.,0.]));
    assert!(request(&clockwise).features[0].repair_profile().is_none());
    let mut crossing = profile(0.);
    crossing["strokes"] = json!([line([0.,0.],[8.,8.]),line([0.,8.],[10.,0.]),
        line([8.,8.],[0.,8.]),line([10.,0.],[0.,0.])]);
    let candidate = rejection(request(&crossing)).await;
    crossing["strokes"] = candidate["repair"]["strokes"].clone();
    assert_eq!(rejection(request(&crossing)).await["code"],"SELF_INTERSECTION");
}

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn preflight_checks_contours_and_edge_targets() {
    use serde_json::{json, Value};
    let stroke = |kind: &str, a: [i32;2], b: [i32;2]| {
        json!({"kind":kind,"a":a,"b":b,"sides":6,"width":1,"sweep":180})
    };
    let line = |a,b| stroke("line",a,b);
    let sketch = |strokes: Value| json!({"plane":{"origin":[0,0,0],"normal":[0,0,1]},"strokes":strokes});
    let extrude = |strokes: Value| json!({"kind":"extrude","value":5,"sketch":sketch(strokes)});
    let plate = extrude(json!([stroke("rect",[0,0],[20,20])]));
    let pair = extrude(json!([stroke("rect",[0,0],[20,20]),stroke("rect",[40,0],[60,20])]));
    let circle = stroke("circle",[5,5],[7,5]);
    let disk = extrude(json!([circle]));
    let arc = stroke("arc",[0,0],[10,0]);
    let arch = |y| extrude(json!([arc,line([-10,0],[-5,y]),line([-5,y],[5,y]),line([5,y],[10,0])]));
    let cut = |x| json!({"kind":"cut","value":5,"support":"fixed",
        "sketch":sketch(json!([circle,stroke("circle",[x,5],[x+2,5])]))});
    let edge = json!({"kind":"fillet","value":1,"edges":["xmin","ymin"]});
    let placed:Request=serde_json::from_value(json!({"features":[plate],
        "placement":{"xyz":[160,342,5],"yaw":0}})).unwrap();
    let (_,_,bounds)=run(placed.program().unwrap()).await.unwrap();
    assert_eq!(&bounds[..3], &[160.,342.,5.]);
    async fn check(features: Value) -> Result<(), &'static str> {
        let req: Request = serde_json::from_value(json!({"features":features})).unwrap();
        run(req.program().unwrap()).await.map(|_| ()).map_err(|(_,e)|e.code)
    }
    for (features, code) in [
        (json!([extrude(json!([line([0,0],[5,0]),line([5,0],[0,0])]))]), "DUPLICATE_EDGE"),
        (json!([extrude(json!([line([0,0],[10,10]),line([10,10],[0,10]),line([0,10],[10,0]),line([10,0],[0,0])]))]), "SELF_INTERSECTION"),
        (json!([arch(9)]), "SELF_INTERSECTION"),
        (json!([plate,cut(40)]), "CUT_NO_EFFECT"),
        (json!([pair,cut(30)]), "CUT_NO_EFFECT"),
        (json!([disk,edge]), "NO_MATCHING_EDGE"),
        (json!([disk,{"kind":"fillet","value":1,"edges":["zmax|xmin+ymin"]}]), "NO_MATCHING_EDGE"),
        (json!([extrude(json!([stroke("rect",[0,0],[20,20]),stroke("circle",[2,5],[4,5])]))]), "CONTOURS_TOUCH"),
    ] {
        assert_eq!(check(features.clone()).await, Err(code), "{features}");
    }
    for features in [
        json!([arch(3)]),
        json!([plate,cut(14)]),
        json!([pair,cut(50)]),
        json!([plate,edge]),
        json!([plate,{"kind":"chamfer","value":1,"edges":["xmin+ymax|xmax+ymax"]}]),
        json!([extrude(json!([stroke("rect",[0,0],[20,20]),stroke("circle",[3,5],[5,5])]))]),
        json!([extrude(json!([circle,stroke("circle",[40,5],[42,5])]))]),
    ] {
        assert_eq!(check(features.clone()).await, Ok(()), "{features}");
    }
    let req=serde_json::from_value(json!({"features":[plate,{"kind":"fillet","value":40,
        "edges":["xmin+ymax|xmax+ymax"]}]})).unwrap();
    let (_,error)=generate(req).await.unwrap_err();
    assert_eq!(error["code"],"FILLET_FAILED");
    let tested=error["testedSizeMm"].as_f64().unwrap();
    assert!(tested>9.9 && tested<=10.,"{error}");
    let missing=serde_json::from_value(json!({"features":[disk,{"kind":"fillet","value":1,
        "edges":["zmax|xmin+ymin"]}]})).unwrap();
    let (_,error)=generate(missing).await.unwrap_err();
    assert_eq!(error["other"],2);
}

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn primitive_reports_native_diagnostics() {
    use axum::response::IntoResponse;
    use serde_json::{json, Value};
    let sketch =
        |strokes: Value| json!({"plane":{"origin":[0,0,0],"normal":[0,0,1]},"strokes":strokes});
    let stroke = |kind: &str, x: i32| json!({"kind":kind,"a":[x,0],"b":[x+10,10],"sides":6,"width":1,"sweep":90});
    let rect = stroke("rect", 0);
    let line = stroke("line", 0);
    let extrude = |strokes: Value| json!({"kind":"extrude","value":5,"sketch":sketch(strokes)});
    let request =
        |features: Value| serde_json::from_value::<Request>(json!({"features":features})).unwrap();
    let base = extrude(json!([rect]));
    let far = sketch(json!([stroke("rect", 20)]));
    let mut open = base.clone();
    open["kind"] = json!("loft");
    open["second"] = sketch(json!([line]));
    for (features, code, step, sketch, stroke, contour, other) in [
        (
            json!([extrude(json!([line]))]),
            "OPEN_PROFILE",
            1,
            1,
            0,
            1,
            0,
        ),
        (
            json!([extrude(json!([line, stroke("line", 20)]))]),
            "DISCONNECTED_STROKE",
            1,
            1,
            2,
            1,
            0,
        ),
        (
            json!([extrude(json!([rect, stroke("rect", 10)]))]),
            "CONTOURS_TOUCH",
            1,
            1,
            0,
            2,
            1,
        ),
        (json!([open]), "OPEN_PROFILE", 1, 2, 0, 0, 0),
        (
            json!([base,{"kind":"common","value":5,"sketch":far}]),
            "INVALID_SOLID",
            2,
            1,
            0,
            0,
            0,
        ),
        (
            json!([base,{"kind":"cut","value":5,"sketch":far}]),
            "CUT_NO_EFFECT",
            2,
            1,
            1,
            1,
            0,
        ),
    ] {
        let response = create(axum::Json(request(features)))
            .await
            .unwrap()
            .into_response();
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        assert_eq!(response.headers()["x-failed-feature"], step.to_string());
        let body = axum::body::to_bytes(response.into_body(), 1024)
            .await
            .unwrap();
        let mut diagnostic = serde_json::from_slice::<Value>(&body).unwrap();
        if code == "CUT_NO_EFFECT" {
            let gap = diagnostic.as_object_mut().unwrap().remove("errorMm").unwrap();
            assert!((gap.as_f64().unwrap()-10.).abs()<1e-6);
            let nearest=diagnostic.as_object_mut().unwrap().remove("nearest").unwrap();
            let delta:[f64;3]=serde_json::from_value(nearest["delta"].clone()).unwrap();
            assert!((delta.iter().map(|v|v*v).sum::<f64>().sqrt()-10.).abs()<1e-6);
        }
        assert_eq!(
            diagnostic,
            json!({
                "code":code, "step":step, "sketch":sketch, "stroke":stroke, "contour":contour, "other":other
            })
        );
    }
    // Exercise the native guard without relaxing the public API's minimum length.
    let mut p = request(json!([base])).program().unwrap();
    p[9] = 0.;
    let (status, failure) = run(p).await.unwrap_err();
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(failure.code, "EXTRUDE_FAILED");
}

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn step_reference_delta() {
    fn compare(a:&[u8], b:&[u8]) -> [f64;4] {
        unsafe extern "C" {
            fn mutis_step_delta(a:*const u8,na:usize,b:*const u8,nb:usize,out:*mut f64)->bool;
        }
        let mut out=[0.;4];
        // Synchronous OCCT read. Neither input is stored or sent to the AI.
        assert!(unsafe {mutis_step_delta(a.as_ptr(),a.len(),b.as_ptr(),b.len(),out.as_mut_ptr())});
        out
    }
    async fn block(x:f64,width:f64)->Vec<u8>{
        let req=serde_json::from_value(serde_json::json!({"shape":{"kind":"box","length":width,"width":10,"height":10},"transform":[x,0,0,0,0,0,1]})).unwrap();
        let (mut data,n,_)=generate(req).await.unwrap();
        data.truncate(n);
        data
    }
    let reference=block(0.,10.).await;
    for (x,w,missing,extra) in [(0.,10.,0.,0.),(5.,10.,500.,500.),(0.,10.5,0.,50.)] {
        let delta=compare(&reference,&block(x,w).await);
        assert!((delta[2]-missing).abs()<1e-5 && (delta[3]-extra).abs()<1e-5,"{delta:?}");
    }
    if let Some(path)=std::env::var_os("MSCAD_REFERENCE_STEP") {
        let a=std::fs::read(path).unwrap();
        let b=std::fs::read(std::env::var_os("MSCAD_CANDIDATE_STEP").unwrap()).unwrap();
        let [reference,candidate,missing,extra]=compare(&a,&b);
        println!("STEP mm3 reference={reference} candidate={candidate} missing={missing} extra={extra}");
    }
}

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn feature_geometry() {
    use serde_json::json;
    let cube = |x: f64| -> Request {
        serde_json::from_value(json!({"shape":{"kind":"box","length":10,"width":10,"height":10},"transform":[x,0,0,0,0,0,1]})).unwrap()
    };
    for (x, expected) in [(5., 500.), (10., 0.), (25., 0.)] {
        let vol = overlap(axum::Json([cube(0.), cube(x)])).await.unwrap().0;
        assert!((vol - expected).abs() < 1e-6);
    }
    let sketch = |kind: &str, a: [i32; 2], b: [i32; 2], z: i32| {
        json!({
            "plane":{"origin":[0,0,z],"normal":[0,0,1]},
            "strokes":[{"kind":kind,"a":a,"b":b,"sides":6,"width":10,"sweep":90}]
        })
    };
    let rect = sketch("rect", [0, 0], [100, 50], 0);
    let disk = sketch("circle", [50, 25], [55, 25], 20);
    let base = json!({"kind":"extrude","value":20,"sketch":rect});
    let mut path = sketch("line", [0, 0], [0, 20], 0);
    path["plane"]["normal"] = json!([0, -1, 0]);
    let pi = std::f64::consts::PI;
    let mut plate = vec![json!({"kind":"extrude","value":5,
        "sketch":sketch("rect",[0,0],[500,300],0)})];
    for (x, y) in [(20, 20), (480, 20), (480, 280), (20, 280)] {
        plate.push(json!({"kind":"cut","support":"through","value":-5,
            "sketch":sketch("circle",[x,y],[x+5,y],5)}));
    }
    plate.push(json!({"kind":"fillet","vertical":true,"value":15}));
    let requests = [
        (
            "plate",
            json!(plate),
            (500. * 300. - (4. - pi) * 225. - 100. * pi) * 5.,
        ),
        ("extrude", json!([base]), 100000.),
        (
            "linked30",
            json!([{"kind":"extrude","value":30,"sketch":rect},
                {"kind":"cut","value":-20,"support":"through","sketch":disk}]),
            150000. - 750. * pi,
        ),
        (
            "blind30",
            json!([{"kind":"extrude","value":30,"sketch":rect},
                {"kind":"cut","value":-5,"support":"end","sketch":disk}]),
            150000. - 125. * pi,
        ),
        (
            "cut",
            json!([base,{"kind":"cut","value":-20,"sketch":disk}]),
            100000. - 500. * pi,
        ),
        (
            "fuse",
            json!([base,{"kind":"fuse","value":10,"sketch":disk}]),
            100000. + 250. * pi,
        ),
        (
            "common",
            json!([base,{"kind":"common","value":-10,"sketch":disk}]),
            250. * pi,
        ),
        (
            "revolve",
            json!([{"kind":"revolve","sketch":rect,"value":360}]),
            250000. * pi,
        ),
        (
            "loft",
            json!([{"kind":"loft","sketch":rect,"second":sketch("rect",[0,0],[100,50],20),"value":0}]),
            100000.,
        ),
        (
            "sweep",
            json!([{"kind":"sweep","sketch":sketch("circle",[0,0],[5,0],0),"second":path,"value":0}]),
            500. * pi,
        ),
        (
            "curvedrod",
            json!([{"kind":"curvedrod","value":0,"points":[[0,0,0,5],[15,5,50,7],[0,10,100,8]]}]),
            -1.,
        ),
        (
            "two rear corners R25",
            json!([base,{"kind":"fillet","value":25,"edges":["xmin+ymax|xmax+ymax"]}]),
            100000. - 2.*625.*(1.-pi/4.)*20.,
        ),
        (
            "one corner",
            json!([base,{"kind":"fillet","value":2,"edges":["xmin","ymax"]}]),
            100000. - (4. - pi) * 20.,
        ),
        (
            "top rim",
            json!([base,{"kind":"chamfer","value":2,"edges":["zmax"]}]),
            100000. - 600. + 32. / 3.,
        ),
        (
            "no edge",
            json!([{"kind":"extrude","sketch":disk,"value":20},{"kind":"fillet","value":1,"edges":["xmin","ymin"]}]),
            0.,
        ),
        ("fillet", json!([base,{"kind":"fillet","value":2}]), -1.),
        ("chamfer", json!([base,{"kind":"chamfer","value":2}]), -1.),
        (
            "shell",
            json!([base,{"kind":"shell","axis":2,"value":2}]),
            100000. - 96. * 46. * 18.,
        ),
        (
            "pattern",
            json!([base,{"kind":"pattern","value":110,"count":3}]),
            300000.,
        ),
        ("mirror", json!([base,{"kind":"mirror","value":0}]), 100000.),
        (
            "open",
            json!([{"kind":"extrude","sketch":sketch("line",[0,0],[1,1],0),"value":1}]),
            0.,
        ),
        (
            "miss",
            json!([base,{"kind":"cut","sketch":disk,"value":10}]),
            0.,
        ),
    ];
    use axum::response::IntoResponse;
    let bad: Request =
        serde_json::from_value(json!({"features":[base,{"kind":"cut","sketch":disk,"value":10}]}))
            .unwrap();
    let response = create(axum::Json(bad)).await.unwrap().into_response();
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
    assert_eq!(response.headers()["x-failed-feature"], "2");
    let _permit = SLOT.acquire().await.unwrap();
    for (name, list, expected) in requests {
        let req: Request = serde_json::from_value(json!({"features":list})).unwrap();
        let result =
            build(mutis_cad::features::program(req.shape, req.placement, &req.features).unwrap());
        if expected == 0. {
            assert_eq!(
                result.unwrap_err().location.step,
                if name == "open" { 1 } else { 2 },
                "{name}"
            );
            continue;
        }
        let (data, n, m) = result.unwrap_or_else(|error| panic!("{name} failed: {error:?}"));
        eprintln!("measured {name} {m:?}");
        if name == "curvedrod" {
            assert!(m[3] > 20. && m[6] > 8000.);
        }
        if name == "plate" {
            for (a, b) in m.iter().zip([0., 0., 0., 500., 300., 5.]) {
                assert!((a - b).abs() < 1e-6);
            }
        }
        if expected > 0. {
            assert!((m[6] - expected).abs() < 1e-4, "{name}");
        } else {
            assert!(m[6] > 0. && m[6] < 100000.);
        }
        if matches!(name, "extrude" | "cut" | "linked30" | "blind30") {
            let height = if name.ends_with("30") { 30. } else { 20. };
            for (a, b) in m.iter().zip([0., 0., 0., 100., 50., height]) {
                assert!((a - b).abs() < 1e-6);
            }
        }
        assert!(decode(&data[..n]).is_some(), "{name} STEP");
    }
}

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn primitives_round_trip() {
    use mutis_cad::{Placement, Primitive};
    use std::f64::consts::PI;
    for (shape, volume) in [
        (
            Primitive::Box {
                length: 100.,
                width: 50.,
                height: 20.,
            },
            100000.,
        ),
        (
            Primitive::Cylinder {
                radius: 10.,
                height: 30.,
            },
            3000. * PI,
        ),
        (
            Primitive::Cone {
                radius: 10.,
                height: 30.,
            },
            1000. * PI,
        ),
        (Primitive::Sphere { radius: 3. }, 36. * PI),
    ] {
        let (bytes, n, m) = run(shape.parameters(Placement::default()).unwrap().to_vec())
            .await
            .unwrap();
        println!("bounds and volume: {m:?}");
        assert!((m[6] - volume).abs() < 1e-6);
        if matches!(shape, Primitive::Box { .. }) {
            tests::check_cube_packet(&bytes[n..]);
            for (a, b) in m.iter().zip([0., 0., 0., 100., 50., 20.]) {
                assert!((a - b).abs() < 1e-6);
            }
        }
        assert!(bytes[..n].starts_with(b"ISO-10303-21;"));
        assert!(bytes[n..].starts_with(&1u32.to_le_bytes()));
        let _permit = SLOT.acquire().await.unwrap();
        let round_trip = decode(&bytes[..n]).unwrap();
        assert!(round_trip.len() > 100);
        if matches!(shape, Primitive::Box { .. }) {
            tests::check_cube_packet(&round_trip);
        }
    }
}

#[tokio::test]
async fn primitive_invalid_radius() {
    let req = Request {
        transform: None,
        shape: Some(mutis_cad::Primitive::Sphere { radius: -1. }),
        features: vec![],
        placement: Default::default(),
    };
    assert!(matches!(
        create(axum::Json(req)).await,
        Err(StatusCode::BAD_REQUEST)
    ));
}

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn contours_make_holes_and_separate_bodies() {
    use serde_json::{Value, json};
    use std::f64::consts::PI;
    let stroke = |kind: &str, a: [f64; 2], b: [f64; 2], grid: Option<[f64; 4]>| json!({"kind":kind,"a":a,"b":b,"sides":6,"width":1,"sweep":90,"grid":grid});
    let sketch = |strokes: Vec<Value>| json!({"plane":{"origin":[0,0,0],"normal":[0,0,1]},"strokes":strokes});
    async fn volume(features: Value) -> Result<f64, StatusCode> {
        let request: Request = serde_json::from_value(json!({"features":features})).unwrap();
        run(request.program()?)
            .await
            .map(|(_, _, m)| m[6])
            .map_err(|e| e.0)
    }
    let extrude =
        |strokes: Vec<Value>| json!([{"kind":"extrude","value":10,"sketch":sketch(strokes)}]);
    let plate = stroke("rect", [0., 0.], [100., 50.], None);
    let hole = stroke("circle", [20., 15.], [25., 15.], None);
    let grid = stroke("circle", [20., 15.], [25., 15.], Some([4., 2., 20., 20.]));
    let disc = PI * 25. * 10.;
    for (strokes, expected) in [
        (vec![plate.clone(), hole.clone()], 50_000. - disc),
        // The outline is the outer contour, not the first one listed.
        (vec![hole.clone(), plate.clone()], 50_000. - disc),
        (vec![plate.clone(), grid.clone()], 50_000. - 8. * disc),
        // Separate contours are separate bodies: slats from one stroke.
        (
            vec![stroke("rect", [0., 0.], [2., 50.], Some([10., 1., 8., 0.]))],
            10. * 1000.,
        ),
    ] {
        let got = volume(extrude(strokes)).await.unwrap();
        assert!((got - expected).abs() < 1e-3, "{got} != {expected}");
    }
    let mut bolted = extrude(vec![plate.clone()]);
    bolted
        .as_array_mut()
        .unwrap()
        .push(json!({"kind":"cut","value":10,"sketch":sketch(vec![grid.clone()])}));
    assert!((volume(bolted).await.unwrap() - (50_000. - 8. * disc)).abs() < 1e-3);
    // A perforated panel: hundreds of holes from one stroke.
    let started = std::time::Instant::now();
    let panel = vec![
        stroke("rect", [0., 0.], [390., 230.], None),
        stroke(
            "polygon",
            [12., 12.],
            [16., 12.],
            Some([31., 18., 12., 12.]),
        ),
    ];
    let got = volume(extrude(panel)).await.unwrap();
    assert!(got > 0. && got < 390. * 230. * 10.);
    println!("558 octagon holes: {:?}", started.elapsed());
    for (columns, rows) in [(10., 10.), (20., 10.), (20., 20.)] {
        let started = std::time::Instant::now();
        let panel = vec![
            stroke("rect", [0., 0.], [390., 230.], None),
            stroke(
                "circle",
                [12., 12.],
                [15., 12.],
                Some([columns, rows, 18., 11.]),
            ),
        ];
        volume(extrude(panel)).await.unwrap();
        println!("{} round holes: {:?}", columns * rows, started.elapsed());
    }
    // A rounded frame: outline and opening are each four lines and four arcs.
    let rounded = |x: f64, y: f64, w: f64, h: f64, r: f64| {
        let (x1, y1) = (x + w, y + h);
        let arc = |centre: [f64; 2], start: [f64; 2]| stroke("arc", centre, start, None);
        let line = |a: [f64; 2], b: [f64; 2]| stroke("line", a, b, None);
        vec![
            line([x + r, y], [x1 - r, y]),
            arc([x1 - r, y + r], [x1 - r, y]),
            line([x1, y + r], [x1, y1 - r]),
            arc([x1 - r, y1 - r], [x1, y1 - r]),
            line([x1 - r, y1], [x + r, y1]),
            arc([x + r, y1 - r], [x + r, y1]),
            line([x, y1 - r], [x, y + r]),
            arc([x + r, y + r], [x, y + r]),
        ]
    };
    let area = |w: f64, h: f64, r: f64| w * h - (4. - PI) * r * r;
    let frame = [
        rounded(0., 0., 430., 260., 55.),
        rounded(30., 30., 370., 200., 30.),
    ]
    .concat();
    let got = volume(extrude(frame)).await.unwrap();
    assert!((got - (area(430., 260., 55.) - area(370., 200., 30.)) * 10.).abs() < 1e-2);
    // A tube along a path: the profile keeps its hole.
    let section = sketch(vec![
        stroke("circle", [0., 0.], [10., 0.], None),
        stroke("circle", [0., 0.], [8., 0.], None),
    ]);
    let path = json!({"plane":{"origin":[0,0,0],"normal":[0,-1,0]},"strokes":[stroke("line", [0., 0.], [0., 100.], None)]});
    let got = volume(json!([{"kind":"sweep","value":0,"sketch":section,"second":path}]))
        .await
        .unwrap();
    assert!((got - 3600. * PI).abs() < 1e-2, "{got}");
    for bad in [
        // Crossing contours.
        vec![hole.clone(), stroke("circle", [26., 15.], [31., 15.], None)],
        vec![
            plate.clone(),
            stroke("circle", [100., 25.], [105., 25.], None),
        ],
        // A contour inside a hole.
        vec![
            plate.clone(),
            stroke("circle", [50., 25.], [70., 25.], None),
            stroke("circle", [50., 25.], [55., 25.], None),
        ],
        // An open line next to a closed outline.
        vec![plate.clone(), stroke("line", [10., 10.], [20., 10.], None)],
        // A grid on an open stroke.
        vec![stroke("line", [0., 0.], [10., 0.], Some([2., 1., 20., 0.]))],
    ] {
        assert!(volume(extrude(bad.clone())).await.is_err(), "{bad:?}");
    }
}

#[cfg(all(test, feature = "native-step"))]
#[tokio::test]
async fn primitive_api_response() {
    use axum::{handler::Handler, response::IntoResponse};
    for (failed,expected) in [(0,422),(1,200),(2,422)] {
        let body=serde_json::json!({"failed":failed,"request":{
            "shape":{"kind":"box","length":100,"width":50,"height":20},
            "features":[{"kind":"invalid"}]}});
        let req=axum::http::Request::post("/api/cad/preview-step")
            .header("content-type","application/json")
            .body(axum::body::Body::from(body.to_string())).unwrap();
        let response=preview_step.call(req,()).await;
        assert_eq!(response.status().as_u16(),expected);
        if expected==200 { assert!(response.headers().contains_key("x-bounds-mm")); }
    }
    let pair = serde_json::json!([
        {"shape":{"kind":"box","length":10,"width":20,"height":30}},
        {"shape":{"kind":"box","length":10,"width":20,"height":30},
        "transform":[20,0,0,0,0,0.7071067811865476,0.7071067811865476]}
    ]);
    for (rotation, status) in [
        (0.7071067811865476, StatusCode::OK),
        (0., StatusCode::BAD_REQUEST),
    ] {
        let mut body = pair.clone();
        body[1]["transform"][6] = serde_json::json!(rotation);
        let request = axum::http::Request::post("/api/cad/overlap")
            .header("content-type", "application/json")
            .body(axum::body::Body::from(body.to_string()))
            .unwrap();
        let response = overlap.call(request, ()).await.into_response();
        assert_eq!(response.status(), status);
        if status == StatusCode::OK {
            let bytes = axum::body::to_bytes(response.into_body(), 256)
                .await
                .unwrap();
            let volume: f64 = serde_json::from_slice(&bytes).unwrap();
            assert!((volume - 3000.).abs() < 1e-6);
        }
    }
    let req = axum::http::Request::post("/api/cad/primitive")
        .header("content-type", "application/json")
        .body(axum::body::Body::from(
            r#"{"shape":{"kind":"box","length":100,"width":50,"height":20}}"#,
        ))
        .unwrap();
    let response = create.call(req, ()).await.into_response();
    assert_eq!(response.status(), StatusCode::OK);
    let bounds: Vec<f64> = response.headers()["x-bounds-mm"].to_str().unwrap()
        .split(',').map(|v| v.parse().unwrap()).collect();
    assert_eq!(bounds.len(), 6);
    let input = serde_json::json!({"parts":[{"id":"box","bounds":bounds}],"expected":[100,50,20]});
    let check = super::dimensions::check(axum::Json(serde_json::from_value(input).unwrap())).await.unwrap();
    assert_eq!(check.0["status"], "built");
    let size: usize = response.headers()["x-step-size"]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    let data = axum::body::to_bytes(response.into_body(), 1024 * 1024)
        .await
        .unwrap();
    assert!(data[..size].starts_with(b"ISO-10303-21;"));
    tests::check_cube_packet(&data[size..]);
}

#[cfg(test)]
mod tests {
    #[cfg(feature = "native-step")]
    #[tokio::test]
    #[ignore = "set MUTIS_BENCH_STEP to a local STEP assembly"]
    async fn benchmark_disk_preview() {
        use axum::{body::to_bytes, extract::Query};
        let path = std::env::var("MUTIS_BENCH_STEP").unwrap();
        let query = serde_json::from_value(serde_json::json!({"path":path,"native":true})).unwrap();
        let start = std::time::Instant::now();
        let response = crate::api::folder::read_model(Query(query)).await.unwrap();
        let n: usize = response.headers()["x-step-source-length"]
            .to_str()
            .unwrap()
            .parse()
            .unwrap();
        let bytes = to_bytes(response.into_body(), 768 * 1024 * 1024)
            .await
            .unwrap();
        eprintln!(
            "Native disk preview {:?}, source {n}, packet {}",
            start.elapsed(),
            bytes.len() - n
        );
        assert!(bytes.len() > n);
        assert_eq!(bytes[..n], std::fs::read(&path).unwrap());
        let query = serde_json::from_value(serde_json::json!({"path":path,"native":true})).unwrap();
        let start = std::time::Instant::now();
        let response = crate::api::folder::read_model(Query(query)).await.unwrap();
        let repeat = to_bytes(response.into_body(), 768 * 1024 * 1024)
            .await
            .unwrap();
        eprintln!("Repeated disk preview {:?}", start.elapsed());
        assert!(bytes == repeat);
        assert!(
            super::disk_packet(axum::body::Bytes::from_static(b"invalid"))
                .await
                .is_empty()
        );
        if let Ok(out) = std::env::var("MUTIS_BENCH_PACKET") {
            use std::io::Write;
            std::fs::File::create_new(out)
                .unwrap()
                .write_all(&bytes[n..])
                .unwrap();
        }
    }

    #[cfg(feature = "native-step")]
    #[tokio::test]
    async fn imports_cube_with_occt() {
        let _permit = super::SLOT.acquire().await.unwrap();
        let source = include_bytes!(
            "../../../web/node_modules/occt-import-js/test/testfiles/cube-fcstd/cube.step"
        );
        let packet = super::decode(source).expect("read native STEP cube");
        assert_eq!(packet[..4], 1u32.to_le_bytes());
        check_cube_packet(&packet);
    }

    #[cfg(feature = "native-step")]
    pub(super) fn check_cube_packet(packet: &[u8]) {
        check_packet(packet, r#"
            assert.equal(meshes.length, 1);
            assert.equal(meshes[0].brep_faces.length, 6);
            assert.equal(meshes[0].index.array.length, 36);
            assert.ok(meshes[0].attributes.position.array.every(Number.isFinite));
        "#);
    }

    #[cfg(feature = "native-step")]
    pub(super) fn check_packet(packet: &[u8], checks: &str) {
        // Exercise the binary contract with the actual Preview decoder.
        use std::io::Write;
        use std::process::{Command, Stdio};
        let mut node = Command::new("node")
            .arg("-e").arg([r#"
                global.self = global;
                require('./web/public/native-step.js');
                const data = require('node:fs').readFileSync(0);
                const { meshes } = decodeNativeStep(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
                const assert = require('node:assert/strict');
            "#, checks].concat())
            .stdin(Stdio::piped())
            .spawn().unwrap();
        node.stdin.take().unwrap().write_all(packet).unwrap();
        assert!(node.wait().unwrap().success());
    }

    #[tokio::test]
    async fn engine_matches_build() {
        assert_eq!(
            super::available().await == "occt-v1",
            cfg!(feature = "native-step")
        );
        assert!(
            super::parse(axum::body::Bytes::from_static(b"bad"))
                .await
                .is_err()
        );
    }
}

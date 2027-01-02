use super::*;

#[cfg(feature="native-step")]
pub(in super::super) async fn bore_center(mut host:Request, step:usize, mut pin:Request, prefix:Option<usize>,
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
pub(in super::super) async fn receiver(mut host:Request,step:usize,insert:Request,depth:f64,gap:f64)->Option<[f64;5]> {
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
pub(in super::super) async fn full_stock(request:Request)->Result<bool,StatusCode>{
    let step=request.features.len();
    let program=request.program()?;
    let ticket=solid_cache::ADMISSION.try_acquire().map_err(|_|StatusCode::SERVICE_UNAVAILABLE)?;
    let permit=SLOT.acquire().await.map_err(|_|StatusCode::SERVICE_UNAVAILABLE)?;
    tokio::task::spawn_blocking(move || {
        let _held=(ticket,permit);
        unsafe extern "C" {
            fn mutis_full_stock(p:*const f64,count:usize,step:usize)->bool;
        }
        // The checked program lives until the synchronous OCCT call returns.
        unsafe {mutis_full_stock(program.as_ptr(),program.len(),step)}
    }).await.map_err(|_|StatusCode::INTERNAL_SERVER_ERROR)
}

#[cfg(feature="native-step")]
pub(in super::super) async fn cut_volume(mut request:Request,step:usize,depth:f64)->Option<f64>{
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
pub(in super::super) async fn panel_planes(request:Request)->Option<Vec<[f64;9]>> {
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
pub(in super::super) struct TravelHit {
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
pub(in super::super) struct FitResult {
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
pub(in super::super) type Contacts = (Vec<[f64;6]>,Vec<u8>,Vec<FitResult>,Vec<f64>);
#[cfg(not(feature="native-step"))]
pub(in super::super) async fn contacts(_:Vec<Request>,_:Vec<[f64;7]>)->Result<Contacts,StatusCode>{
    Err(StatusCode::NOT_IMPLEMENTED)
}
#[cfg(feature="native-step")]
pub(in super::super) async fn contacts(requests:Vec<Request>,pairs:Vec<[f64;7]>)->Result<Contacts,StatusCode>{
    let ticket=solid_cache::ADMISSION.try_acquire().map_err(|_|StatusCode::SERVICE_UNAVAILABLE)?;
    let programs=requests.into_iter().map(Request::program).collect::<Result<Vec<_>,_>>()?;
    let permit=SLOT.acquire().await.map_err(|_|StatusCode::SERVICE_UNAVAILABLE)?;
    tokio::task::spawn_blocking(move||{
        let _held=(ticket,permit);
        unsafe extern "C" {
            fn mutis_contacts(p:*const *const f64,sizes:*const usize,n:usize,b:*mut f64,c:*mut u8,gaps:*mut f64,fits:*const f64,count:usize,results:*mut FitResult,volumes:*mut f64)->bool;
        }
        let n=programs.len();
        let ptrs:Vec<_>=programs.iter().map(|p|p.as_ptr()).collect();
        let sizes:Vec<_>=programs.iter().map(Vec::len).collect();
        let mut bounds=vec![[0.;6];n];
        let mut links=vec![0;n*n];
        let mut gaps=vec![-1.;n*n];
        let mut volumes=vec![0.;n*n];
        let mut results=vec![FitResult::default();pairs.len()];
        for f in &pairs {
            let (i,j)=(f[0] as usize,f[1] as usize);
            if i>=n || j>=n || i==j {return Err(StatusCode::BAD_REQUEST)}
            gaps[i*n+j]=0.;gaps[j*n+i]=0.;
        }
        // All input slices and output buffers remain live for the synchronous call.
        if !unsafe {mutis_contacts(ptrs.as_ptr(),sizes.as_ptr(),n,bounds.as_mut_ptr().cast(),links.as_mut_ptr(),gaps.as_mut_ptr(),pairs.as_ptr().cast(),pairs.len(),results.as_mut_ptr(),volumes.as_mut_ptr())}{
            return Err(StatusCode::UNPROCESSABLE_ENTITY)
        }
        Ok((bounds,links,results,volumes))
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

#[cfg(feature="native-step")]
pub(in super::super) async fn joint(base:Request, limb:Request, host:Request, point:[f64;5])->Option<(i32,[f64;17])>{
    let a=base.program().ok()?;
    let b=limb.program().ok()?;
    let c=host.program().ok()?;
    let ticket=solid_cache::ADMISSION.try_acquire().ok()?;
    let permit=SLOT.acquire().await.ok()?;
    tokio::task::spawn_blocking(move || {
        let _held=(ticket,permit);
        unsafe extern "C" {
            fn mutis_joint(p:*const f64,n:usize,q:*const f64,m:usize,r:*const f64,k:usize,
                point:*const f64,out:*mut f64)->i32;
        }
        let mut out=[0.;17];
        // Programs, pick and seventeen output doubles live through the call.
        let status=unsafe {mutis_joint(a.as_ptr(),a.len(),b.as_ptr(),b.len(),c.as_ptr(),c.len(),point.as_ptr(),out.as_mut_ptr())};
        (status,out)
    }).await.ok()
}

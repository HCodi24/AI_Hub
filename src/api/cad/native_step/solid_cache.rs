use super::Output;
use std::{collections::VecDeque, sync::Mutex};
use tokio::sync::Semaphore;

const CAP: usize = 32 * 1024 * 1024;
const COUNT: usize = 64;
pub(super) static ADMISSION: Semaphore = Semaphore::const_new(16);
static CACHE: Mutex<VecDeque<(Vec<f64>, Output)>> = Mutex::new(VecDeque::new());

fn cost(p: &[f64], out: &Output) -> usize {
    std::mem::size_of_val(p) + out.0.len()
}
// Compare exact validated OCCT programs, including placement and signed zero.
pub(super) fn get(p: &[f64]) -> Option<Output> {
    let mut cache = CACHE.lock().ok()?;
    let i = cache.iter().position(|(k, _)| {
        k.len() == p.len() && k.iter().zip(p).all(|(a, b)| a.to_bits() == b.to_bits())
    })?;
    let entry = cache.remove(i)?;
    cache.push_back(entry);
    Some(cache.back()?.1.clone())
}
pub(super) fn insert(p: Vec<f64>, out: &Output) {
    let bytes = cost(&p, out);
    if bytes > CAP {
        return;
    }
    let Ok(mut cache) = CACHE.lock() else { return };
    let mut used: usize = cache.iter().map(|(k, v)| cost(k, v)).sum();
    while cache.len() >= COUNT || used + bytes > CAP {
        if let Some((k, v)) = cache.pop_front() {
            used -= cost(&k, &v)
        }
    }
    cache.push_back((p.into_boxed_slice().into_vec(), out.clone()));
}

// Run in isolation: the overload probe deliberately reserves every native ticket.
#[tokio::test]
#[ignore = "exclusive OCCT load test"]
async fn load_and_eviction() {
    use mutis_cad::{Placement, Primitive};
    use std::time::Instant;
    let program = |length| {
        Primitive::Box {
            length,
            width: 20.,
            height: 30.,
        }
        .parameters(Placement::default())
        .unwrap()
        .to_vec()
    };
    let p = program(11.);
    let start = Instant::now();
    let cold = super::run(p.clone()).await.unwrap();
    let first = start.elapsed();
    let mut times = Vec::new();
    for _ in 0..100 {
        let now = Instant::now();
        let hit = super::run(p.clone()).await.unwrap();
        times.push(now.elapsed());
        assert_eq!(hit, cold);
    }
    times.sort();
    eprintln!(
        "OCCT cold={first:?} warm n=100 p50={:?} p95={:?}",
        times[49], times[94]
    );
    let lock = super::SLOT.acquire().await.unwrap();
    let mut jobs = tokio::task::JoinSet::new();
    for i in 0..24 {
        let q = program(100. + i as f64);
        jobs.spawn(async move { super::run(q).await.map(|_| ()).map_err(|e| e.0) });
    }
    for _ in 0..8 {
        assert_eq!(
            jobs.join_next().await.unwrap().unwrap(),
            Err(super::StatusCode::SERVICE_UNAVAILABLE)
        );
    }
    assert_eq!(ADMISSION.available_permits(), 0);
    drop(lock);
    while let Some(result) = jobs.join_next().await {
        result.unwrap().unwrap();
    }
    assert_eq!(ADMISSION.available_permits(), 16);
    for i in 0..COUNT {
        insert(program(500. + i as f64), &cold);
    }
    assert_eq!(CACHE.lock().unwrap().len(), COUNT);
    assert!(get(&p).is_none());
    let large = (vec![0; CAP / 2], 0, [0.; 7]);
    insert(program(800.), &large);
    insert(program(801.), &large);
    assert!(get(&program(800.)).is_none());
    assert!(get(&program(801.)).is_some());
}

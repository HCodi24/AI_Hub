use super::*;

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
pub(super) fn decode(input: &[u8]) -> Option<Vec<u8>> {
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

use axum::{body::Bytes, http::StatusCode};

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
    static SLOT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);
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
        let n: usize = response.headers()["x-step-source-length"].to_str().unwrap().parse().unwrap();
        let bytes = to_bytes(response.into_body(), 768 * 1024 * 1024).await.unwrap();
        eprintln!("Native disk preview {:?}, source {n}, packet {}", start.elapsed(), bytes.len()-n);
        assert!(bytes.len() > n);
        assert_eq!(bytes[..n], std::fs::read(path).unwrap());
        if let Ok(out) = std::env::var("MUTIS_BENCH_PACKET") {
            use std::io::Write;
            std::fs::File::create_new(out).unwrap().write_all(&bytes[n..]).unwrap();
        }
    }

    #[cfg(feature = "native-step")]
    #[test]
    fn imports_cube_with_occt() {
        let source = include_bytes!(
            "../../../web/node_modules/occt-import-js/test/testfiles/cube-fcstd/cube.step"
        );
        let packet = super::decode(source).expect("read native STEP cube");
        assert_eq!(packet[..4], 1u32.to_le_bytes());
        // Exercise the binary contract with the actual Preview decoder.
        use std::io::Write;
        use std::process::{Command, Stdio};
        let mut node = Command::new("node")
            .args(["-e", r#"
                global.self = global;
                require('./web/public/native-step.js');
                const data = require('node:fs').readFileSync(0);
                const { meshes } = decodeNativeStep(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength));
                const assert = require('node:assert/strict');
                assert.equal(meshes.length, 1);
                assert.equal(meshes[0].brep_faces.length, 6);
                assert.equal(meshes[0].index.array.length, 36);
                assert.ok(meshes[0].attributes.position.array.every(Number.isFinite));
            "#])
            .stdin(Stdio::piped())
            .spawn().unwrap();
        node.stdin.take().unwrap().write_all(&packet).unwrap();
        assert!(node.wait().unwrap().success());
    }

    #[tokio::test]
    async fn engine_matches_build() {
        assert_eq!(
            super::available().await == "occt-v1",
            cfg!(feature = "native-step")
        );
        assert!(super::parse(axum::body::Bytes::from_static(b"bad"))
            .await
            .is_err());
    }
}

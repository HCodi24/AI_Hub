use super::*;
#[cfg(feature = "native-step")]
use super::import::decode;
mod diagnostics;
#[cfg(feature = "native-step")]
mod geometry;
mod primitives;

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
        "../../../../../web/node_modules/occt-import-js/test/testfiles/cube-fcstd/cube.step"
    );
    let packet = decode(source).expect("read native STEP cube");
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

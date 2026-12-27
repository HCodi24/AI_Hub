//! MSCAD v1. Only the manifest is authoritative. Never extract archive paths to disk.
use crate::history::ids;
use anyhow::{ensure, Result};
use std::io::{Cursor, Read, Write};
use zip::{write::SimpleFileOptions, CompressionMethod, ZipArchive, ZipWriter};

const MIB: usize = 1024 * 1024;
const LIMIT: usize = 64 * MIB;
pub fn read(data: &[u8]) -> Result<Vec<u8>> {
    ensure!(data.len() <= LIMIT);
    let mut zip = ZipArchive::new(Cursor::new(data))?;
    ensure!(zip.len() <= 202);
    let mut file = zip.by_name("manifest.json")?;
    ensure!(
        file.compression() == CompressionMethod::Stored
            && file.size() <= 4 * MIB as u64
            && file.compressed_size() == file.size()
    );
    let mut manifest = Vec::new();
    file.read_to_end(&mut manifest)?;
    ids(&manifest)?;
    Ok(manifest)
}

// Request: manifest, optional PNG (empty frame if absent), STEP and mesh per part.
// Each frame starts with its byte length as u32 little-endian.
fn frame<'a>(data: &mut &'a [u8]) -> Result<&'a [u8]> {
    let mut len = [0; 4];
    data.read_exact(&mut len)?;
    let (payload, rest) = data
        .split_at_checked(u32::from_le_bytes(len) as usize)
        .ok_or_else(|| anyhow::anyhow!("truncated"))?;
    *data = rest;
    Ok(payload)
}

pub fn write(mut data: &[u8]) -> Result<Vec<u8>> {
    let manifest = frame(&mut data)?;
    let parts = ids(manifest)?;
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let compressed = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .compression_level(Some(1));
    zip.start_file("manifest.json", stored)?;
    zip.write_all(manifest)?;
    let png = frame(&mut data)?;
    if !png.is_empty() {
        ensure!(png.starts_with(b"\x89PNG\r\n\x1a\n") && png.len() <= 4 * MIB);
        zip.start_file("preview.png", stored)?;
        zip.write_all(png)?;
    }
    for id in parts {
        let step = frame(&mut data)?;
        let mesh = frame(&mut data)?;
        ensure!(step.starts_with(b"ISO-10303-21;") && mesh.starts_with(&1u32.to_le_bytes()));
        zip.start_file(format!("geometry/{id}.step"), compressed)?;
        zip.write_all(step)?;
        zip.start_file(format!("cache/{id}.bin"), compressed)?;
        zip.write_all(mesh)?;
    }
    ensure!(data.is_empty());
    let out = zip.finish()?.into_inner();
    ensure!(out.len() <= LIMIT);
    Ok(out)
}

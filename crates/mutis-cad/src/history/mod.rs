//! Validate revisions and return current IDs in archive order.
use anyhow::{ensure, Result};
pub(crate) fn ids(data: &[u8]) -> Result<Vec<uuid::Uuid>> {
    ensure!(data.len() <= 4 * 1024 * 1024);
    let doc: serde_json::Value = serde_json::from_slice(data)?;
    ensure!(doc["format"] == "mscad" && doc["version"] == 1 && doc["unit"] == "mm");
    let history = &doc["history"];
    for revision in std::iter::once(&history["current"])
        .chain(history["past"].as_array().into_iter().flatten())
        .chain(history["future"].as_array().into_iter().flatten())
    {
        if let Some(items) = revision.get("sketches") {
            let drawings: Vec<crate::sketch::Sketch> = serde::Deserialize::deserialize(items)?;
            ensure!(drawings.len() <= 100 && drawings.iter().all(|s| s.valid()));
        }
    }
    let parts = doc["history"]["current"]["parts"]
        .as_array()
        .ok_or_else(|| anyhow::anyhow!("parts"))?;
    ensure!(parts.len() <= 100);
    let mut result = Vec::new();
    for part in parts {
        let id = uuid::Uuid::parse_str(part["id"].as_str().unwrap_or(""))?;
        ensure!(!result.contains(&id));
        result.push(id);
    }
    Ok(result)
}

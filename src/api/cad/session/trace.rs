//! One bounded, replayable run per drawing in each chat. Never merge it into undo history.
use super::{json, validate, Result, StatusCode, Uuid, Value, BAD, IO, STALE};
use std::{fs, path::Path, time::Duration};

const MAX_BYTES: usize = 8 * 1024 * 1024;
const TTL: Duration = Duration::from_secs(7 * 86400);

// Also collect abandoned traces, without scanning every directory on each build.
pub(super) fn sweep(sessions: &Path) {
    use std::time::Instant;
    static LAST: std::sync::Mutex<Option<Instant>> = std::sync::Mutex::new(None);
    let Ok(mut last) = LAST.lock() else { return };
    if last.is_some_and(|t| t.elapsed() < Duration::from_secs(3600)) {
        return;
    }
    *last = Some(Instant::now());
    let _ = super::storage::visit_sessions(sessions, |dir| {
        if let Ok(entries) = fs::read_dir(dir) {
            for entry in entries.flatten() {
                let name = entry.file_name();
                if name
                    .to_str()
                    .and_then(|s| s.strip_suffix(".trace.json"))
                    .is_some_and(|id| Uuid::parse_str(id).is_ok())
                {
                    expire(&entry.path());
                }
            }
        }
        Ok(())
    });
}

pub(super) fn expire(path: &Path) {
    if fs::symlink_metadata(path).is_ok_and(|m| {
        m.is_file()
            && m.modified()
                .ok()
                .and_then(|t| t.elapsed().ok())
                .is_some_and(|age| age >= TTL)
    }) {
        let _ = fs::remove_file(path);
    }
}

// No free text, original names, prompts, expressions, attachments or credentials.
fn safe(value: &Value, key: &str) -> bool {
    const KEYS: &str = "geometry parts sketches id name folder color shape kind length width height radius xyz yaw mount parent offset rotation fixed value features axis count sketch second support grow vertical optional suppressed edgeBase edges points plane label origin normal strokes a b controls construction sides sweep grid constraints i j end other y result issues partId status code step sketchId stroke instance contours errorMm solids size expected changes auto";
    const KINDS: &str = "box cylinder cone sphere free concentric plane distance angle extrude cut fuse common revolve revolvecut loft sweep curvedrod curvedcut fillet chamfer shell pattern mirror ring symmetry bezier line rect circle arc polygon slot horizontal vertical parallel perpendicular coincident tangent equal length radius diameter fix width height contact opening latch through clearance hinge embed";
    const MECHANICAL: &str = "assemblyChecked fits host feature depth clearance angle ventCuts slideAxis travel
        fitErrors index reason gapMm coverage volumeMm3 pointMm travelMm hingeIndices movingFace obstacleFace
        reverseMovingFace reverseObstacleFace axialShift reverseShift reverseClear reverseObstacle reverseAngle
        reverseVolumeMm3 reversePointMm pinDiameterMm boreDiameterMm offsetMm delta clearanceMm engagementMm
        requiredClearanceMm requiredDepthMm obstacle missingRegions missingRegionCount missingAreaMm2 missingCenterMm edge corners";
    match value {
        Value::Object(map) => map
            .iter()
            .all(|(k, v)| (k == "expectedPart" || KEYS.split_ascii_whitespace()
                .chain(MECHANICAL.split_ascii_whitespace()).any(|allowed| allowed == k)) && safe(v, k)),
        Value::Array(items) => items.iter().all(|v| safe(v, key)),
        Value::String(s) => match key {
            "id" | "parent" | "sketch" | "second" | "partId" | "expectedPart" | "sketchId" | "changes" | "auto"
            | "host" | "obstacle" | "reverseObstacle" => {
                Uuid::parse_str(s).is_ok()
            }
            "kind" => KINDS.split_ascii_whitespace().any(|v| v == s),
            "name" => matches!(s.as_str(), "CAD" | "CAD vent" | "CAD strainer" | "CAD drain"),
            "label" => s == "CAD",
            "slideAxis" => matches!(s.as_str(), "X" | "Y" | "Z"),
            "reason" => matches!(s.as_str(), "REFERENCE" | "GEOMETRY" | "PIN" | "TRAVEL" | "SLIDE"
                | "HINGE_AXIS" | "DEPTH" | "CONTACT" | "COVERAGE" | "BLOCKED" | "NO_ENTRY" | "CLEARANCE" | "UNMEASURED"),
            "color" => s == "#888888",
            "folder" => s.is_empty(),
            "edges" => s.len()<=179 && s.split('|').all(|group|group.split('+').all(|plane|
                matches!(plane,"xmin"|"ymin"|"zmin"|"xmax"|"ymax"|"zmax"|"joint"))),
            "support" => matches!(s.as_str(), "fixed" | "through" | "end"),
            "status" => matches!(s.as_str(), "waiting" | "failed" | "built" | "mismatch"),
            "code" => {
                !s.is_empty()
                    && s.len() <= 48
                    && s.bytes().all(|b| b.is_ascii_uppercase() || b == b'_')
            }
            _ => false,
        },
        _ => true,
    }
}

pub(super) fn save(
    path: &Path,
    chat: Option<Uuid>,
    project: Uuid,
    revision: Uuid,
    token: Uuid,
    attempt: u8,
    frame: Value,
) -> Result<Value> {
    validate(&frame["geometry"])?;
    if !safe(&frame, "")
        || !frame["result"]["issues"].is_array()
        || !frame["result"]["solids"].is_u64()
        || !frame["changes"].is_array()
    {
        return Err(BAD);
    }
    let mut run = if attempt == 0 {
        json!({"format":1,"chat":chat,"project":project,"revision":revision,"token":token,
            "engine":option_env!("MUTIS_OCCT_VERSION").unwrap_or("no-native"),
            "app":env!("CARGO_PKG_VERSION"),"toleranceMm":1e-6,"frames":[]})
    } else {
        let meta = fs::symlink_metadata(path).map_err(|_| STALE)?;
        if !meta.is_file() || meta.len() > MAX_BYTES as u64 {
            return Err(BAD);
        }
        let old: Value =
            serde_json::from_slice(&fs::read(path).map_err(|_| IO)?).map_err(|_| BAD)?;
        if old["token"] != json!(token)
            || old["revision"] != json!(revision)
            || old["project"] != json!(project)
            || old["chat"] != json!(chat)
        {
            return Err(STALE);
        }
        old
    };
    let frames = run["frames"].as_array_mut().ok_or(BAD)?;
    if frames.len() != usize::from(attempt) {
        return Err(STALE);
    }
    frames.push(json!({"attempt":attempt,"frame":frame}));
    let bytes = serde_json::to_vec(&run).map_err(|_| IO)?;
    if bytes.len() > MAX_BYTES {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    crate::core::fs::write_atomic(path, &bytes, true).map_err(|_| IO)?;
    Ok(json!({"recorded":attempt}))
}

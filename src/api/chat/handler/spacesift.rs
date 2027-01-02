use crate::providers::mcp::McpClient;
use crate::{
    chat::{ChatAttachment, ChatMessage, ChatRequest},
    config::{McpServerConfig, SPACE_SERVER},
};
use serde_json::{json, Value};
use std::path::Path;
use std::{collections::VecDeque, time::Duration};
use tokio::sync::Mutex;
mod depth;

// Only summaries are retained. Every request must first resolve its own grants.
static CACHE: Mutex<VecDeque<([u8; 32], Value)>> = Mutex::const_new(VecDeque::new());

async fn summary(
    server: &McpServerConfig,
    chat: &str,
    folder: &str,
    id: &str,
    path: &str,
) -> Option<Value> {
    use ring::digest::{Context, SHA256};
    let mut hash = Context::new(&SHA256);
    let mut args = server.args.clone();
    let first = args.iter().position(|s| s == "--image")?;
    let review = args
        .iter()
        .position(|s| s == "--review")
        .map(|i| args[i + 1].clone());
    args.truncate(first);
    hash.update(&serde_json::to_vec(&(chat, &server.command, &args)).ok()?);
    hash.update(&tokio::fs::read(path).await.ok()?);
    let key = hash.finish().as_ref().try_into().ok()?;
    let cached = CACHE
        .lock()
        .await
        .iter()
        .find(|(k, _)| *k == key)
        .map(|(_, v)| v.clone());
    if review.is_none() && cached.is_some() {
        return cached;
    }
    // On review, recompute only the 2D projection gaps, without loading ONNX again.
    if cached.is_some() {
        args.truncate(1);
    }
    args.extend(["--image".into(), id.into(), path.into()]);
    if let Some(sheet) = review {
        args.extend(["--review".into(), sheet]);
    }
    let mut config = server.clone();
    config.args = args;
    let mut client = McpClient::start(&config, folder).await.ok()?;
    let raw = client
        .call("analyze_image", json!({"image_id":id,"preview":cached.is_none()}))
        .await
        .ok()?;
    // McpClient appends a marker for the preview after the JSON text.
    let data: Value = serde_json::from_str(raw.strip_suffix("\n[image]").unwrap_or(&raw)).ok()?;
    if data["image_id"] != id {
        return None;
    }
    let mut value = json!({"edges":data["edges_2d"],"near":data["near_pct_grid"],"detail":data["evidence_2d"],"tilt":data["camera_tilt"]["deg"]});
    if let Some(mut old) = cached {
        old["edges"] = value["edges"].take();
        return Some(old);
    } else if data["depth_status"] == "ready" {
        if let Some(map) = client.take_last_image()
            .filter(|image| image.mime == "image/png")
            .and_then(|image| depth::describe(&image.data, data["width"].as_u64()?, data["height"].as_u64()?))
        {
            for field in ["near", "regions16", "known16"] {
                value[field] = map[field].clone();
            }
        }
        let mut base = value.clone();
        if let Some(edges) = base["edges"].as_object_mut() {
            edges.remove("review_2d");
        }
        let mut cache = CACHE.lock().await;
        cache.push_front((key, base));
        cache.truncate(32);
    }
    Some(value)
}

async fn spatial(server: &McpServerConfig, folder: &str) -> Option<String> {
    let ids: Vec<_> = server.args.windows(3).filter(|a| a[0]=="--image").map(|a| &a[1]).collect();
    if ids.len()<3 { return None; }
    let mut client = McpClient::start(server, folder).await.ok()?;
    let raw = client.call("reconstruct_views", json!({"image_ids":ids})).await.ok()?;
    let data: Value = serde_json::from_str(&raw).ok()?;
    if data["image_ids"] != json!(ids) || raw.len()>32768 { return None; }
    let occlusions: Vec<_> = (0..ids.len()).map(|i|
        &data["foreground"][i.to_string()]["occlusion"]).collect();
    let occlusion_hint = if occlusions.iter().any(|v| !v.is_null()) {
        format!(" Ruler occlusions by input photo, normalized strip_xy corners, zero-based source views. These gaps are not physical cuts. Check original photos for aligned rib and wall edges. estimated_px is interpolation only, other_view_px is registered 2D evidence only, unknown_px is unresolved. Never use estimates as measured geometry. {}", json!(occlusions))
    } else { String::new() };
    match data["status"].as_str()? {
        "sparse" if data["units"]=="relative" => Some(format!("\nSpaceSift sparse 3D evidence only. Each sample is [x,y,z,zero-based supporting view indices]. Arbitrary frame and scale, approximate cameras, possible background. Verify against photos. Never infer mm, missing surfaces or assembly contact from points alone. Ruler occlusions are not openings. Interpolated pixels are estimates only. {data}")),
        "insufficient" => {
            let mut hint = "\nSpaceSift could not register reliable views. Use individual photos only.".to_owned();
            if let Some(pairs) = data["pair_checks"].as_array() {
                let flat: Vec<_> = pairs.iter().filter(|p| p["reason"]=="dominant_homography")
                    .take(10).map(|p| &p["views"]).collect();
                if !flat.is_empty() {
                    hint.push_str(&format!(" These zero-based view pairs mostly align in 2D and cannot establish depth alone: {}. Request overlapping oblique views if depth is needed.",json!(flat)));
                }
            }
            if let Some(views) = data["foreground"].as_object() {
                let boxes: Vec<_> = (0..ids.len()).map(|i|
                    views.get(&i.to_string()).and_then(|v| v["detail_boxes"].as_array())
                        .map(|v| v.iter().take(4).collect::<Vec<_>>())
                ).collect();
                hint.push_str(&format!(" Candidate detail boxes by input photo [left,top,right,bottom] normalized to 0..1. Check RGB for holes, grilles and hardware. Boxes are not labels or matches across photos. {}",json!(boxes)));
                let marks: Vec<_> = (0..ids.len()).map(|i|
                    views.get(&i.to_string()).and_then(|v| v.get("candidate_xy"))
                ).collect();
                if marks.iter().any(Option::is_some) {
                    hint.push_str(&format!(" Candidate circle centers and concave edges by photo, normalized [x,y] from top left. Check original pixels before labeling. Multiple detections may belong to one feature. Do not infer counts or depth from them. {}",json!(marks)));
                }
            }
            hint.push_str(&occlusion_hint);
            Some(hint)
        },
        _=>None,
    }
}

pub(super) async fn preflight(server: &McpServerConfig, chat: &str, folder: &str) -> String {
    bounded_hints(individual(server,chat,folder),spatial(server,folder),Duration::from_secs(27)).await
}

async fn bounded_hints(
    photos: impl std::future::Future<Output=String>,
    views: impl std::future::Future<Output=Option<String>>,
    limit: Duration,
) -> String {
    let (photos, spatial) = tokio::join!(tokio::time::timeout(limit.min(Duration::from_secs(25)),photos),
        tokio::time::timeout(limit,views));
    let mut hints = photos.unwrap_or_else(|_| "\nSpaceSift unavailable. Use the original images only.".into());
    if let Ok(Some(extra)) = spatial { hints.push_str(&extra); }
    hints
}

// One photo can be fooled by an ornament, so the angle counts only when photos agree.
// The per-photo numbers are removed: a lone wrong one would mislead the model.
fn camera_hint(photos: &mut [Option<Value>]) -> String {
    let found: Vec<f64> = photos.iter_mut().flatten()
        .filter_map(|p| p.as_object_mut()?.remove("tilt")?.as_f64()).collect();
    let near = |a: f64| found.iter().copied().filter(move |b| (a - b).abs() <= 5.);
    let Some(group) = found.iter().map(|&a| near(a).collect::<Vec<_>>()).max_by_key(Vec::len) else {
        return String::new();
    };
    if group.len() < 2 || group.len() * 2 <= found.len() {
        return String::new();
    }
    let tilt = (group.iter().sum::<f64>() / group.len() as f64).round();
    format!("\nThe camera looks down about {tilt} degrees (level circular rims in {} photos). Heights read straight off these photos are too large: a round object also shows its depth. Real height = (picture height - (r_top + r_foot) * sin {tilt}) / cos {tilt}, where picture height is scaled by a known width, r_top is the radius of the highest circular part and r_foot of the base. Apply this before choosing any vertical size.", group.len())
}

async fn individual(server: &McpServerConfig, chat: &str, folder: &str) -> String {
    let mut result = Vec::new();
    for args in server.args.windows(3).filter(|a| a[0] == "--image") {
        result.push(summary(server, chat, folder, &args[1], &args[2]).await);
    }
    if result.iter().all(Option::is_none) {
        return "\nSpaceSift unavailable. Use the original images only.".into();
    }
    let camera = camera_hint(&mut result);
    format!("\nSpaceSift 2D hints in reference order. near is an 8x8 grid (fallback 4x4), rows from top left. regions16 contains selected 4x4 tiles at zero-based xy on a 16x16 grid. known16 counts reliable cells out of 256. Higher is closer within that photo only, never mm. Null means unknown. No tool calls. {DETAIL} {}",json!(result)) + &camera
}

const DETAIL: &str = "detail/evidence_2d has aligned 10x10 rows top-left first: rgb is 3 hex digits per cell, edges 0-9 indicates color edge density, near 0-9 relative closeness, '-' unknown. Check the original RGB for openings, separate panels, ribs and fine grilles even where depth is smooth. Exclude rulers, hands, reflections and background. Color transitions are not proof of a joint or cut.";

#[cfg(test)]
mod tests;

const REVIEW: &str = "\nReview the built drawing: the last attached picture";
const MAX_REFERENCES: usize = 5;

fn drawing_token(m: &ChatMessage) -> Option<&str> {
    if m.role != "assistant" { return None; }
    m.content.lines().find_map(|line| {
        let token = line.trim().strip_prefix("CAD_")?;
        uuid::Uuid::parse_str(token).ok().map(|_| token)
    })
}

// Only work on chat-scoped files already resolved by the attachment service.
// The UI identifies the active tab's turns, never a filesystem location.
pub(super) fn prepare_cad_images(request: &mut ChatRequest) {
    let Some((latest, history)) = request.messages.split_last_mut() else { return };
    if !crate::features::addons::cad::internal(&latest.content) || latest.role != "user"
        || latest.plan_id.is_some() || latest.debate_id.is_some() { return; }
    let review = latest.content.contains(REVIEW);
    let direct = references(latest).iter().any(ChatAttachment::is_image);
    let new_drawing = latest.content.contains("\nDrawing brief: ");
    if !direct && (latest.attachments.is_empty() || (review && latest.attachments.len()==1)) {
        let mut originals = Vec::new();
        // A tool choice can separate the original photo and the first CAD request.
        if new_drawing && !review {
            if let Some(m) = history.iter().rev().take_while(|m| drawing_token(m).is_none())
                .find(|m| m.role=="user") {
                originals.extend(references(m).iter().filter(|f| f.is_image()).cloned());
            }
        }
        if originals.is_empty() {
            let turns: std::collections::HashSet<_> = request.cad_turns.iter().map(String::as_str).collect();
            for (index,reply) in history.iter().enumerate().rev() {
                if !drawing_token(reply).is_some_and(|token| turns.contains(token)) { continue; }
                let mut users = history[..index].iter().rev().take_while(|m| drawing_token(m).is_none())
                    .filter(|m| m.role=="user");
                let Some(m) = users.next() else { continue };
                if m.content.contains(REVIEW) || m.content.contains("\nRequest: Repair CAD step ") { continue; }
                originals.extend(references(m).iter().filter(|f| f.is_image()).cloned());
                if originals.is_empty() && m.content.contains("\nDrawing brief: ") {
                    if let Some(previous) = users.next() {
                        originals.extend(references(previous).iter().filter(|f| f.is_image()).cloned());
                    }
                }
                if !originals.is_empty() { break; }
            }
        }
        if !originals.is_empty() {
            originals.append(&mut latest.attachments);
            latest.attachments = originals;
        }
    }
    if let Some(mode) = request.cad_mode.as_deref() {
        let text = latest.content.rsplit_once("\nRequest: ").map_or("",|(_,s)| s)
            .split("\nDrawing brief: ").next().unwrap_or_default().to_lowercase();
        let off = ["không dùng","không sử dụng","không bật","tắt","bỏ qua","without"];
        let on = ["sử dụng","dùng","bật","với","use","using","with"];
        let mentions = |words: &[&str]| words.iter().any(|w| text.contains(&format!("{w} spacesift")));
        request.cad_space = if mode=="off" || mentions(&off) || !references(latest).iter().any(ChatAttachment::is_image) {
            None
        } else if mentions(&on) {
            Some("manual".into())
        } else if mode=="auto" && (direct || review || new_drawing ||
            ["ảnh","hình","reference photo","reference image"].iter().any(|w| text.contains(w))) {
            Some("auto".into())
        } else { None };
    }
}

const PHOTO_CONSTRUCTION: &str = r#"
Before modeling, compare the original views for each component, joint, opening and occlusion. Distinguish molded regions from removable components. A reflection or ruler edge is insufficient evidence for a cut. Mention consequential unknowns in the short user summary. Never add colored placeholder solids for missing evidence.
For a new multi-feature product from photos use op program. Put a construction object before parts: {"body":"Housing","integral":["Ribs"],"separate":["Cover"],"fits":[{"part":"Cover","host":"Housing","kind":"opening","feature":3,"depth":2}],"uncertain":["Rear pitch"],"sequence":["Hollow body","Fuse ribs","Cut holes","Fit cover"]}. Use actual part names before repeat. List every separate part, including removable inserts, and use [] for empty lists. Integral features belong to the body. For each separate part declare construction.fits before modeling: host and part names, kind contact only for plain contact, otherwise opening, slot, latch, through, clearance or hinge with a one-based final receiving cut feature and minimum depth in mm. Add clearance in mm for slot or round insert, and signed angle in degrees for hinge. Model receiving holes and access openings first. Use latch for a locking tab engaging a slot. Use one shared axis and consistent signed travel for all hinges on a moving part. Do not fake a hole with a contact. Preserve existing IDs on edits and omit construction on partial edits.
Use name on parts and sketches. Use outline for the view description. Omit name inside construction, views, edges, expect and rod. For new photo programs include construction.views, one record per original in attachment order: [{"outline":"side: inclined leading edge, stepped base","hidden":["joint"],"edges":[{"plane":"YZ","feature":1,"stroke":1,"kind":"inclined"}]}]. Describe each actual silhouette independently relative to the base and ribs, accounting for camera roll and perspective. Cross-check other views for taper, bevels, steps, curved reliefs and unequal notch depths. Put ambiguous slopes in uncertain, never measure angles from foreshortening. Use [] for hidden or edges when none. For confirmed straight outline segments bind each to the main body's actual profile (one-based final feature and stroke, plane XY/XZ/YZ with positive axis normal, kind inclined/vertical/horizontal in sketch coordinates). Preserve sloped transitions with a side profile or wedge cut instead of a plain vertical extrusion. Do not invent slopes or use a rectangular shortcut for a nonrectangular outline.
Use one local coordinate system per solid. Fuse molded ribs with the body, cut real openings, then finish edges. Share named parameters for hole centers and insert placement, e.g. a circle a=["=X","=Y"], b=["=X+R","=Y"] and an insert xyz=["=X","=Y","=B"] with its local profile centered at zero. Apply placement once. For a new rectangular open-top body only, a part with "openTray":true and no shape uses numeric program parameters W,D,H,T,B (outer X,Y,Z, wall, floor). Backend adds the hollow base first, then applies that part's features in order. For other silhouettes use appropriate profiles."#;

pub(super) fn photo_turn(message: &ChatMessage) -> Option<(uuid::Uuid, usize, bool)> {
    if !crate::features::addons::cad::internal(&message.content)
        || message.content.contains("\nRequest: Repair CAD step ") {
        return None;
    }
    let count = references(message).iter().filter(|f| f.is_image()).count();
    let token = message.content.lines().next()?.split_once("CAD_")?.1.split_whitespace().next()?;
    (count > 0).then_some((uuid::Uuid::parse_str(token).ok()?, count, message.content.contains(REVIEW)))
}

pub(super) fn guide_photos(message: &mut ChatMessage) {
    if !crate::features::addons::cad::internal(&message.content) { return; }
    if message.content.contains("\nRequest: Repair CAD step ") && message.content.contains("(CUT_NO_EFFECT)") {
        let end = message.content.find('\n').unwrap_or(message.content.len());
        message.content.insert_str(end, "\nCUT_NO_EFFECT: inspect the indicated one-based stroke and grid instance. errorMm is clearance to material, not a cut depth. Compare that profile with prior cuts and rims. If the signed sweep already spans the wall, adjust the offending in-plane location onto solid material instead of extending or reversing the cut. Preserve the other regions, hole count and symmetry. Do not delete a failed region.");
    }
    let n = references(message).iter().filter(|f| f.is_image()).count();
    let review = message.content.contains(REVIEW);
    if n==0 && !review { return; }
    let mut rule = format!("\nOriginal photos are primary visual evidence ({n} attached). Inspect every original directly. Ignore conflicting optional hints. Continue from photos if analysis fails. Never use inferred pixels as measured geometry. Explicit dimensions take precedence.");
    if n>0 {
        rule.push_str(r#" Establish front (-Y) and rear (+Y) from explicit instructions first. Track the front door, opening, hinge and latch across rotated photos by matching ribs and notch order. When the front slopes, build that slope at the door end, keeping the opposite end independent. Sample Y at increasing Z. The sign of the slope does not identify the end. Check the same landmarks during review."#);
    }
    if review && n > 0 {
        rule.push_str(" Keep all original profileLocks, signed transitions and body IDs. Correct the generating geometry before dependent parts. Never flatten or reverse a confirmed contour to pass a repair.");
        rule.push_str(r#" Compare the original silhouette against the matching orthographic projection first. Align the base and ribs, compensate for camera roll and perspective. Inspect leading/trailing slopes, tapered walls, feet, stepped edges and curved cutouts. For a clear mismatch, correct the local profile now using existing IDs and preserve unrelated geometry. Include a top-level photoReview in the correction command. For an outline correction use {"photoReview":{"photo":1,"part":"existing part UUID","plane":"YZ","side":"min","samples":[[0.1,0.02],[0.5,0.10],[0.9,0.18]]}}. Replace example values with 3–16 visible samples from ONE original photo (1-based, never the render), ordered by increasing second axis, spaced at least 0.01. Each pair is [second-axis fraction, first-axis boundary fraction] in that part's full projected bounding box, 0 at world minimum and 1 at maximum. XY, XZ or YZ; min/max selects the first-axis edge. Include unchanged anchors. Do not sample occlusions, ruler, reflections or uncertain perspective. If no reliable samples exist, do not change the silhouette. Only for non-outline corrections such as internal holes use "photoReview":"detail". Never output a correction just to match the example."#);
    }
    if review && message.content.contains("MSCAD silhouette overlay.") {
        rule.push_str(" The last attachment is a registered CAD comparison in original photo order, not a source photo. Orange marks missing area, blue excess and dark shared area. Treat camera poses as estimates. Preserve verified dimensions and joints. If no reliable correction exists, answer briefly without CAD commands.");
    } else if review {
        rule.push_str(" Last attachment is a CAD render for comparison only, never an original. Four views, Z up, front at -Y: top left front above, top right front, bottom left right side, bottom right rear oblique. Compare each original with the closest view. Check silhouette, openings, gaps, detached ribs, alignment, proportions and missing details. Never infer a gap from occlusion alone. Preserve verified dimensions and joints. Only correct clear discrepancies using existing IDs in the current project. Otherwise answer in one short sentence in the user's language without CAD commands. Do not claim the drawing is saved.");
    }
    if n>0 && !review && !message.content.contains("\nRequest: Repair CAD step ") {
        rule.push_str(PHOTO_CONSTRUCTION);
        rule.push_str(r#" Put end ONLY in construction.views[].profiles[], never in edges[]. For every YZ incline or taper include "end":"front" with "side":"min" or "end":"rear" with "side":"max"."#);
        rule.push_str(r#" Plan fits and motion before parts. Use unique sketches for receiving cuts and vent groups. Share named datums and dimensions across inserts, bores, openings and covers. Use expressions such as "=T" for fit depth and "=Gap" for clearance. A through fit needs support through. For a sliding latch give slideAxis X/Y/Z in assembly coordinates and signed travel in mm from engagement, e.g. "travel":"=-Stroke". Keep original profiles and all fit references during edits."#);
        rule.push_str(r#" Inspect ALL originals before geometry. In construction.sequence plan the main silhouette and transitions before ribs, openings and mating parts. Every construction.views[].profiles[] MUST include shapeStep, the 1-based final main-body feature forming that contour (0 only for a primitive shape). Separate distinct spans. Preserve signed inclines, tapers, steps, curvature and asymmetry even when their dimensions are estimates. A silhouette feature cannot be optional."#);
        rule.push_str(r#" Use "optional":true only for invented cosmetic fillets or chamfers. Requested, visible silhouette and functional finishes are mandatory. Never emit suppressed or edgeBase."#);
        rule.push_str(" Build and anchor the main body before details and assembly. For expect.size specify expect.source as user (explicit), measured (confirmed), photo (estimated from images) or assumed (guess). Keep required dimensions separate from estimates. Use expect.part for body dimensions. Mention optional cosmetic suggestions separately. Never downgrade confirmed dimensions.");
        rule.push_str(" For a perforated cover, add ventCuts to its opening fit, listing only one-based final cut steps on the COVER for deliberately enclosed functional vents. Keep perimeter notches, hinge bores and accidental gaps out of ventCuts. Never reduce required travel or clearance to hide interference.");
        rule.push_str(r#" Before building, analyze the side silhouette relative to the base, especially BOTH ends. For each original view add profiles to construction.views for confirmed MAIN BODY outlines, or a nonempty perspective reason when no reliable samples exist. Cross-check other views and correct roll and foreshortening; never guess coordinates from a perspective or hidden region. For each confirmed incline include its matching profile. Example format only: "profiles":[{"shapeStep":1,"end":"front","kind":"inclined","plane":"YZ","side":"min","samples":[[0.1,0.02],[0.5,0.10],[0.9,0.18]]}]. Use your own photo measurements, never fit samples to your CAD. kind inclined/curve/taper/step/asymmetric/straight. Plane is any ordered pair of XYZ axes in the assembled frame. Each pair is [second-axis fraction, first-axis outer boundary fraction] in the full body bounding box, min/max selects the boundary. Use 3–16 increasing interior scan positions spaced >=0.01. Capture both ends, slope changes, curve extrema and both sides of steps. Use ZY for top height vs length. At most 10 profiles total. Preserve profileLocks in every revision; never emit them as part fields."#);
        rule.push_str(&format!(" For a new drawing you MUST use op program with exactly {n} construction.views records, including obscured views. This does not apply to edits."));
    }
    let end = message.content.find('\n').unwrap_or(message.content.len());
    message.content.insert_str(end,&rule);
}

/// Adapt only the generated CAD protocol on the provider copy. Never rewrite the
/// user's request, the serialized project or the ordinary MUTIS_DRAW routing rule.
pub(super) fn inject(content: &mut String, prompt: &str, servers: &[McpServerConfig]) {
    if prompt.is_empty() {
        return;
    }
    if !crate::features::addons::cad::internal(content) {
        content.push_str(prompt);
        return;
    }
    let end = content.find('\n').unwrap_or(content.len());
    let mut protocol = content[..end].to_owned();
    let tools = servers.iter().any(|s| s.enabled && s.name == SPACE_SERVER);
    if tools {
        protocol = protocol.replacen(
            "not run tools or edit files.",
            "not edit files. Optional modeling tools are SpaceSift analyze_image, inspect_region, compare_regions and reconstruct_views. Only if helpful for 3-5 views of the same object, use reconstruct_views at most once with image_ids in order. Samples are relative XYZ with zero-based supporting view indices. Check against photos, never treat as mm.",
            1,
        );
    }
    if tools || prompt.starts_with("\nSpaceSift 2D") || prompt.contains("SpaceSift sparse 3D") {
        if tools {
            protocol.push('\n');
            protocol.push_str(DETAIL);
        }
        protocol.push_str("\nStudy the original first. SpaceSift is optional. Discard conflicting hints and continue from the original photos on failure. Preserve silhouette, curves, trim, openings, part counts and proportions. Use depth only for uncertain overlaps. Keep scale assumptions explicit within the CAD format.");
        if content.contains(REVIEW) && !content.contains("MSCAD silhouette overlay.") {
            protocol.push_str("\nCross-check visible openings, repeated slots, mating faces and drain axes against at least two supporting photos when available. The occupancy grids use independent axis ranges, not a scale. Missing points do not prove a hole. Preserve locked dimensions and working joints. Never move a filter to a different drain based only on proximity. Leave ambiguous features unchanged.");
            protocol.push_str("\nThe last image is a four-view render, never a depth reference. review_2d lists projected width/height changes (%) and mean edge gaps (% of span) vs original. Check the top-down bands against the closest camera visually. Perspective, shadows and background can mislead. Fix only confirmed errors in one review, otherwise use the no-change reply.");
        }
    }
    protocol.push_str(prompt);
    content.replace_range(..end, &protocol);
}

// cadReviewFeedback sends the four-view render last. Resolution strips image names,
// so never identify a render by its filename (a user's file may have the same name).
fn references(message: &ChatMessage) -> &[ChatAttachment] {
    if message.role != "user" || message.plan_id.is_some() || message.debate_id.is_some() {
        return &[];
    }
    let files = &message.attachments;
    if message.content.contains(REVIEW) {
        &files[..files.len().saturating_sub(1)]
    } else {
        files
    }
}

/// Run only after resolve_message_attachments. Never grant a directory or use a client path.
pub(super) fn scope(
    servers: &mut Vec<McpServerConfig>,
    request: &ChatRequest,
    kind: &str,
) -> String {
    let Some(index) = servers.iter().position(|s| s.name == SPACE_SERVER) else {
        return String::new();
    };
    let mut server = servers.remove(index);
    // Even a manually edited, invalid configuration must not forward a second static grant.
    servers.retain(|s| s.name != SPACE_SERVER);
    let Some((latest, history)) = request.messages.split_last() else {
        return String::new();
    };
    if !crate::features::addons::cad::internal(&latest.content)
        || !matches!(request.cad_space.as_deref(), Some("auto" | "manual"))
    {
        return String::new();
    }
    let mut images: Vec<_> = references(latest).iter().filter(|f| f.is_image()).collect();
    // A resumed CLI already has the original picture. The editor identifies the
    // drawing's references, but only images present in this chat can be granted.
    if latest.attachments.is_empty() && latest.role == "user" && kind.ends_with("_cli") {
        for id in request.earlier_image_ids.iter().take(64) {
            if let Some(file) = history
                .iter()
                .rev()
                .flat_map(references)
                .find(|f| f.is_image() && f.id == *id)
            {
                images.push(file);
            }
        }
    }
    if images.is_empty() {
        return String::new();
    }
    // Antigravity writes a shared on-disk MCP configuration across chats.
    // Only pass grants to adapters with per-run configuration.
    let supported = matches!(
        kind,
        "openai_compat" | "mcp_agent" | "deepseek_agent" | "anthropic" | "codex_cli" | "claude_cli"
    );
    let valid_args = matches!(server.args.as_slice(), [serve] if serve == "serve")
        || matches!(server.args.as_slice(), [serve, flag, model]
            if serve == "serve" && flag == "--model" && Path::new(model).is_absolute() && Path::new(model).is_file());
    if !server.enabled
        || !supported
        || !valid_args
        || !Path::new(&server.command).is_absolute()
        || !Path::new(&server.command).is_file()
    {
        return "\n\nSpaceSift unavailable. Use the original images only. Relative depth is unknown.".into();
    }
    let mut ids = Vec::new();
    for image in images {
        if !ids.contains(&image.id.as_str()) && ids.len() < MAX_REFERENCES {
            ids.push(image.id.as_str());
            server
                .args
                .extend(["--image".into(), image.id.clone(), image.path.clone()]);
        }
    }
    if latest.content.contains(REVIEW) && !latest.content.contains("MSCAD silhouette overlay.") {
        if let Some(render) = latest.attachments.last().filter(|f| f.is_image()) {
            server.args.extend(["--review".into(), render.path.clone()]);
        }
    }
    servers.push(server);
    format!("\n\nSpaceSift reference image_id(s) in order: {}. If helpful, use analyze_image at most once per needed reference without preview. At most one follow-up per image using analysis_id: compare_regions (a,b plus optional extra array of [a,b] pairs, 8 total) or inspect_region for one unclear detail. Boxes [left,top,right,bottom] in 0..1. Depth is relative, never mm or hidden geometry. On failure or unknown use original, no retry or external upload.", ids.join(", "))
}

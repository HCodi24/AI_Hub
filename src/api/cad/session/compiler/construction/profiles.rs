use super::*;
use mutis_cad::features::uses_profile;

pub(in super::super) fn attach_profiles(plan:&V, doc:&mut V) -> Result<()> {
    use crate::api::cad::project_build::silhouette::Target;
    let mut locks=vec![];
    for (i,view) in list(&plan["views"])?.iter().enumerate() {
        if let Some(reason)=view.get("perspective") {
            ensure!(reason.as_str().is_some_and(|r| !r.trim().is_empty() && r.len()<=512),
                "Explain uncertain perspective in view {}",i+1);
        }
        for profile in list(&view["profiles"])? {
            fields(profile,"kind plane side samples shapeStep end","construction.views.profiles")?;
            ensure!(locks.len()<10,"Too many photo contours");
            let mut lock=profile.clone();
            // Keep the physical end independent of the sign of the slope.
            // The validated side is persisted by profileLocks across repairs.
            if let Some(end)=lock.as_object_mut().unwrap().remove("end") {
                ensure!(profile["plane"]=="YZ" && matches!((end.as_str(),profile["side"].as_str()),
                    (Some("front"),Some("min")) | (Some("rear"),Some("max"))),
                    "Ảnh {} có end và side không khớp. Trên YZ, phía trước là front/min, phía sau là rear/max. Kiểm tra lại vị trí cửa và biên dạng thân.",i+1);
            }
            if let Some(raw)=lock.get("shapeStep") {
                let step=raw.as_u64().context("Invalid shapeStep")?;
                let body=list(&doc["parts"])?.iter().find(|p|p["name"]==plan["body"])
                    .context("Missing reference body")?;
                let valid=if step==0 {body["shape"].is_object()} else {
                    list(&body["features"])?.get((step-1) as usize).is_some_and(|f|f["optional"]!=true)
                };
                ensure!(valid,"Ảnh {} cần shapeStep trỏ tới bước dựng thân bắt buộc",i+1);
                lock["essential"]=json!(profile["kind"]!="straight");
            }
            lock["photo"]=json!(i+1);
            Target::locked(&lock,Uuid::nil())?;
            locks.push(lock);
        }
    }
    if !locks.is_empty(){
        let body=doc["parts"].as_array_mut().context("Missing parts")?.iter_mut()
            .find(|p|p["name"]==plan["body"]).context("Missing reference body")?;
        ensure!(body.get("profileLocks").is_none(),"Cannot replace photo contours");
        body["profileLocks"]=V::Array(locks);
    }
    Ok(())
}

// Check evaluated coordinates, including parameter expressions, before staging.
pub(in super::super) fn check_views(plan: &V, doc: &V) -> Result<()> {
    let Some(raw) = plan.get("views") else {
        return Ok(());
    };
    let views = raw
        .as_array()
        .context("Expected construction.views array")?;
    ensure!((1..=5).contains(&views.len()), "Expected 1 to 5 views");
    let body = list(&doc["parts"])?
        .iter()
        .find(|p| p["name"] == plan["body"])
        .context("Missing outline body")?;
    for (i, view) in views.iter().enumerate() {
        labeled_fields(
            view,
            "outline hidden edges name profiles perspective",
            &format!("$.construction.views[{i}]"),
        )?;
        ensure!(
            view["outline"]
                .as_str()
                .is_some_and(|s| !s.trim().is_empty() && s.len() <= 2048),
            "Missing outline"
        );
        labels(view, "hidden")?;
        let edges = view["edges"].as_array().context("Expected view edges")?;
        ensure!(edges.len() <= 100, "Too many outline edges");
        for (j, edge) in edges.iter().enumerate() {
            labeled_fields(
                edge,
                "feature stroke plane kind name end",
                &format!("$.construction.views[{i}].edges[{j}]"),
            )?;
            if edge.get("end").is_some() {
                ensure!(end_profile(view,edge).is_some(),
                    "Ảnh {} · cạnh {} · end cần khớp đúng một profiles[] cùng bước dựng YZ. Ghi end trong profiles[], dùng front/min hoặc rear/max.",i+1,j+1);
            }
            if let Err(err) = check_edge(edge, body, doc) {
                let features = list(&body["features"])?;
                let op = edge["feature"]
                    .as_u64()
                    .and_then(|n| n.checked_sub(1))
                    .and_then(|n| features.get(n as usize))
                    .unwrap_or(&V::Null);
                let reference_only = !uses_profile(&op["kind"]);
                // Only a unique consumer of the exact same sketch can prove
                // that a reference is redundant. A similar slope is insufficient.
                if reference_only && op["sketch"].is_string() {
                    let mut owners = features
                        .iter()
                        .enumerate()
                        .filter(|(_, f)| uses_profile(&f["kind"]) && f["sketch"] == op["sketch"]);
                    if let (Some((owner, _)), None) = (owners.next(), owners.next()) {
                        let mut resolved = edge.clone();
                        resolved["feature"] = json!(owner + 1);
                        if check_edge(&resolved, body, doc).is_ok() {
                            continue;
                        }
                    }
                }
                let reason = format!("{err:#}");
                let mut candidates = Vec::new();
                let mut actual = V::Null;
                let mut profile = None;
                for (fi, feature) in list(&body["features"])?.iter().enumerate() {
                    let Some(sketch) = list(&doc["sketches"])?
                        .iter()
                        .find(|s| s["id"] == feature["sketch"])
                    else {
                        continue;
                    };
                    let strokes = list(&sketch["strokes"])?;
                    if edge["feature"] == fi + 1 {
                        let line = edge["stroke"]
                            .as_u64()
                            .and_then(|n| n.checked_sub(1))
                            .and_then(|n| strokes.get(n as usize));
                        actual = json!({"normal":sketch["plane"]["normal"],"stroke":line});
                        profile = list(&doc["sketches"])?
                            .iter()
                            .position(|s| s["id"] == sketch["id"]);
                    }
                    if !uses_profile(&feature["kind"]) || candidates.len() >= 12 {
                        continue;
                    }
                    let mut probe = edge.clone();
                    probe["feature"] = json!(fi + 1);
                    for (si, line) in strokes.iter().enumerate() {
                        probe["stroke"] = json!(si + 1);
                        if check_edge(&probe, body, doc).is_ok() {
                            candidates.push(
                                json!({"feature":fi+1,"stroke":si+1,"a":line["a"],"b":line["b"]}),
                            );
                            if candidates.len() == 12 {
                                break;
                            }
                        }
                    }
                }
                if reference_only {
                    profile = None;
                }
                let line = &actual["stroke"];
                let message = format!(
                    "Ảnh {}, bước {} ({}), nét {} cần {} trên {}. {reason}. A={}, B={}, pháp tuyến={}",
                    i + 1,
                    edge["feature"],
                    op["kind"],
                    edge["stroke"],
                    edge["kind"],
                    edge["plane"],
                    line["a"],
                    line["b"],
                    actual["normal"]
                );
                return Err(err.context(OutlineIssue { message, view:i, edge:j, profile,
                    evidence:json!({"operation":op["kind"],"referenceOnly":reference_only,"view":i+1,"outline":view["outline"],"required":edge,"actual":actual,"candidates":candidates}) }));
            }
        }
    }
    Ok(())
}

#[derive(Debug)]
pub(in super::super) struct OutlineIssue {
    pub message: String,
    pub view: usize,
    pub edge: usize,
    pub profile: Option<usize>,
    pub evidence: V,
}

impl std::fmt::Display for OutlineIssue {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.message)
    }
}

pub(super) fn check_edge(edge: &V, body: &V, doc: &V) -> Result<()> {
    let at = |key: &str| {
        edge[key]
            .as_u64()
            .and_then(|v| usize::try_from(v).ok())
            .and_then(|v| v.checked_sub(1))
            .context("Expected one-based index")
    };
    let feature = list(&body["features"])?
        .get(at("feature")?)
        .context("Không tìm thấy bước dựng")?;
    ensure!(
        uses_profile(&feature["kind"]),
        "Bước này không dùng biên dạng. Kiểm tra lại số bước"
    );
    let sketch = list(&doc["sketches"])?
        .iter()
        .find(|s| s["id"] == feature["sketch"])
        .context("Missing profile")?;
    let axis = match edge["plane"].as_str() {
        Some("YZ") => 0,
        Some("XZ") => 1,
        Some("XY") => 2,
        _ => bail!("Unknown outline plane"),
    };
    ensure!(
        sketch["plane"]["normal"][axis]
            .as_f64()
            .is_some_and(|v| v.abs() > 1. - 1e-10),
        "Wrong profile plane"
    );
    let line = &sketch["strokes"][at("stroke")?];
    ensure!(
        line["kind"] == "line" && line["construction"] == false,
        "Expected solid profile line"
    );
    let spans = |axis: usize| -> Result<bool> {
        let a = line["a"][axis].as_f64().context("Invalid start")?;
        let b = line["b"][axis].as_f64().context("Invalid end")?;
        Ok((a - b).abs() > 1e-6)
    };
    let actual = match (spans(0)?, spans(1)?) {
        (true, true) => "inclined",
        (true, false) => "horizontal",
        (false, true) => "vertical",
        _ => bail!("Zero length edge"),
    };
    ensure!(edge["kind"] == actual, "Profile is {actual}");
    Ok(())
}

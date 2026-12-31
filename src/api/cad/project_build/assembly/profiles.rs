use super::*;

#[cfg(feature = "native-step")]
pub(in super::super) fn profile_failure(error: &Value) -> bool {
    matches!(error["code"].as_str(), Some("INVALID_HOLES" | "CONTOURS_TOUCH" |
        "OPEN_PROFILE" | "SELF_INTERSECTION" | "INVALID_FACE"))
}

// Only a draft may retain a local repair. Never discard a measured assembly
// issue, a dependency of the repair, or a part that can actually be built.
#[cfg(feature = "native-step")]
pub(in super::super) async fn verify_cut_trial(input: &Input, required: &[usize]) -> Option<()> {
    if let Ok(report) = check(input, false).await {
        return (report["issues"].as_array()?.is_empty() && profiles_valid(input).await).then_some(());
    }
    let mut failed = HashSet::new();
    for (i, part) in input.parts.iter().enumerate() {
        if let Err(error) = run(input.request(i).ok()?).await {
            if required.contains(&i) || !profile_failure(&error) {
                return None;
            }
            failed.insert(part["id"].as_str()?);
        }
    }
    if failed.is_empty() {
        return None;
    }
    let mut draft = input.clone();
    draft.parts.retain(|p| !p["id"].as_str().is_some_and(|id| failed.contains(id)));
    draft.cached = vec![false; draft.parts.len()];
    if draft.parts.len() < 2 || draft.parts.iter().any(|p| {
        p["mount"]["parent"].as_str().is_some_and(|id| failed.contains(id))
            || list(&p["fits"]).iter().any(|f| f["host"].as_str().is_some_and(|id| failed.contains(id)))
    }) {
        return None;
    }
    let report = check(&draft, false).await.ok()?;
    (report["issues"].as_array()?.is_empty() && profiles_valid(&draft).await).then_some(())
}

pub(super) async fn profiles_valid(input:&Input)->bool {
    for (i,p) in input.parts.iter().enumerate().filter(|(_,p)|p.get("profileLocks").is_some()){
        let Ok(req)=input.request(i) else {return false};
        let Ok(s)=run(req).await else {return false};
        let Some(start)=s.meta["stepSize"].as_u64() else {return false};
        let Ok(bounds)=serde_json::from_value::<Vec<f64>>(s.meta["bounds"].clone()) else {return false};
        if silhouette::verify_mesh(p,s.data.get(start as usize..).unwrap_or_default(),&bounds).is_err(){return false}
    }
    true
}

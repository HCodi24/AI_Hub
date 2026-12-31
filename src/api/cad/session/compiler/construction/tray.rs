use super::*;

// Lower to ordinary editable sketches and features. The existing binding engine
// then handles parameter edits, export and re-opening without a new shape type.
pub(super) fn expand_tray(doc: &V, cmd: &mut V) -> Result<()> {
    let Some(index) = list(&cmd["parts"])?
        .iter()
        .position(|p| p.get("openTray").is_some())
    else {
        return Ok(());
    };
    let dim = |key: &str| {
        cmd["parameters"]
            .get(key)
            .unwrap_or(&doc["parameters"][key])
            .as_f64()
            .filter(|v| *v > 0.)
            .context("openTray needs positive W,D,H,T,B")
    };
    let (w, d, h, t, b) = (dim("W")?, dim("D")?, dim("H")?, dim("T")?, dim("B")?);
    ensure!(2. * t < w.min(d) && b < h, "Walls or floor leave no cavity");
    let part = &mut cmd["parts"][index];
    ensure!(
        part["openTray"] == true
            && ["id", "shape", "rod", "append", "repeat"]
                .iter()
                .all(|k| part.get(k).is_none()),
        "openTray requires a single new part without shape, rod or append"
    );
    let outer = Uuid::new_v4().to_string();
    let inside = Uuid::new_v4().to_string();
    let mut features = vec![
        json!({"kind":"extrude","sketch":outer,"value":"=H"}),
        json!({"kind":"cut","sketch":inside,"support":"fixed","value":"=B-H"}),
    ];
    features.extend_from_slice(list(&part["features"])?);
    part.as_object_mut()
        .context("Invalid tray")?
        .remove("openTray");
    part["features"] = V::Array(features);
    let mut sketches = list(&cmd["sketches"])?.to_vec();
    sketches.push(json!({"key":outer,"name":"Biên ngoài","strokes":[
        {"kind":"rect","a":[0,0],"b":["=W","=D"]}]}));
    sketches.push(json!({"key":inside,"name":"Khoang trong",
        "plane":{"origin":[0,0,"=H"],"normal":[0,0,1]},"strokes":[
        {"kind":"rect","a":["=T","=T"],"b":["=W-T","=D-T"]}]}));
    cmd["sketches"] = V::Array(sketches);
    Ok(())
}

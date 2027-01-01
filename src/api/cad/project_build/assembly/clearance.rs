use super::*;

#[cfg(feature = "native-step")]
pub(super) fn is_sliding_fit(f: &Value) -> bool {
    f.get("slideAxis").is_some() || f.get("travel").is_some()
}
#[cfg(feature = "native-step")]
pub(super) fn is_static_door_fit(f: &Value) -> bool {
    matches!(f["kind"].as_str(), Some("hinge" | "opening" | "contact"))
        || (matches!(f["kind"].as_str(), Some("latch" | "slot")) && !is_sliding_fit(f))
}

pub(super) fn named_vent(sketch: &Value) -> bool {
    let label=sketch["name"].as_str().unwrap_or("").to_lowercase();
    let words:Vec<_>=label.split(|c:char|!c.is_alphanumeric()).filter(|w|!w.is_empty()).collect();
    let named=words.iter().any(|w|matches!(*w,"vent"|"vents"|"ventilation"|"airflow"))
        || words.windows(2).any(|w|matches!(w,["thông","gió"]|["thông","khí"]|["thoát","khí"]|["lỗ","thông"]));
    named && !names(sketch,&["bản lề","chốt","trục","vít","hinge","pin","bolt","latch","screw"])
}

// Native record: insert, host, cut, mode, depth, minimum gap, travel or vent cut bitset.
pub(super) fn fit_request(input: &Input, i: usize, j: usize, f: &Value) -> Option<[f64; 7]> {
    let sliding=f.get("slideAxis").is_some() || f.get("travel").is_some();
    if sliding && f["kind"]!="latch" {return None}
    let kind = match f["kind"].as_str()? {
        "latch" if sliding => match f["slideAxis"].as_str()? {"X"=>6,"Y"=>7,"Z"=>8,_=>return None},
        "contact" | "embed" => return Some([i as f64, j as f64, 0., 0., 0., 0., 0.]),
        "opening" => 1,
        "slot" | "latch" => 2,
        "through" => 3,
        "clearance" => 4,
        "hinge" => 5,
        _ => return None,
    };
    let step = f["feature"].as_u64()?.checked_sub(1)? as usize;
    let cut = list(&input.parts[j]["features"]).get(step)?;
    let depth = f["depth"].as_f64()?;
    let gap = f.get("clearance").map_or(Some(0.), Value::as_f64)?;
    if cut["kind"] != "cut"
        || cut["sketch"] != f["sketch"]
        || depth <= 0.
        || gap < 0.
        || (kind == 3 && cut["support"] != "through")
    {
        return None;
    }
    if kind == 5 {
        let angle = f["angle"].as_f64()?.abs();
        if gap <= 0. || angle == 0. || angle > 360. {
            return None;
        }
    }
    let mut vents=0u32;
    if let Some(raw)=f.get("ventCuts") {
        let steps=raw.as_array()?;
        if kind!=1 || steps.is_empty() || steps.len()>32 {return None}
        for step in steps {
            let k=step.as_u64()?.checked_sub(1)? as usize;
            if k>=32 || input.parts[i]["features"][k]["kind"]!="cut" || vents&(1<<k)!=0 {return None}
            vents|=1<<k;
        }
    }
    // Only infer intent from a named vent sketch. Geometry alone cannot
    // distinguish ventilation from a bore for a hinge or a fastener.
    if kind==1 {
        for (k,feature) in list(&input.parts[i]["features"]).iter().enumerate().take(32) {
            if feature["kind"]!="cut" {continue}
            let Some(sketch)=input.sketch(&feature["sketch"]) else {continue};
            if !named_vent(sketch) {continue}
            let strokes=list(&sketch["strokes"]);
            if !strokes.is_empty() && strokes.iter().all(|s|matches!(s["kind"].as_str(),Some("circle"|"slot"))) {
                vents|=1<<k;
            }
        }
    }
    let travel=if sliding {
        let mm=f["travel"].as_f64()?;
        if !(0.001..=1000.).contains(&mm.abs()){return None}
        mm
    } else if kind==1 {vents as f64} else {f["angle"].as_f64().unwrap_or(0.)};
    Some([
        i as f64,
        j as f64,
        (step + 1) as f64,
        kind as f64,
        depth,
        gap,
        travel,
    ])
}

//! One cancellable stream per build. Frames are a little-endian JSON length,
//! JSON metadata and exactly 'bytes' bytes of STEP + mesh. No base64 copies.
use super::{build_plan, native_step};
mod tree;
mod travel;
pub(crate) use travel::group_travel;
use axum::{
    body::{Body, Bytes},
    http::StatusCode,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
mod assembly;
#[cfg(all(test,feature="native-step"))]
#[tokio::test]
async fn finish_recovery() {
    let mut input:Input=serde_json::from_value(json!({"repair":true,"parts":[{
        "id":"body","xyz":[0,0,0],"yaw":0,"shape":{"kind":"box","length":40,"width":40,"height":10},
        "features":[{"kind":"fuse","sketch":"tab","value":10},
            {"kind":"fillet","edges":["xmin+ymax|xmax+ymax"],"value":2}]
    }],"sketches":[{"id":"tab","plane":{"origin":[0,0,0],"normal":[0,0,1]},
        "strokes":[{"kind":"rect","a":[10,39],"b":[15,45],"width":1,"sides":6,"sweep":90}]}]})).unwrap();
    input.repair=false;
    assert_eq!(build_part(&input,0).await.err().unwrap()["code"],"NO_MATCHING_EDGE");
    input.repair=true;
    let s=build_part(&input,0).await.unwrap();
    assert_eq!(s.meta["finishCorrections"][0]["method"],"reference");
    let moved=finish::earlier(&input.request(0).unwrap(),0,1).await.unwrap();
    assert!((moved.meta["volume"].as_f64().unwrap()-s.meta["volume"].as_f64().unwrap()).abs()<0.001);
    assert!((s.meta["volume"].as_f64().unwrap()-(16250.-20.*(4.-std::f64::consts::PI))).abs()<0.001);
    input.parts[0]["features"][1]["value"]=json!(100);
    assert!(build_part(&input,0).await.is_err());
    input.parts[0]["features"][1]["optional"]=json!(true);
    let s=build_part(&input,0).await.unwrap();
    assert_eq!(s.meta["finishCorrections"][0]["method"],"suppress");
    assert!((s.meta["volume"].as_f64().unwrap()-16250.).abs()<0.001);
    input.bindings.push(json!({"id":"body","field":"features.1.value"}));
    assert!(build_part(&input,0).await.is_err());
    input.bindings.clear();
    input.parts[0]["features"][1]=json!({"kind":"chamfer","value":2,"edges":["xmin+ymax|xmax+ymax"]});
    let mut cuts=vec![];
    for k in 0..20 {
        let x=2+k%5*6;
        let y=2+k/5*6;
        input.sketches.push(json!({"id":k,"plane":{"origin":[0,0,0],"normal":[0,0,1]},
            "strokes":[{"kind":"rect","a":[x,y],"b":[x+1,y+1],"width":1,"sides":6,"sweep":90}]}));
        cuts.push(json!({"kind":"cut","sketch":k,"value":11}));
    }
    input.parts[0]["features"].as_array_mut().unwrap().splice(0..0,cuts);
    let s=build_part(&input,0).await.unwrap();
    assert_eq!(s.meta["finishCorrections"][0]["step"],22);
    assert!((s.meta["volume"].as_f64().unwrap()-16010.).abs()<0.001);
}
#[cfg(all(test,feature="native-step"))]
#[tokio::test]
async fn finish_recovery_with_host_fit() {
    let mut input:Input=serde_json::from_value(json!({"repair":true,"parts":[{
        "id":"body","xyz":[0,0,0],"yaw":0,"shape":{"kind":"box","length":40,"width":40,"height":10},
        "features":[{"kind":"chamfer","edges":["zmin"],"value":100,"optional":true}]
    },{
        "id":"screen","xyz":[0,0,10],"yaw":0,"shape":{"kind":"box","length":20,"width":20,"height":2},
        "fits":[{"kind":"contact","host":"body"}]
    }]})).unwrap();
    let s=build_part(&input,0).await.unwrap();
    assert_eq!(s.meta["finishCorrections"][0]["method"],"suppress");
    input.parts[1]["fits"][0]["kind"]=json!("opening");
    assert_eq!(build_part(&input,0).await.err().unwrap()["code"],"CHAMFER_FAILED");
}
#[cfg(feature="native-step")]
mod linked;
pub(super) mod silhouette;
pub(crate) use silhouette::views::compare_views;
#[cfg(all(test,feature="native-step"))]
mod replay;
pub(crate) use assembly::inspect;

#[derive(Clone, Deserialize)]
pub(crate) struct Input {
    parts: Vec<Value>,
    #[serde(rename="primaryPart")]
    primary_part: Option<String>,
    #[serde(default)]
    groups: Vec<Value>,
    #[serde(default)]
    sketches: Vec<Value>,
    #[serde(default)]
    bindings: Vec<Value>,
    #[serde(default)]
    cached: Vec<bool>,
    #[serde(default)]
    repair: bool,
    #[serde(default)]
    preview: bool,
    only: Option<usize>,
}

fn list(v: &Value) -> &[Value] {
    v.as_array().map(Vec::as_slice).unwrap_or_default()
}
impl Input {
    fn bound(&self, id: &Value) -> bool {
        self.bindings.iter().any(|b| b["id"] == *id)
    }
    fn unique(&self, id: &Value) -> bool {
        self.parts
            .iter()
            .flat_map(|p| list(&p["features"]))
            .flat_map(|f| [&f["sketch"], &f["second"]])
            .filter(|v| *v == id)
            .count()
            == 1
    }
    fn editable(&self, s: &Value) -> bool {
        !self.bound(&s["id"])
            && list(&s["constraints"]).is_empty()
            && list(&s["outline"]).is_empty()
            && list(&s["strokes"])
                .iter()
                .all(|l| l["grid"].is_null() && l["construction"] != true)
    }
    // Client cache keys omit bindings, outlines and usage by other parts.
    fn protected_revolve(&self, i: usize) -> bool {
        list(&self.parts[i]["features"]).iter().any(|f| {
            let id = &f["sketch"];
            matches!(f["kind"].as_str(), Some("revolve" | "revolvecut")) && (self.bound(id) || !self.unique(id)
                || self.sketch(id).is_some_and(|s| !list(&s["outline"]).is_empty()))
        })
    }
    fn sketch(&self, id: &Value) -> Option<&Value> {
        self.sketches.iter().find(|s| s["id"] == *id)
    }
    // Changing a support changes future edits. Offer it only for inward cuts on
    // the original rectangular wall, and never commit it automatically.
    fn side_cut(&self, p: &Value, step: usize) -> Option<bool> {
        let steps = list(&p["features"]);
        let root = steps.first()?;
        let cut = steps.get(step.checked_sub(1)?)?;
        if root["kind"] != "extrude"
            || cut["kind"] != "cut"
            || cut["support"] != "end"
            || self.bound(&p["id"])
        {
            return None;
        }
        let base = self.sketch(&root["sketch"])?;
        let side = self.sketch(&cut["sketch"])?;
        let strokes = list(&base["strokes"]);
        if !self.editable(base)
            || !self.editable(side)
            || !self.unique(&side["id"])
            || strokes.len() != 1
            || strokes[0]["kind"] != "rect"
        {
            return None;
        }
        let normal =
            |s: &Value| serde_json::from_value::<[f64; 3]>(s["plane"]["normal"].clone()).ok();
        if normal(base)? != [0., 0., 1.] {
            return None;
        }
        let n = normal(side)?;
        let i = match n {
            [1. | -1., 0., 0.] => 0,
            [0., 1. | -1., 0.] => 1,
            _ => return None,
        };
        let travel = cut["value"].as_f64()? * n[i];
        let offset = side["plane"]["origin"][i].as_f64()? - base["plane"]["origin"][i].as_f64()?;
        let a = strokes[0]["a"][i].as_f64()?;
        let b = strokes[0]["b"][i].as_f64()?;
        Some(
            travel != 0.
                && travel.abs() <= (a - b).abs()
                && offset == if travel > 0. { a.min(b) } else { a.max(b) },
        )
    }
    pub(super) fn request(&self, i: usize) -> Result<Value, Value> {
        let p = &self.parts[i];
        let transform = if p["mount"].is_null(){None}else{
            Some(super::mates::transform(&self.parts,&self.sketches,i).ok_or_else(||json!({"code":"INVALID_MOUNT"}))?)
        };
        let mut features = list(&p["features"]).to_vec();
        let mut budget = 2 * 1024 * 1024usize;
        for (step, f) in features.iter_mut().enumerate() {
            for (slot, key) in ["sketch", "second"].iter().enumerate() {
                if f[*key].is_null() {
                    continue;
                }
                let s = self.sketch(&f[*key]).ok_or_else(
                    || json!({"code":"MISSING_SKETCH","step":step+1,"sketch":slot+1}),
                )?;
                let mut profile = json!({"plane":s["plane"],"strokes":s["strokes"],"constraints":s.get("constraints").unwrap_or(&json!([]))});
                if matches!(f["kind"].as_str(), Some("revolve" | "revolvecut")) {
                    let bindings = self.bindings.iter().filter(|b| b["id"] == s["id"]);
                    if !self.unique(&s["id"]) || !list(&s["outline"]).is_empty()
                        || bindings.clone().any(|b| !b["field"].is_string()) {
                        profile["preserve_profile"] = json!(true);
                    } else {
                        profile["bound_fields"] = Value::Array(bindings.map(|b| b["field"].clone()).collect());
                    }
                }
                budget = budget
                    .checked_sub(profile.to_string().len())
                    .ok_or_else(|| json!({"code":"PROFILE_LIMIT","step":step+1}))?;
                f[*key] = profile;
            }
        }
        Ok(
            json!({"shape":p["shape"],"placement":{"xyz":p["xyz"],"yaw":p["yaw"]},"transform":transform,"features":features}),
        )
    }
}

struct Solid {
    data: Bytes,
    meta: Value,
}

pub(crate) async fn collisions(Json(input):Json<Input>)->Result<Json<Value>,StatusCode>{
    let bad=StatusCode::UNPROCESSABLE_ENTITY;
    let i=input.only.ok_or(bad)?;
    if i>=input.parts.len() || input.parts.len()>100 || input.sketches.len()>100 ||
       input.parts.iter().any(|p|list(&p["features"]).len()>32) {return Err(bad)}
    let selected=input.request(i).map_err(|_|bad)?;
    let mut hits=vec![];
    for j in 0..input.parts.len(){
        if i==j {continue}
        let other=input.request(j).map_err(|_|bad)?;
        let pair=serde_json::from_value(json!([selected,other])).map_err(|_|bad)?;
        let Json(volume)=native_step::overlap(Json(pair)).await?;
        if volume>1e-6 {hits.push(json!({"index":j,"volume":volume}));}
    }
    Ok(Json(Value::Array(hits)))
}

pub(super) struct Quality {
    pub(super) solids: HashMap<String,usize>,
    pub deviation:f64,
    pub contours:HashMap<String,Vec<(String,f64)>>,
}
impl Quality {
    pub fn preserves(&self, old:&Self)->bool {
        self.solids == old.solids && self.deviation<=old.deviation && old.contours.iter().all(|(id,previous)|
            self.contours.get(id).is_some_and(|next|next.len()==previous.len() &&
                next.iter().zip(previous).all(|((warning,delta),(prior,base))|
                    (!prior.is_empty() || warning.is_empty()) && *delta<=base+0.001)))
    }
}
pub(super) async fn verify(proposal: &Value) -> Result<Quality,StatusCode> {
    let bad = StatusCode::UNPROCESSABLE_ENTITY;
    let doc = &proposal["doc"];
    let parts = doc["parts"].as_array().ok_or(bad)?;
    let input = Input {
        groups: list(&doc["groups"]).to_vec(),
        parts: parts.clone(), sketches: list(&doc["sketches"]).to_vec(),
        bindings: list(&doc["bindings"]).to_vec(),
        cached: vec![], repair: false, preview: false, only: None, primary_part: None,
    };
    if parts.len()>1 && !assembly::check(&input,false).await?["issues"].as_array().ok_or(bad)?.is_empty(){
        return Err(bad)
    }
    let mut measured = Vec::new();
    let mut solids = HashMap::new();
    let mut contours=HashMap::new();
    for (i,p) in parts.iter().enumerate() {
        let request = serde_json::from_value(input.request(i).map_err(|_|bad)?).map_err(|_|bad)?;
        let (data,start,metrics) = native_step::generate(request).await.map_err(|(status,_)|status)?;
        solids.insert(p["id"].as_str().ok_or(bad)?.to_owned(), metrics[7] as usize);
        let scores=silhouette::verify_mesh(p,data.get(start..).ok_or(bad)?,&metrics).map_err(|_|bad)?;
        if !scores.is_empty(){contours.insert(p["id"].as_str().ok_or(bad)?.to_owned(),scores);}
        measured.push(json!({"id":p["id"],"bounds":&metrics[..6]}));
    }
    let target=&doc["dimensionTarget"];
    if matches!(target["source"].as_str(),Some("user"|"measured")){
        let data=json!({"parts":measured,"expected":target["size"],"expectedPart":target["part"]});
        let result=super::dimensions::check(Json(serde_json::from_value(data).map_err(|_|bad)?)).await?;
        if result.0["status"]!="built" {return Err(bad)}
    }
    let data = json!({"parts":measured,"expected":proposal["expected"],"expectedPart":proposal["expectedPart"]});
    let result = super::dimensions::check(Json(serde_json::from_value(data).map_err(|_|bad)?)).await?;
    if result.0["status"] != "built" { return Err(bad); }
    Ok(Quality{deviation:result.0["deviation"].as_f64().ok_or(bad)?,contours,solids})
}
async fn run(request: Value) -> Result<Solid, Value> {
    let req = serde_json::from_value(request).map_err(|_| json!({"code":"INVALID_REQUEST"}))?;
    let (data, step_size, metrics) =
        native_step::generate(req)
            .await
            .map_err(|(status, detail)| {
                if detail.is_null() {
                    json!({"code":"BUILD_ERROR","status":status.as_u16()})
                } else {
                    detail
                }
            })?;
    let meta = json!({"stepSize":step_size,"volume":metrics[6],"bounds":&metrics[..6],"solidCount":metrics[7] as usize});
    Ok(Solid {
        meta,
        data: Bytes::from(data),
    })
}

// With a missing body, separation can be intentional. Only report proven
// intersections between the remaining parts, never move them during diagnosis.
async fn partial_positions(input: &Input, failed: usize) -> Option<Value> {
    let indices: Vec<_> = (0..input.parts.len()).filter(|&j| j != failed).collect();
    if indices.len() < 2 { return None; }
    let programs = indices.iter().map(|&j| {
        serde_json::from_value(input.request(j).ok()?).ok()
    }).collect::<Option<Vec<_>>>()?;
    let (bounds, links, ..) = native_step::contacts(programs,vec![]).await.ok()?;
    let positions: Vec<_> = indices.iter().enumerate().map(|(k,&j)| {
        let overlaps: Vec<_> = indices.iter().enumerate()
            .filter(|(l,_)| links[k*indices.len()+l] == 2)
            .map(|(_, &l)| &input.parts[l]["id"]).collect();
        json!({"id":input.parts[j]["id"],"bounds":bounds[k],"overlaps":overlaps})
    }).collect();
    Some(json!(positions))
}

#[cfg(feature="native-step")]
async fn correct_cut(input:&Input,i:usize,step:usize,error:&Value)->Option<Solid>{
    let p=&input.parts[i];
    let index=step.checked_sub(1)?;
    let f=list(&p["features"]).get(index)?;
    let s=input.sketch(&f["sketch"])?;
    if f["kind"]!="cut" || !(f["support"].is_null() || f["support"]=="fixed")
        || !input.editable(s) || !input.unique(&s["id"]) || p["mount"]["fixed"]==true
        || input.bindings.iter().any(|b| b["id"]==p["id"] &&
            b["field"].as_str().is_none_or(|v|v.starts_with(&format!("features.{index}.")))) {
        return None;
    }
    // The nearest point alone cannot identify a receiving feature.
    let mut receiver=None;
    for (j,q) in input.parts.iter().enumerate() {
        for fit in list(&q["fits"]) {
            if fit["host"]==p["id"] && fit["feature"]==step && fit["sketch"]==s["id"] {
                if receiver.is_some(){return None}
                receiver=Some((j,fit));
            }
        }
    }
    let (j,fit)=receiver?;
    let depth=fit["depth"].as_f64()?;
    let value=f["value"].as_f64()?;
    let vec3=|v:&Value|serde_json::from_value::<[f64;3]>(v.clone()).ok();
    let normal=vec3(&s["plane"]["normal"])?;
    let origin=vec3(&s["plane"]["origin"])?;
    let delta=vec3(&error["nearest"]["delta"])?;
    let material=vec3(&error["nearest"]["material"])?;
    let axial:f64=(0..3).map(|k|normal[k]*delta[k]).sum();
    let distance:f64=(0..3).map(|k|normal[k]*(material[k]-origin[k])).sum();
    let aligned=(0..3).all(|k|(delta[k]-normal[k]*axial).abs()<=1e-5)
        && axial.abs()<=value.abs().max(depth)+1e-6;
    let sign=if distance.abs()<1e-6 {-value.signum()} else {distance.signum()};
    let shifted:[f64;3]=std::array::from_fn(|k|origin[k]+normal[k]*distance);
    let mut trials=vec![];
    if aligned {
        if value.signum()!=sign {trials.push(("reverse",origin,-value,None));}
        if value.signum()==sign {trials.push(("extend",origin,distance+sign*depth,None));}
        if distance.abs()>1e-6 {trials.push(("shift",shifted,sign*value.abs(),None));}
    }
    if matches!(fit["kind"].as_str(),Some("slot"|"latch")) && j!=i && !input.bound(&p["id"]) {
        let gap=fit.get("clearance").map_or(Some(0.),Value::as_f64)?;
        let request=|k|serde_json::from_value(input.request(k).ok()?).ok();
        if gap>=0. && depth>0. {
            if let Some(d)=native_step::receiver(request(i)?,step,request(j)?,depth,gap).await {
                let point=std::array::from_fn(|k|origin[k]+d[k]);
                trials.insert(0,("shift",point,d[3],Some(d[4])));
            }
        }
    }
    for (method,point,travel,expected) in trials {
        if travel.abs()>1e7 || point.iter().any(|x|x.abs()>1e7){continue}
        let mut trial=input.clone();
        trial.repair=false;
        trial.parts[i]["features"][index]["value"]=json!(travel);
        let sketch=trial.sketches.iter_mut().find(|v|v["id"]==s["id"])?;
        sketch["plane"]["origin"]=json!(point);
        let request=trial.request(i).ok()?;
        let Some(removed)=native_step::cut_volume(serde_json::from_value(request.clone()).ok()?,step,depth).await else {continue};
        if expected.is_some_and(|v|(v-removed).abs()>removed*1e-6){continue}
        if assembly::verify_cut_trial(&trial,&[i,j]).await.is_none(){continue}
        let Ok(mut solid)=run(request).await else {continue};
        solid.meta["cutCorrection"]=json!({"step":step,"id":s["id"],"method":method,
            "origin":point,"value":travel,"removedMm3":removed});
        return Some(solid);
    }
    None
}

mod finish;
mod recovery;
#[cfg(feature="native-step")]
mod through;
async fn build_part(input: &Input, i: usize) -> Result<Solid, Value> {
    let mut request = input.request(i)?;
    let mut error = match run(request.clone()).await {
        Ok(s) => return Ok(s),
        Err(e) => e,
    };
    let p = &input.parts[i];
    let step = error["step"].as_u64().unwrap_or_default() as usize;
    if input.repair && input.only.is_none() && finish::failed(&error) {
        if let Some(s)=finish::recover(input,i,request.clone(),error.clone()).await {return Ok(s)}
    }
    if input.repair && input.only.is_none() && error["code"] == "CUT_NO_EFFECT" {
        #[cfg(feature="native-step")]
        if let Some(solid)=correct_cut(input,i,step,&error).await {return Ok(solid)}
        #[cfg(feature="native-step")]
        if let Some(solid)=through::recover(input,i,step,&mut error).await {return Ok(solid)}
        if let Some(solid)=recovery::groove(input,i,step,&error).await {return Ok(solid)}
        if let Some(positions) = partial_positions(input,i).await {
            error["partialPositions"] = positions;
        }
    }
    if error["code"] == "INVALID_SUPPORT" && input.side_cut(p, step) == Some(true) {
        error["fixedCut"] = json!(true);
    }
    let Some(index) = step.checked_sub(1) else {
        return Err(error);
    };
    let Some(f) = list(&p["features"]).get(index) else {
        return Err(error);
    };
    let Some(s) = input.sketch(&f["sketch"]) else {
        return Err(error);
    };
    if !input.repair
        || !error["repair"]["strokes"].is_array()
        || !input.editable(s)
        || !input.unique(&s["id"])
    {
        return Err(error);
    }
    request["features"][index]["sketch"]["strokes"] = error["repair"]["strokes"].clone();
    // Exactly one retry. A second geometry failure must not replace the original location.
    match run(request).await {
        Ok(mut solid) => {
            solid.meta["correction"] =
                json!({"id":s["id"],"step":step,"code":error["code"],"repair":error["repair"]});
            Ok(solid)
        }
        Err(e) if e["status"].as_u64().unwrap_or_default() >= 500 => Err(e),
        Err(_) => Err(error),
    }
}

pub(crate) async fn build(Json(input): Json<Input>) -> Result<Body, StatusCode> {
    let bad = StatusCode::UNPROCESSABLE_ENTITY;
    let n = input.parts.len();
    if n > 100
        || input.cached.len() != n
        || input.only.is_some_and(|i| i >= n)
        || input.sketches.len() > 100
        || input.parts.iter().any(|p| list(&p["features"]).len() > 32)
    {
        return Err(bad);
    }
    let links = input
        .parts
        .iter()
        .map(|p| build_plan::Part {
            id: p["id"].as_str().unwrap_or_default().to_owned(),
            parent: (!p["mount"].is_null() && p["mount"]["kind"] != "free")
                .then(|| p["mount"]["parent"].as_str().unwrap_or_default().to_owned()),
        })
        .collect();
    let mut plan = build_plan::plan(Json(links)).await?.0;
    // Keep dependency order inside each group, including mounted ancestors.
    let mut primary=vec![false;n];
    for (i,p) in input.parts.iter().enumerate(){
        // Prefer the scoped measurement target. A revolved base is only a fallback.
        let body = input.primary_part.as_ref().map_or_else(
            || input.repair && p["features"][0]["kind"]=="revolve",
            |id| p["id"]==id.as_str());
        if body || p.get("profileLocks").is_some() || input.parts.iter().any(|q|
            list(&q["fits"]).iter().any(|f|f["host"]==p["id"])) {
            let mut cursor=Some(i);
            while let Some(j)=cursor {
                if primary[j]{break}
                primary[j]=true;
                cursor=plan.parents[j];
            }
        }
    }
    plan.order.sort_by_key(|&i|!primary[i]);
    let mut tree_paths = tree::paths(&input.parts, &plan.parents);
    tree::assembly_paths(&input.parts, &input.groups, &mut tree_paths).ok_or(bad)?;
    let mut invalid = HashMap::new();
    for i in plan.missing {
        invalid.insert(i, json!({"code":"MISSING_PARENT"}));
    }
    for cycle in plan.cycles {
        for &i in &cycle {
            invalid.insert(i, json!({"code":"CYCLE","cycle":cycle}));
        }
    }
    let stream = async_stream::stream! {
        let mut input=input;
        let mut preview=input.preview;
        let mut corrected:HashMap<usize,Solid>=HashMap::new();
        #[cfg(feature="native-step")]
        if invalid.is_empty() && input.repair && input.only.is_none() {
            corrected=linked::repair(&input).await.unwrap_or_default();
        }
        let mut ready=vec![false;n];
        let mut reused=vec![false;n];
        for i in (0..n).filter(|i|invalid.contains_key(i)).chain(plan.order){
            if input.only.is_some_and(|k|k!=i){continue}
            let parent=plan.parents[i].filter(|_|input.only.is_none());
            let mut data=Bytes::new();
            let mut meta=if let Some(e)=invalid.get(&i){json!({"error":e})}
            else if let Some(k)=parent.filter(|&k|!ready[k]){json!({"waiting":k})}
            else if let Some(s)=corrected.remove(&i){ready[i]=true;data=s.data;s.meta}
            else if input.cached[i] && !input.protected_revolve(i) && input.parts[i].get("profileLocks").is_none() && input.parts[i]["mount"].is_null() && parent.is_none_or(|k|reused[k]){
                ready[i]=true;reused[i]=true;json!({"cached":true})
            }else{
                match build_part(&input,i).await {
                    Ok(s)=>{
                        if let Some(change)=s.meta.get("grooveCorrection"){
                            recovery::apply(&mut input,i,change);
                        }
                        for cut in list(&s.meta["cutCorrections"]) {
                            let k = cut["step"].as_u64().unwrap() as usize - 1;
                            input.parts[i]["features"][k]["value"] = cut["value"].clone();
                        }
                        ready[i]=true;data=s.data;s.meta
                    }
                    Err(e)=>{
                        let mut failure=json!({"error":e});
                        if preview && e["step"].as_u64().is_some_and(|k|k>0) {
                            preview=false;
                            if let Some((preview_meta,mesh))=recovery::prefix(&input,i,&e).await {
                                failure["preview"]=preview_meta;
                                data=mesh;
                            }
                        }
                        failure
                    }
                }
            };
            if ready[i] && input.parts[i].get("profileLocks").is_some(){
                let start=meta["stepSize"].as_u64().unwrap_or(0) as usize;
                let bounds=serde_json::from_value::<Vec<f64>>(meta["bounds"].clone()).unwrap_or_default();
                match silhouette::verify_mesh(&input.parts[i],data.get(start..).unwrap_or_default(),&bounds){
                    Ok(scores)=>meta["profileWarnings"]=json!(scores.into_iter().map(|v|v.0).filter(|s|!s.is_empty()).collect::<Vec<_>>()),
                    Err(e)=>{
                        meta["profileError"]=json!(e.message);
                        if let Some(step)=e.step.filter(|&s|s>0 && (s as usize)<=list(&input.parts[i]["features"]).len()){meta["profileErrorStep"]=json!(step);}
                        if let Some(idx)=e.lock_index{meta["profileErrorLock"]=json!(idx);}
                        if let Some(mm)=e.error_mm{meta["profileErrorMm"]=json!((mm*1e6).round()/1e6);}
                    }
                }
            }
            if !tree_paths[i].is_empty() {
                meta["treePath"] = json!(tree_paths[i]);
            }
            meta["index"]=json!(i);
            if primary[i] { meta["primary"]=json!(true); }
            meta["bytes"]=json!(data.len());
            let header=meta.to_string();
            yield Ok::<Bytes,std::io::Error>(Bytes::copy_from_slice(&(header.len() as u32).to_le_bytes()));
            yield Ok(Bytes::from(header));
            if !data.is_empty(){yield Ok(data)}
        }
    };
    Ok(Body::from_stream(stream))
}

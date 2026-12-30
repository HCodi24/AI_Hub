//! One cancellable stream per build. Frames are a little-endian JSON length,
//! JSON metadata and exactly 'bytes' bytes of STEP + mesh. No base64 copies.
use super::{build_plan, native_step};
use axum::{
    body::{Body, Bytes},
    http::StatusCode,
    Json,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
mod assembly;
pub(super) mod silhouette;
#[cfg(all(test,feature="native-step"))]
mod replay;
pub(crate) use assembly::inspect;

#[derive(Deserialize)]
pub(crate) struct Input {
    parts: Vec<Value>,
    #[serde(default)]
    sketches: Vec<Value>,
    #[serde(default)]
    bindings: Vec<Value>,
    #[serde(default)]
    cached: Vec<bool>,
    #[serde(default)]
    repair: bool,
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
    fn request(&self, i: usize) -> Result<Value, Value> {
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
                let profile = json!({"plane":s["plane"],"strokes":s["strokes"],"constraints":s.get("constraints").unwrap_or(&json!([]))});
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

pub(super) async fn verify(proposal: &Value) -> Result<f64,StatusCode> {
    let bad = StatusCode::UNPROCESSABLE_ENTITY;
    let doc = &proposal["doc"];
    let parts = doc["parts"].as_array().ok_or(bad)?;
    let input = Input {
        parts: parts.clone(), sketches: list(&doc["sketches"]).to_vec(),
        bindings: list(&doc["bindings"]).to_vec(),
        cached: vec![], repair: false, only: None,
    };
    if parts.len()>1 && !assembly::check(&input,false).await?["issues"].as_array().ok_or(bad)?.is_empty(){
        return Err(bad)
    }
    let mut measured = Vec::new();
    for (i,p) in parts.iter().enumerate() {
        let request = serde_json::from_value(input.request(i).map_err(|_|bad)?).map_err(|_|bad)?;
        let (_,_,metrics) = native_step::generate(request).await.map_err(|(status,_)|status)?;
        measured.push(json!({"id":p["id"],"bounds":&metrics[..6]}));
    }
    let data = json!({"parts":measured,"expected":proposal["expected"],"expectedPart":proposal["expectedPart"]});
    let result = super::dimensions::check(Json(serde_json::from_value(data).map_err(|_|bad)?)).await?;
    if result.0["status"] != "built" { return Err(bad); }
    result.0["deviation"].as_f64().ok_or(bad)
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
    let meta = json!({"stepSize":step_size,"volume":metrics[6],"bounds":&metrics[..6]});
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

async fn build_part(input: &Input, i: usize) -> Result<Solid, Value> {
    let mut request = input.request(i)?;
    let mut error = match run(request.clone()).await {
        Ok(s) => return Ok(s),
        Err(e) => e,
    };
    let p = &input.parts[i];
    let step = error["step"].as_u64().unwrap_or_default() as usize;
    if input.repair && input.only.is_none() && error["code"] == "CUT_NO_EFFECT" {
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
    let plan = build_plan::plan(Json(links)).await?.0;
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
        let mut ready=vec![false;n];
        let mut reused=vec![false;n];
        for i in (0..n).filter(|i|invalid.contains_key(i)).chain(plan.order){
            if input.only.is_some_and(|k|k!=i){continue}
            let parent=plan.parents[i].filter(|_|input.only.is_none());
            let mut data=Bytes::new();
            let mut meta=if let Some(e)=invalid.get(&i){json!({"error":e})}
            else if let Some(k)=parent.filter(|&k|!ready[k]){json!({"waiting":k})}
            else if input.cached[i] && input.parts[i]["mount"].is_null() && parent.is_none_or(|k|reused[k]){
                ready[i]=true;reused[i]=true;json!({"cached":true})
            }else{
                match build_part(&input,i).await {
                    Ok(s)=>{ready[i]=true;data=s.data;s.meta}
                    Err(e)=>json!({"error":e})
                }
            };
            meta["index"]=json!(i);
            meta["bytes"]=json!(data.len());
            let header=meta.to_string();
            yield Ok::<Bytes,std::io::Error>(Bytes::copy_from_slice(&(header.len() as u32).to_le_bytes()));
            yield Ok(Bytes::from(header));
            if !data.is_empty(){yield Ok(data)}
        }
    };
    Ok(Body::from_stream(stream))
}

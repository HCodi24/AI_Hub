use anyhow::Result;
use axum::{body::Bytes, http::StatusCode};
use mutis_cad::io::{read, write};
static JOBS: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(2);

async fn process(data: Bytes, work: fn(&[u8]) -> Result<Vec<u8>>) -> Result<Vec<u8>, StatusCode> {
    let permit = JOBS
        .try_acquire()
        .map_err(|_| StatusCode::SERVICE_UNAVAILABLE)?;
    tokio::task::spawn_blocking(move || {
        let _permit = permit;
        work(&data).map_err(|_| StatusCode::UNPROCESSABLE_ENTITY)
    })
    .await
    .map_err(|_| StatusCode::INTERNAL_SERVER_ERROR)?
}

pub(crate) async fn open(data: Bytes) -> Result<Vec<u8>, StatusCode> {
    process(data, |bytes| {
        let manifest = read(bytes)?;
        let file: serde_json::Value = serde_json::from_slice(&manifest)?;
        let history = &file["history"];
        for doc in std::iter::once(&history["current"])
            .chain(history["past"].as_array().into_iter().flatten())
            .chain(history["future"].as_array().into_iter().flatten())
        {
            super::mates::groups::validate(doc)?;
        }
        Ok(manifest)
    }).await
}
pub(crate) async fn pack(data: Bytes) -> Result<Vec<u8>, StatusCode> {
    process(data, write).await
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn sketch_solver_rectangle_and_angle() {
        use serde_json::json;
        let solve = |kind: &str, rules: serde_json::Value| {
            let stroke = json!({"kind":kind,"a":[0,0],"b":[10,10],"width":10,"sweep":90,"sides":6});
            let input: mutis_cad::solver::Input = serde_json::from_value(json!({
                "strokes":[stroke,stroke],"constraints":rules
            }))
            .unwrap();
            serde_json::to_value(input.solve().unwrap()).unwrap()
        };
        let r = solve(
            "rect",
            json!([{"kind":"width","i":0,"value":30},{"kind":"height","i":0,"value":20},
            {"kind":"fix","i":0,"value":0,"y":0}]),
        );
        assert_eq!(r["free"], 4);
        assert!((r["points"][0][1][0].as_f64().unwrap() - 30.).abs() < 1e-6);
        assert!((r["points"][0][1][1].as_f64().unwrap() - 20.).abs() < 1e-6);
        let a = solve(
            "line",
            json!([{"kind":"angle","i":0,"j":1,"value":45},{"kind":"vertical","i":1}]),
        );
        assert_eq!(a["free"], 6);
        assert!(a["points"][1][1][0].as_f64().unwrap().abs() < 1e-6);
    }

    #[tokio::test]
    async fn sketch_solver_dimensions() {
        use serde_json::json;
        let circle = json!({"kind":"circle","a":[0,0],"b":[7,0],"width":10,"sweep":90,"sides":6});
        let other = json!({"kind":"circle","a":[12,0],"b":[15,0],"width":10,"sweep":90,"sides":6});
        let solve = |rules: serde_json::Value| {
            let input: mutis_cad::solver::Input = serde_json::from_value(json!({
                "strokes":[circle,other],"constraints":rules,"pin":0
            }))
            .unwrap();
            serde_json::to_value(input.solve().unwrap()).unwrap()
        };
        let c = solve(json!([{"kind":"concentric","i":0,"j":1},{"kind":"equal","i":0,"j":1}]));
        let points = &c["points"][1];
        assert!(points[0][0].as_f64().unwrap().abs() < 1e-6);
        assert!((points[1][0].as_f64().unwrap() - 7.).abs() < 1e-6);
        let c = solve(
            json!([{"kind":"diameter","i":1,"value":10},{"kind":"radius","i":1,"value":5},
            {"kind":"tangent","i":0,"j":1}]),
        );
        assert_eq!(c["redundant"], 1);
        assert_eq!(c["free"], 4);
        let c = solve(json!([{"kind":"distance","i":0,"j":1,"value":22}]));
        assert!((c["points"][1][0][0].as_f64().unwrap() - 22.).abs() < 1e-6);
    }

    #[tokio::test]
    async fn sketch_solver_api() {
        use super::super::solve_sketch;
        use serde_json::json;
        let line = json!({"kind":"line","a":[0,0],"b":[3,4],"width":10,"sweep":90,"sides":6});
        let input = |rules: serde_json::Value| {
            axum::Json(
                serde_json::from_value(json!({
                    "strokes":[line,line],"constraints":rules
                }))
                .unwrap(),
            )
        };
        let solution = solve_sketch(input(json!([
            {"kind":"horizontal","i":0},{"kind":"perpendicular","i":0,"j":1},
            {"kind":"length","i":0,"value":20},{"kind":"equal","i":0,"j":1},
            {"kind":"coincident","i":0,"j":1,"end":true}
        ])))
        .await
        .unwrap();
        let result = serde_json::to_value(solution.0).unwrap();
        assert_eq!(result["free"], 2);
        assert_eq!(result["redundant"], 0);
        assert!(solve_sketch(input(
            json!([{"kind":"horizontal","i":0},{"kind":"vertical","i":0}])
        ))
        .await
        .is_err());
    }
    #[test]
    fn mscad_sketch_archive() {
        let mut drawing = serde_json::json!({
            "id":"98dbaf55-6b4b-4286-b728-33dfeb611bde","name":"Sketch 1",
            "plane":{"origin":[1,2,3],"normal":[0,0,1],"label":"XY"},
            "strokes":[{"kind":"rect","a":[0,0],"b":[100,50],"construction":false,
                "sides":6,"sweep":90,"width":10}]
        });
        let request = |sketch: &serde_json::Value| {
            let data = serde_json::json!({"format":"mscad","version":1,"unit":"mm",
                "history":{"past":[],"future":[],"current":{"name":"Sample","parts":[],"sketches":[sketch]}}});
            let bytes = serde_json::to_vec(&data).unwrap();
            [
                (bytes.len() as u32).to_le_bytes().as_slice(),
                &bytes,
                &[0; 4],
            ]
            .concat()
        };
        drawing["constraints"] = serde_json::json!([{"kind":"width","i":0,"value":100}]);
        let input = request(&drawing);
        assert_eq!(
            read(&write(&input).unwrap()).unwrap(),
            input[4..input.len() - 4]
        );
        drawing["strokes"][0]["b"] = serde_json::json!([100, 0]);
        assert!(write(&request(&drawing)).is_err());
    }
    #[test]
    fn mscad_fflate_compatibility() {
        use std::io::Write;
        use std::process::{Command, Stdio};
        // Produce the actual web request, then read our ZIP with the original v1 codec.
        let mut node = Command::new("node");
        node.current_dir("web").args(["--input-type=module", "-e"]);
        let request = node.arg(r#"
            import {start,pack} from './src/lib/cad/mscad/index.ts';
            const id=crypto.randomUUID();
            const part={id,name:'Đế',folder:'',color:'#445566',shape:{kind:'sphere',radius:3},xyz:[0,0,0],yaw:0};
            globalThis.fetch=async (_,init)=>{
                process.stdout.write(Buffer.from(await init.body.arrayBuffer()));
                return new Response();
            };
            const panel={...part,id:crypto.randomUUID(),name:'Panel',
              fits:[{host:id,kind:'opening',feature:2,sketch:crypto.randomUUID(),depth:5}]};
            const solid={
                step:new TextEncoder().encode('ISO-10303-21;').buffer,packet:new Uint32Array([1]).buffer
            };
            await pack(start({name:'A',parts:[part,panel]}),new Map([[id,solid],[panel.id,solid]]));
        "#).output().unwrap();
        assert!(
            request.status.success(),
            "{}",
            String::from_utf8_lossy(&request.stderr)
        );
        let zip = write(&request.stdout).unwrap();
        let mut child = Command::new("node")
            .current_dir("web")
            .args([
                "-e",
                r#"
            const f=require('fflate'), assert=require('node:assert/strict');
            const files=f.unzipSync(require('node:fs').readFileSync(0));
            const [part,panel]=JSON.parse(f.strFromU8(files['manifest.json'])).history.current.parts;
            assert.equal(panel.fits[0].host,part.id);
            assert.equal(panel.fits[0].kind,'opening');
            assert.equal(panel.fits[0].depth,5);
            assert.equal(part.name,'Đế');
            assert.equal(f.strFromU8(files['geometry/'+part.id+'.step']),'ISO-10303-21;');
            assert.equal(files['cache/'+part.id+'.bin'][0],1);
            files['manifest.json']=[files['manifest.json'],{level:0}];
            process.stdout.write(f.zipSync(files,{level:1}));
        "#,
            ])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(&zip).unwrap();
        let legacy = child.wait_with_output().unwrap();
        assert!(legacy.status.success());
        assert_eq!(read(&legacy.stdout).unwrap(), read(&zip).unwrap());
    }

    #[tokio::test]
    async fn mscad_api_round_trip() {
        let manifest=br#"{"format":"mscad","unit":"mm","version":1,"history":{"current":{"parts":[{"id":"12345678-1234-4123-8123-123456789012"}]}}}"#;
        let mut req = Vec::new();
        for item in [manifest.as_slice(), b"", b"ISO-10303-21;", b"\x01\0\0\0"] {
            req.extend((item.len() as u32).to_le_bytes());
            req.extend(item);
        }
        let data = pack(req.clone().into()).await.unwrap();
        assert_eq!(open(data.into()).await.unwrap(), manifest);
        req.pop();
        assert!(pack(req.into()).await.is_err());
        assert!(open(Bytes::from_static(b"bad")).await.is_err());
    }
}

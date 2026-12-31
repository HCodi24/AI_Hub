//! Opt-in 4H probe. No reference geometry is read. Only an explicitly configured
//! loopback vision model receives photos. The default is a deterministic control.
use super::*;
use crate::api::{
    attachments::{encode_base64, upload},
    cad::{project_build, session},
};
use axum::{body::to_bytes, extract::State, Json};
use std::{env, time::Instant};

async fn action(
    state: &AppState,
    chat: &str,
    project: &str,
    rev: &Value,
    mut op: Value,
) -> Result<Value, String> {
    op["chat"] = json!(chat);
    op["project"] = json!(project);
    op["revision"] = rev.clone();
    session::handle(
        State(state.clone()),
        Json(serde_json::from_value(op).unwrap()),
    )
    .await
    .map(|v| v.0)
    .map_err(|e| e.to_string())
}

async fn render(doc: &Value, dir: &Path) -> Result<Value, String> {
    let parts = doc["parts"].as_array().ok_or("missing parts")?;
    let mut input = doc.clone();
    input["cached"] = json!(vec![false; parts.len()]);
    let body = project_build::build(Json(serde_json::from_value(input).unwrap()))
        .await
        .map_err(|e| e.to_string())?;
    let bytes = to_bytes(body, 128 * 1024 * 1024)
        .await
        .map_err(|e| e.to_string())?;
    let mut rest = &bytes[..];
    let mut min = [f64::INFINITY; 3];
    let mut max = [f64::NEG_INFINITY; 3];
    let mut metrics = vec![];
    while !rest.is_empty() {
        let n = u32::from_le_bytes(rest[..4].try_into().unwrap()) as usize;
        let m: Value = serde_json::from_slice(&rest[4..4 + n]).unwrap();
        let len = m["bytes"].as_u64().unwrap() as usize;
        let step = m["stepSize"].as_u64().ok_or_else(|| m.to_string())? as usize;
        rest = &rest[4 + n..];
        fs::write(dir.join(format!("{}.mesh", m["index"])), &rest[step..len]).unwrap();
        rest = &rest[len..];
        for k in 0..3 {
            min[k] = min[k].min(m["bounds"][k].as_f64().unwrap());
            max[k] = max[k].max(m["bounds"][k + 3].as_f64().unwrap());
        }
        metrics.push(m);
    }
    assert_eq!(parts.len(), metrics.len());
    let colors: Vec<_> = parts.iter().map(|p| &p["color"]).collect();
    fs::write(
        dir.join("mesh.json"),
        json!({"min":min,"max":max,"parts":colors}).to_string(),
    )
    .unwrap();
    let status = tokio::process::Command::new("node")
        .arg("scripts/mscad-benchmark-view.mjs")
        .arg(dir)
        .status()
        .await
        .unwrap();
    assert!(status.success());
    Ok(json!({"parts":metrics,"size_mm":[max[0]-min[0],max[1]-min[1],max[2]-min[2]]}))
}

async fn attach(state: &AppState, chat: &str, bytes: &[u8]) -> Value {
    let input =
        serde_json::from_value(json!({"chat_id":chat,"data":encode_base64(bytes)})).unwrap();
    let meta =
        serde_json::to_value(upload(State(state.clone()), Json(input)).await.unwrap().0).unwrap();
    json!({"id":meta["id"],"mime":meta["mime"]})
}

#[tokio::test]
#[ignore = "requires five PNG/JPEGs, SpaceSift, OCCT and web dependencies"]
async fn mscad_4h() {
    let originals = env::var_os("MSCAD_4H_ORIGINALS");
    let preview = originals.is_none();
    let paths: Vec<_> = if let Some(files) = originals {
        env::split_paths(&files).collect()
    } else {
        let images = PathBuf::from(env::var_os("MSCAD_QA_IMAGES").unwrap());
        (1..=5)
            .map(|i| images.join(format!("preview-{i}.png")))
            .collect()
    };
    assert_eq!(paths.len(), 5);
    let photos: Vec<_> = paths
        .iter()
        .map(|p| {
            assert!(matches!(
                p.extension()
                    .unwrap()
                    .to_str()
                    .unwrap()
                    .to_lowercase()
                    .as_str(),
                "jpg" | "jpeg" | "png"
            ));
            let data = fs::read(p).unwrap();
            assert!(data.starts_with(b"\x89PNG\r\n\x1a\n") || data.starts_with(b"\xff\xd8\xff"));
            data
        })
        .collect();
    let hashes: Vec<_> = photos
        .iter()
        .map(|b| format!("{:?}", ring::digest::digest(&ring::digest::SHA256, b)))
        .collect();
    assert_eq!(
        hashes
            .iter()
            .collect::<std::collections::HashSet<_>>()
            .len(),
        5
    );
    let out = PathBuf::from("target/test-reports/mscad-4h").join(id());
    fs::create_dir_all(&out).unwrap();
    let root = env::current_dir().unwrap().join(&out);
    let model = env::var("MSCAD_4H_MODEL").ok();
    let client = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(180))
        .build()
        .unwrap();
    let mut report = json!({"model":model,"scripted":model.is_none(),"preview":preview,"images":hashes,"reference_score":null,"runs":[]});
    eprintln!("4H {}", out.display());
    for arm in ["A", "B", "C", "D"] {
        let chat = id();
        let project = id();
        let token = id();
        let mut cfg = config("openai_compat", vec![]);
        crate::config::register_spacesift(
            &mut cfg.mcp_servers,
            &PathBuf::from(env::var_os("MSCAD_QA_SPACESIFT").unwrap()),
        );
        let state = AppState::new(cfg, root.join("config.json"), root.join("chats"), None, 0);
        let mut files = vec![];
        for photo in &photos {
            files.push(attach(&state, &chat, photo).await);
        }
        let mut doc = json!({"name":"4H","parts":[]});
        let opened = action(
            &state,
            &chat,
            &project,
            &Value::Null,
            json!({"op":"open","history":{"current":doc,"past":[],"future":[]}}),
        )
        .await
        .unwrap();
        let mut rev = opened["revision"].clone();
        let mut frames = vec![];
        let mut feedback = String::new();
        let mut accepted = None;
        for round in 0..=if arm == "D" { 3 } else { 0 } {
            let dir = out.join(format!("{arm}-{round}"));
            fs::create_dir(&dir).unwrap();
            let start = Instant::now();
            let prompt=format!("Propose MutiS CAD commands only. Return a single JSON object with op program, parameters, sketches and parts. Use mm. Primitive shape: box with length,width,height or cylinder with radius,height. Use xyz for placement. Return {{\"op\":\"accept\"}} only on review if correct.\nRequest: Dựng hộp trong 5 ảnh, gồm thân, cửa và các chi tiết quan sát được.\nProject: {doc}{feedback}");
            // The five originals belong to the first turn. Only the render is new.
            let mut req = if round == 0 {
                request(
                    &chat,
                    vec![json!({"role":"user","content":prompt,"attachments":files})],
                )
            } else {
                let mut follow = request(
                    &chat,
                    vec![
                        json!({"role":"user","content":"draw","attachments":&files[..5]}),
                        json!({"role":"assistant","content":format!("CAD_{token}\n{{}}")}),
                        json!({"role":"user","content":prompt,"attachments":&files[5..]}),
                    ],
                );
                follow.cad_turns.push(token.clone());
                follow
            };
            req.cad_mode = Some(if arm == "A" { "off" } else { "auto" }.into());
            let resolved = resolve_request(&state, &mut req).await.unwrap();
            let message = req.messages.last_mut().unwrap();
            inject(&mut message.content, &resolved.space_prompt, &resolved.mcp);
            guide_photos(message);
            let hints = message.content.contains("SpaceSift 2D hints");
            assert_eq!(
                hints,
                arm != "A",
                "{arm} round {round}: missing or unexpected hints"
            );
            assert_eq!(references(message).len(), 5);
            assert_eq!(message.attachments.len(), files.len());
            assert_eq!(message.content.contains("Four views, Z up"), round > 0);
            let mut content = vec![json!({"type":"text","text":message.content})];
            for (i, file) in message.attachments.iter().enumerate() {
                let bytes = fs::read(&file.path).unwrap();
                if i < 5 {
                    assert_eq!(bytes, photos[i]);
                }
                content.push(json!({"type":"image_url","image_url":{"url":format!("data:{};base64,{}",file.mime,encode_base64(&bytes))}}));
            }
            let mut frame = json!({"round":round,"hints":hints,"images":files.len(),"prepare_ms":start.elapsed().as_millis(),"tokens":null});
            let command = if let Some(name) = &model {
                let response=client.post("http://127.0.0.1:1234/v1/chat/completions").json(&json!({"model":name,"temperature":0,"messages":[{"role":"user","content":content}]}))
                    .send().await.unwrap().error_for_status().unwrap().json::<Value>().await.unwrap();
                frame["tokens"] = response["usage"].clone();
                let raw = response["choices"][0]["message"]["content"]
                    .as_str()
                    .unwrap_or("");
                serde_json::from_str(
                    raw.trim()
                        .trim_start_matches("```json")
                        .trim_end_matches("```"),
                )
                .unwrap_or(Value::Null)
            } else {
                match round {
                    0 => {
                        json!({"op":"program","parameters":{"W":240,"D":300,"H":120,"T":5,"B":6},"parts":[{"name":"Tray","openTray":true},{"name":"Post","xyz":[70,90,12],"shape":{"kind":"cylinder","radius":10,"height":45}}]})
                    }
                    1 => {
                        json!({"op":"program","parts":[{"id":doc["parts"][1]["id"],"xyz":[70,90,6]}]})
                    }
                    _ => json!({"op":"accept"}),
                }
            };
            frame["command"] = command.clone();
            frames.push(frame);
            let row = frames.last_mut().unwrap();
            if command["op"] == "accept" && round > 0 {
                row["elapsed_ms"] = json!(start.elapsed().as_millis());
                break;
            }
            let plan = action(
                &state,
                &chat,
                &project,
                &rev,
                json!({"op":"compile","command":command}),
            )
            .await
            .unwrap();
            if !plan["error"].is_null() {
                row["error"] = plan["error"].clone();
                break;
            }
            let candidate = &plan["doc"];
            let measured = match render(candidate, &dir).await {
                Ok(v) => v,
                Err(e) => {
                    row["error"] = json!(e);
                    break;
                }
            };
            row["geometry"] = measured;
            fs::write(dir.join("project.json"), candidate.to_string()).unwrap();
            let checked = matches!(arm, "C" | "D");
            let build_ms = start.elapsed().as_millis();
            let issues =
                project_build::inspect(Json(serde_json::from_value(candidate.clone()).unwrap()))
                    .await
                    .unwrap()
                    .0["issues"]
                    .clone();
            row["issues"] = issues.clone();
            let valid = issues == json!([]);
            row["elapsed_ms"] = json!(if checked {
                start.elapsed().as_millis()
            } else {
                build_ms
            });
            if arm != "D" {
                if !checked || valid {
                    accepted = Some(round);
                }
                break;
            }
            let stage = action(
                &state,
                &chat,
                &project,
                &rev,
                json!({"op":"stage","run":(round>0).then_some(&token),
                "proposal":{"doc":candidate,"focus":plan["focus"],"token":token,"request":"4H",
                "expected":plan["expected"],"expectedPart":plan["expectedPart"]}}),
            )
            .await;
            let stage = match stage {
                Ok(v) => v,
                Err(e) => {
                    row["rejected"] = json!(e);
                    break;
                }
            };
            rev = stage["revision"].clone();
            if valid {
                accepted = Some(round);
            }
            row["elapsed_ms"] = json!(start.elapsed().as_millis());
            let decision = action(
                &state,
                &chat,
                &project,
                &rev,
                json!({"op":"coordinate","token":token,
                "event":{"kind":"picture","attempt":round+1}}),
            )
            .await
            .unwrap();
            if decision["action"] == "stop" {
                break;
            }
            doc = candidate.clone();
            files.truncate(5);
            files.push(attach(&state, &chat, &fs::read(dir.join("views.png")).unwrap()).await);
            feedback=format!("{REVIEW} shows this build. Correct only the failed details using their IDs. Issues: {issues}");
        }
        if model.is_none() {
            assert_eq!(
                accepted,
                match arm {
                    "C" => None,
                    "D" => Some(1),
                    _ => Some(0),
                }
            );
            assert_eq!(frames[0]["issues"][0]["code"], "DETACHED_PART");
        }
        let elapsed_ms:u64=frames.iter().filter_map(|f|f["elapsed_ms"].as_u64()).sum();
        let tokens:Option<u64>=frames.iter().map(|f|f["tokens"]["total_tokens"].as_u64()).sum();
        let final_frame=frames.iter().rev().find(|f|f["geometry"].is_object());
        let valid=final_frame.is_some_and(|f|f["issues"]==json!([]));
        // The scripted tray is a control, not a ground truth for the photographs.
        let error_mm=final_frame.and_then(|f|{
            let size=f["geometry"]["size_mm"].as_array()?;
            let target=if model.is_none(){json!([240,300,120])}else{
                if !f["command"]["expect"]["part"].is_null(){return None}
                f["command"]["expect"]["size"].clone()
            };
            if size.len()!=3 {return None}
            (0..3).map(|i|Some((size[i].as_f64()?-target[i].as_f64()?).abs())).collect::<Option<Vec<_>>>()
        });
        let metrics=json!({"assembly_valid":valid,"absolute_error_mm":error_mm,"review_rounds":frames.len().saturating_sub(1),
            "elapsed_ms":elapsed_ms,"tokens":tokens});
        report["runs"]
            .as_array_mut()
            .unwrap()
            .push(json!({"arm":arm,"accepted":accepted,"frames":frames,"metrics":metrics}));
        let runs=report["runs"].as_array().unwrap();
        report["assembly_pass_rate"]=json!(runs.iter().filter(|r|r["metrics"]["assembly_valid"]==true).count() as f64/runs.len() as f64);
        fs::write(
            out.join("report.json"),
            serde_json::to_vec_pretty(&report).unwrap(),
        )
        .unwrap();
    }
}

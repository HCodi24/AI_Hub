//! Opt-in integration probe. Only the model replies are scripted. Use a fresh
//! target/spacesift-<uuid>/config.json for AI_HUB_CONFIG_PATH, never a user's profile.
use super::*;
use crate::providers::{self, ProviderRequest};
use axum::{routing::post, Json, Router};
use std::time::Duration;
use tokio::{sync::mpsc, time::timeout};
use tokio_util::sync::CancellationToken;

async fn check_tools(server: &McpServerConfig, folder: &str, photo: &str) {
    use providers::{
        agent::AgentTools,
        mcp::{McpClient, McpTools},
    };
    let (events, _output) = mpsc::channel(16);
    let start = || McpTools::start(std::slice::from_ref(server), folder, false, &events);
    let args = json!({"image_id":photo});
    let analyze = "mcp__spacesift__analyze_image";
    let mut tools = start().await;
    assert_eq!(tools.tools.len(), crate::config::SPACE_TOOLS.len());
    let result = tools.call(analyze, args.clone()).await.unwrap();
    let initial: Value = serde_json::from_str(&result).unwrap();
    let analysis = initial["analysis_id"].as_str().unwrap();
    assert_eq!(initial["cached"], false);
    let repeat: Value =
        serde_json::from_str(&tools.call(analyze, args.clone()).await.unwrap()).unwrap();
    assert_eq!(repeat["cached"], true);
    assert_eq!(repeat["analysis_id"], analysis);
    let a = [0.38, 0.24, 0.41, 0.28];
    let b = [0.49, 0.58, 0.53, 0.60];
    let region = json!({"analysis_id":analysis,"box":a});
    let detail = tools
        .call("mcp__spacesift__inspect_region", region.clone())
        .await
        .unwrap();
    assert!(!detail.starts_with("error:") && tools.take_images().len() == 1);
    let result = tools
        .call(
            "mcp__spacesift__compare_regions",
            json!({"analysis_id":analysis,"a":a,"b":b}),
        )
        .await
        .unwrap();
    assert_eq!(
        serde_json::from_str::<Value>(&result).unwrap()["closer"],
        "b"
    );
    drop(tools);

    let mut fresh = start().await;
    assert!(fresh
        .call("mcp__spacesift__inspect_region", region)
        .await
        .unwrap()
        .starts_with("error:"));
    let mut agent = AgentTools::new(
        folder.into(),
        crate::chat::Permission::Read,
        100,
        false,
        fresh,
    );
    let cancel = CancellationToken::new();
    let stop = async {
        tokio::time::sleep(Duration::from_millis(20)).await;
        cancel.cancel();
    };
    let (reply, ()) = tokio::join!(agent.execute(analyze, args.clone(), &events, &cancel), stop);
    assert_eq!(reply, "error: Đã dừng");
    drop(agent);

    let mut client = McpClient::start(server, folder).await.unwrap();
    let err = client
        .call_with_timeout("analyze_image", args, Duration::from_millis(10))
        .await
        .unwrap_err();
    assert!(err.to_string().contains("chạy quá"));
    eprintln!(
        "MCP read-only tools={} cached=true crop=1 closer=b stale_id=rejected cancel=ok timeout=ok", crate::config::SPACE_TOOLS.len()
    );
}

fn sse(item: Value) -> String {
    format!("data: {item}\n\n")
}

// The two transports use Chat Completions and Responses respectively.
fn reply(cli: bool, call: bool, image: &str, tools: &Value) -> String {
    let name = "mcp__spacesift__analyze_image";
    let arguments = json!({"image_id":image}).to_string();
    if !cli {
        let delta = if call {
            json!({"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":name,"arguments":arguments}}]})
        } else {
            json!({"content":"probe-ok"})
        };
        let finish = if call { "tool_calls" } else { "stop" };
        return sse(json!({"choices":[{"index":0,"delta":delta,"finish_reason":finish}]}))
            + "data: [DONE]\n\n";
    }
    let item = if call {
        let mut item = json!({"type":"function_call","id":"fc_1","call_id":"call_1","name":name,"arguments":arguments,"status":"completed"});
        for tool in tools.as_array().unwrap() {
            if !tool.to_string().contains("spacesift") {
                continue;
            }
            eprintln!("CLI tool type={} name={}", tool["type"], tool["name"]);
            if tool["type"] == "namespace" {
                item["namespace"] = tool["name"].clone();
                item["name"] = json!("analyze_image");
            } else if tool["name"]
                .as_str()
                .is_some_and(|s| s.ends_with("analyze_image"))
            {
                item["name"] = tool["name"].clone();
            }
        }
        item
    } else {
        json!({"type":"message","id":"msg_1","role":"assistant","status":"completed","content":[{"type":"output_text","text":"probe-ok","annotations":[]}]})
    };
    let rid = if call { "resp_1" } else { "resp_2" };
    sse(json!({"type":"response.created","response":{"id":rid,"status":"in_progress","output":[]}}))
        + &sse(json!({"type":"response.output_item.done","output_index":0,"item":item}))
        + &sse(
            json!({"type":"response.completed","response":{"id":rid,"status":"completed","output":[item]}}),
        )
}

#[tokio::test]
#[ignore = "requires SPACESIFT_HOME, isolated AI_HUB_CONFIG_PATH and local Codex CLI"]
async fn spacesift_local_providers() {
    let checkout = PathBuf::from(std::env::var_os("SPACESIFT_HOME").unwrap());
    let cfg = PathBuf::from(std::env::var_os("AI_HUB_CONFIG_PATH").unwrap());
    let root = cfg.parent().unwrap();
    assert_eq!(
        root.parent().unwrap(),
        std::env::current_dir().unwrap().join("target")
    );
    assert!(root
        .file_name()
        .unwrap()
        .to_string_lossy()
        .starts_with("spacesift-"));
    fs::create_dir(root).unwrap();
    let photo = fs::read(checkout.join("eval/images/14919.jpg")).unwrap();
    let config = crate::config::load_or_seed(&cfg).unwrap();
    let space = config
        .mcp_servers
        .iter()
        .find(|s| s.name == SPACE_SERVER)
        .unwrap();
    let (chat, image) = (id(), id());
    attach(root, &chat, &image, &photo);
    for kind in ["openai_compat", "codex_cli"] {
        for fallback in [false, true] {
            let cli = kind == "codex_cli";
            let mut server = space.clone();
            if fallback {
                server.args[2] = root.join("missing.onnx").to_string_lossy().into_owned();
            }
            let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
            let base = format!("http://{}", listener.local_addr().unwrap());
            let mut config = super::config(kind, vec![server]);
            config.providers[0].base_url = base.clone();
            config.providers[0].api_key = "local-test-only".into();
            if cli {
                let home = root.join("codex/probe");
                fs::create_dir_all(&home).unwrap();
                fs::write(
                    home.join("auth.json"),
                    r#"{"OPENAI_API_KEY":"local-test-only"}"#,
                )
                .unwrap();
                fs::write(home.join("config.toml"), format!(
                    "model_provider = \"probe\"\n[model_providers.probe]\nname = \"probe\"\nbase_url = \"{base}\"\nwire_api = \"responses\"\nrequires_openai_auth = true\n"
                )).unwrap();
            }
            let state = AppState::new(config, cfg.clone(), root.join("chats"), None, 0);
            let mut req = request(&chat, vec![message(&[&image])]);
            let run = resolve_request(&state, &mut req).await.unwrap();
            assert_eq!(run.mcp.is_empty(), fallback);
            if !cli && !fallback {
                check_tools(&run.mcp[0], &run.folder, &image).await;
                let mut auto = request(&chat, vec![message(&[&image])]);
                auto.cad_space = Some("auto".into());
                let result = resolve_request(&state, &mut auto).await.unwrap();
                assert!(result.mcp.is_empty());
                assert!(result.space_prompt.contains("\"near\":[["), "{}", result.space_prompt);
                assert!(!result.space_prompt.contains("analysis_id"));
                // An invalid working directory makes a second process impossible.
                let bad = root.join("absent").to_string_lossy().into_owned();
                assert_eq!(preflight(&run.mcp[0], &chat, &bad).await, result.space_prompt);
                assert!(preflight(&run.mcp[0], &id(), &bad).await.contains("unavailable"));
            }
            req.messages[0].content = "Propose MutiS CAD commands only. Do not run tools or edit files. CAD_probe\nRequest: draw the chair".into();
            inject(&mut req.messages[0].content, &run.space_prompt, &run.mcp);
            let input = ProviderRequest {
                provider: run.provider_config,
                model: req.model,
                folder: run.folder,
                permission: req.permission,
                effort: run.effort,
                messages: req.messages,
                system_rules: Vec::new(),
                session_id: None,
                mutis: Default::default(),
                mcp: run.mcp,
                write_scope: vec![],
                checker_session_id: None,
            };
            let provider = providers::for_kind(&input.provider.kind).unwrap();
            let (tx, mut bodies) = mpsc::channel(8);
            let photo_id = image.clone();
            let route = if cli {
                "/responses"
            } else {
                "/chat/completions"
            };
            let app = Router::new().route(
                route,
                post(move |Json(body): Json<Value>| {
                    let tx = tx.clone();
                    let image = photo_id.clone();
                    async move {
                        let first = tx.capacity() == 8;
                        let response = reply(cli, first && !fallback, &image, &body["tools"]);
                        tx.send(body).await.unwrap();
                        ([("content-type", "text/event-stream")], response)
                    }
                }),
            );
            let service = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
            let (events, mut output) = mpsc::channel(128);
            let result = timeout(
                Duration::from_secs(45),
                provider.run(input, events, CancellationToken::new()),
            )
            .await;
            service.abort();
            eprintln!("{kind} fallback={fallback} requests={}", bodies.len());
            result.unwrap().unwrap();
            let first = bodies.try_recv().unwrap();
            assert!(
                first.to_string().contains("data:image/"),
                "original image missing"
            );
            assert_eq!(first["tools"].to_string().contains("spacesift"), !fallback);
            assert_eq!(
                first
                    .to_string()
                    .contains("Study the original first"),
                !fallback
            );
            assert!(first.to_string().contains("CAD_probe"));
            if !fallback {
                let second = bodies.try_recv().unwrap().to_string();
                assert!(
                    second.contains("relative_inverse") && second.contains("analysis_id"),
                    "missing real depth"
                );
            }
            let mut logged = false;
            let mut answered = false;
            while let Ok(event) = output.try_recv() {
                let text = event.data["text"].as_str().unwrap_or_default();
                if event.name == "log" && text.contains("MCP spacesift") {
                    assert_eq!(text, "MCP spacesift › analyze_image");
                    logged = true;
                }
                answered |= event.name == "delta" && text.contains("probe-ok");
            }
            assert_eq!(logged, !fallback);
            assert!(answered);
            eprintln!(
                "{kind} original=true depth={} tool_log={logged} answer={answered}",
                !fallback
            );
        }
    }
    fs::remove_dir_all(root).unwrap();
}

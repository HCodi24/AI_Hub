//! Resolve assembly dependencies before asking OCCT to build any solids.
use axum::{http::StatusCode, Json};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub(crate) struct Part {
    pub(super) id: String,
    pub(super) parent: Option<String>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Plan {
    pub(super) order: Vec<usize>,
    pub(super) parents: Vec<Option<usize>>,
    pub(super) cycles: Vec<Vec<usize>>,
    pub(super) missing: Vec<usize>,
}

pub(crate) async fn plan(Json(parts): Json<Vec<Part>>) -> Result<Json<Plan>, StatusCode> {
    let ids: HashMap<_, _> = parts
        .iter()
        .enumerate()
        .map(|(i, p)| (p.id.as_str(), i))
        .collect();
    if parts.len() > 100 || ids.len() != parts.len() || ids.contains_key("") {
        return Err(StatusCode::UNPROCESSABLE_ENTITY);
    }
    let mut result = Plan {
        order: vec![],
        parents: vec![],
        cycles: vec![],
        missing: vec![],
    };
    let mut done = vec![false; parts.len()];
    for (i, p) in parts.iter().enumerate() {
        let parent = p.parent.as_deref().and_then(|id| ids.get(id)).copied();
        if p.parent.is_some() && parent.is_none() {
            result.missing.push(i);
            done[i] = true;
        }
        result.parents.push(parent);
    }
    for i in 0..parts.len() {
        let mut path = Vec::new();
        let mut cursor = Some(i);
        while let Some(k) = cursor {
            if let Some(start) = path.iter().position(|&v| v == k) {
                result.cycles.push(path.split_off(start));
                break;
            }
            if done[k] {
                break;
            }
            done[k] = true;
            path.push(k);
            cursor = result.parents[k];
        }
        result.order.extend(path.into_iter().rev());
    }
    Ok(Json(result))
}

#[cfg(test)]
mod tests {
    use super::*;
    // Exercise the actual web client against this build, without switching the desktop session.
    #[cfg(feature = "native-step")]
    #[tokio::test]
    #[ignore = "requires Node 24 and web dependencies"]
    async fn web_client_native() {
        use crate::api::cad::{dimensions, mscad, native_step};
        use axum::{extract::DefaultBodyLimit, routing::post, Router};
        let app = Router::new()
            .route("/test/compile",post(super::super::session::test_compile))
            .route("/api/cad/sketch/solve",post(super::super::solve_sketch))
            .route("/api/cad/assembly",post(super::super::project_build::inspect))
            .route("/api/cad/collisions",post(super::super::project_build::collisions))
            .route("/api/cad/drawing",post(super::super::drawing::draw))
            .route("/api/cad/drawing/pdf",post(super::super::drawing::pdf))
            .route("/api/cad/drawing/dxf",post(super::super::drawing::dxf))
            .route("/api/cad/export-step",post(super::super::step_export::export))
            .route("/api/cad/build-project",post(super::super::project_build::build))
            .route("/api/cad/build-plan", post(plan))
            .route("/api/cad/primitive", post(native_step::create))
            .route("/api/cad/preview-step", post(native_step::preview_step))
            .route("/api/cad/dimensions", post(dimensions::check))
            .route("/api/cad/mscad/pack", post(mscad::pack))
            .route("/api/cad/mscad/open", post(mscad::open))
            .route("/api/step-engine", post(native_step::parse))
            .layer(DefaultBodyLimit::max(128 * 1024 * 1024));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let address = listener.local_addr().unwrap();
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let output = tokio::process::Command::new("node")
            .current_dir(concat!(env!("CARGO_MANIFEST_DIR"), "/web"))
            .env("MUTIS_CAD_TEST_URL", format!("http://{address}"))
            .env("MSCAD_LOCAL", "1")
            .args([
                "--test",
                "--test-concurrency=1",
                "scripts/test-cad-backend.mjs",
                "scripts/test-cad-exports.mjs",
                "scripts/test-mscad.mjs",
                "scripts/test-crab-box.mjs",
                "scripts/test-cad-program.mjs",
                "scripts/test-cad-trace.mjs",
            ])
            .kill_on_drop(true)
            .output()
            .await
            .unwrap();
        server.abort();
        println!("{}", String::from_utf8_lossy(&output.stdout));
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    #[tokio::test]
    async fn isolate_cycles_missing_parents_and_shared_dependencies() {
        let parts = [
            ("clip", "rim"),
            ("tray", ""),
            ("rim", "tray"),
            ("other", "rim"),
            ("child", "a"),
            ("a", "b"),
            ("b", "a"),
            ("bad", "gone"),
            ("ok", ""),
        ];
        let p = plan(Json(
            parts
                .iter()
                .map(|(id, parent)| Part {
                    id: id.to_string(),
                    parent: (!parent.is_empty()).then(|| parent.to_string()),
                })
                .collect(),
        ))
        .await
        .unwrap()
        .0;
        assert_eq!(p.order, [1, 2, 0, 3, 4, 8]);
        assert_eq!(p.cycles, vec![vec![5, 6]]);
        assert_eq!(p.missing, [7]);
        assert_eq!(p.parents[4], Some(5));
    }
}

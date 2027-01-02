mod compiler;
#[cfg(all(test,feature="native-step"))]
pub(super) async fn test_compile(Json(input): Json<Value>) -> Json<Value> {
    Json(compiler::compile(&input["doc"], &input["command"], None)
        .unwrap_or_else(|error| serde_json::json!({"error":error.to_string()})))
}
mod coordinator;
pub(super) mod expression;
mod trace;
#[cfg(test)]
mod tests;
use super::{AppState, Json, State, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;
mod actions;
mod intent;
mod storage;
#[cfg(feature="native-step")]
mod split_colors;
#[cfg(feature="native-step")]
mod split_joint;

use intent::{intent, refers_to_drawing};
use storage::transact;

type Result<T> = std::result::Result<T, StatusCode>;
const BAD: StatusCode = StatusCode::UNPROCESSABLE_ENTITY;
const STALE: StatusCode = StatusCode::CONFLICT;
const IO: StatusCode = StatusCode::INTERNAL_SERVER_ERROR;

#[derive(Serialize, Deserialize)]
pub(crate) struct History {
    past: Vec<Value>,
    current: Value,
    future: Vec<Value>,
}
impl History {
    fn commit(&mut self, doc: Value) {
        self.past.push(std::mem::replace(&mut self.current, doc));
        if self.past.len() > 20 {
            self.past.remove(0);
        }
        self.future.clear();
    }
    fn step(&mut self, redo: bool) -> Result<()> {
        if redo {
            if self.future.is_empty() {
                return Err(STALE);
            }
            let rest = self.future.split_off(1);
            let next = self.future.remove(0);
            self.commit(next);
            self.future = rest;
        } else {
            let prev = self.past.pop().ok_or(STALE)?;
            self.future
                .insert(0, std::mem::replace(&mut self.current, prev));
            self.future.truncate(20);
        }
        Ok(())
    }
}
#[derive(Serialize, Deserialize)]
pub(crate) struct Proposal {
    token: Uuid,
    doc: Value,
    focus: Uuid,
    request: String,
    #[serde(default)]
    incomplete: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    expected: Option<[f64; 3]>,
    #[serde(default, rename = "expectedPart", skip_serializing_if = "Option::is_none")]
    expected_part: Option<Uuid>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    past: Vec<Value>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    future: Vec<Value>,
}
#[derive(Serialize, Deserialize)]
pub(crate) struct Session {
    revision: Uuid,
    history: History,
    selected: Option<Uuid>,
    face: Option<String>,
    pending: Option<Proposal>,
    applied: bool,
    #[serde(default)]
    last_request: Option<String>,
    #[serde(default)]
    repairs: std::collections::HashMap<Uuid, u8>,
    #[serde(default, skip_serializing_if = "std::collections::HashMap::is_empty")]
    reviews: std::collections::HashMap<Uuid, coordinator::Review>,
}
#[derive(Deserialize)]
pub(crate) struct JointPick { part: Uuid, point: [f64; 3] }
#[derive(Deserialize)]
#[serde(tag = "op", rename_all = "lowercase")]
pub(crate) enum Action {
    SplitColors,
    SplitJoint { picks: Vec<JointPick> },
    Coordinate { token: Uuid, event: coordinator::Event },
    Trace {
        token: Uuid,
        attempt: u8,
        frame: Value,
    },
    Repair {
        token: Uuid,
        attempt: u8,
    },
    Compile {
        #[serde(default, rename="outlinePatches")]
        outline_patches: Vec<Value>,
        token: Option<Uuid>,
        command: Value,
        selected: Option<Uuid>,
    },
    Intent {
        text: String,
        face: bool,
    },
    Open {
        history: History,
    },
    Delete,
    Select {
        selected: Option<Uuid>,
        face: Option<String>,
    },
    Stage {
        proposal: Proposal,
        run: Option<Uuid>,
    },
    Apply {
        token: Uuid,
        run: Option<Uuid>,
        #[serde(default)]
        finish: bool,
    },
    #[serde(skip)]
    Inspect { token: Uuid, run: Option<Uuid>, finish: bool },
    #[serde(skip)]
    PictureBase { run: Uuid },
    Cancel,
    Change {
        doc: Value,
        selected: Option<Uuid>,
    },
    Undo {
        #[serde(default, rename = "chatUndo")]
        chat: bool,
    },
    Redo,
}
#[derive(Deserialize)]
pub(crate) struct Input {
    chat: Option<Uuid>,
    project: Uuid,
    revision: Option<Uuid>,
    #[serde(flatten)]
    action: Action,
}

fn validate(doc: &Value) -> Result<()> {
    if !doc["name"]
        .as_str()
        .is_some_and(|s| !s.is_empty() && s.chars().count() <= 80)
    {
        return Err(BAD);
    }
    for key in ["parts", "sketches"] {
        if key == "sketches" && doc.get(key).is_none() {
            continue;
        }
        let items = doc[key].as_array().ok_or(BAD)?;
        let mut ids = std::collections::HashSet::new();
        if items.len() > 100 {
            return Err(BAD);
        }
        for item in items {
            if !ids.insert(Uuid::parse_str(item["id"].as_str().ok_or(BAD)?).map_err(|_| BAD)?) {
                return Err(BAD);
            }
            if key == "parts"
                && (!item["name"].is_string()
                    || !item["xyz"]
                        .as_array()
                        .is_some_and(|a| a.len() == 3 && a.iter().all(Value::is_number))
                    || item["features"].as_array().is_some_and(|a| a.len() > 32))
            {
                return Err(BAD);
            }
        }
    }
    Ok(())
}
fn contains(doc: &Value, id: Uuid) -> bool {
    let id = id.to_string();
    doc["parts"]
        .as_array()
        .is_some_and(|a| a.iter().any(|p| p["id"] == id))
}

pub(crate) async fn handle(
    State(state): State<AppState>,
    Json(input): Json<Input>,
) -> Result<Json<Value>> {
    #[cfg(feature="native-step")]
    if matches!(input.action, Action::SplitColors | Action::SplitJoint { .. }) {
        let root = crate::core::paths::data_dir(&state.config_path).map_err(|_| IO)?;
        return split_colors::save(root, input).await;
    }
    if let Action::Intent { text, face } = &input.action {
        if input.revision.is_none() || intent(text, *face) == "chat" {
            return Ok(Json(json!({"action":intent(text,*face)})));
        }
    }
    let root = crate::core::paths::data_dir(&state.config_path).map_err(|_| IO)?;
    // A visual correction must earn the checkpoint before replacing it.
    if let Action::Stage { proposal, run: Some(run) } = &input.action {
        let read = Input { project: input.project, chat: input.chat, revision: input.revision,
            action: Action::PictureBase { run: *run } };
        let dir = root.clone();
        let old = tokio::task::spawn_blocking(move || transact(&dir, read)).await.map_err(|_| IO)??;
        if !old.is_null() {
            if proposal.token != *run || proposal.incomplete || proposal.doc == old["doc"] {
                return Err(BAD);
            }
            validate(&proposal.doc)?;
            let mut next = serde_json::to_value(proposal).map_err(|_| IO)?;
            if !old["expected"].is_null() {
                next["expected"] = old["expected"].clone();
                next["expectedPart"] = old["expectedPart"].clone();
            }
            let quality = super::project_build::verify(&next).await?;
            match super::project_build::verify(&old).await {
                Ok(base) if !quality.preserves(&base) => return Err(BAD),
                Err(status) if status!=BAD => return Err(status),
                _=>{}
            }
        }
    }
    // Read the persisted proposal, release the file lock for OCCT, then compare
    // the revision and cancellation state again in the committing transaction.
    if let Action::Apply { token, run, finish } = &input.action {
        let read = Input { project: input.project, chat: input.chat, revision: input.revision,
            action: Action::Inspect { token: *token, run: *run, finish: *finish } };
        let dir = root.clone();
        let proposal = tokio::task::spawn_blocking(move || transact(&dir, read)).await.map_err(|_| IO)??;
        if cfg!(feature="native-step") || *finish || !proposal["expected"].is_null() {
            super::project_build::verify(&proposal).await?;
        }
    }
    let mut result = tokio::task::spawn_blocking(move || transact(&root, input))
        .await.map_err(|_| IO)??;
    if let Some(check) = result.as_object_mut().and_then(|o| o.remove("_outline")) {
        let (old,target,count): (Value,Value,u8) = serde_json::from_value(check).map_err(|_| IO)?;
        match super::project_build::silhouette::compare(&old,&result["doc"],target,count).await {
            Ok(score) => result["outlineScore"] = score,
            Err(e) => return Ok(Json(json!({"error":format!("Giữ bản cũ vì chưa xác nhận được đường bao tốt hơn. {e}")}))),
        }
    }
    Ok(Json(result))
}

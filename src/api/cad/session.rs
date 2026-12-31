mod compiler;
mod coordinator;
mod expression;
mod trace;
#[cfg(test)]
mod tests;
use super::{AppState, Json, State, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use uuid::Uuid;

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
#[serde(tag = "op", rename_all = "lowercase")]
pub(crate) enum Action {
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
fn has_dimension(s: &str) -> bool {
    s.split_whitespace().any(|word| {
        ["mm", "cm"].iter().any(|unit| {
            word.strip_suffix(unit).is_some_and(|n| n.parse::<f64>().is_ok())
        })
    })
}

fn intent(text: &str, face: bool) -> &'static str {
    let s = crate::features::addons::cad::normalize(text);
    let has = |terms: &str| {
        terms
            .split('|')
            .any(|term| s.contains(&format!(" {term} ")))
    };
    if text.starts_with('/') || has("soma|solidcraft|code|website|font|css|giao dien|thanh cong cu|toolbar|sidebar|menu|hop thoai|icon|frontend|backend|ma nguon|nut luu|nut xoa|nut hoan tac|nut lam lai|cum nut|ui|ux") {
        return "chat";
    }
    if !face && has("model ai|mo hinh ai|mo hinh ngon ngu|ai model|language model")
        && !has("cad|3d|ban ve|dang ve") {
        return "chat";
    }
    if !face
        && has("ban ve moi|ban ve rieng|ban ve khac|mo hinh moi|mo hinh rieng|mo hinh khac|model moi|model rieng|du an moi|tab moi|ve rieng|ve moi|ve lai tu dau|new drawing|new model|separate model|separate drawing|start from scratch")
        && !has("khong tao|khong can tao|khong muon tao|khong ve|khong mo|dung tao|dung ve|dung mo|do not|don t")
    {
        return "new";
    }
    if text.contains('?') {
        return "context";
    }
    if has("ve them|ve tiep|thiet ke them|lap them|gan them")
        || (has("vua du|vua khit|om sat|thu gon|gon lai")
            && has("hinh tron|phan tron|den|hop|duong kinh|khe ho|chi tiet|mo hinh|ban ve"))
        || (has("thiet ke|ve|them|lap|gan|lam|tao|sua|dung|tich hop|bo sung|phat trien")
            && (face || has("phan nay|phan tron nay|hinh tron nay|chi tiet nay|hien co|dang mo|dang ve|vua ve|co san|bao quanh|xung quanh|model nay|mo hinh nay")))
    {
        return "edit";
    }
    let words = s.trim();
    let words = ["ok ", "oke ", "okay ", "dong y "]
        .iter()
        .find_map(|lead| words.strip_prefix(lead))
        .unwrap_or(words);
    match words.strip_suffix(" di").unwrap_or(words) {
        "bo de xuat" | "huy de xuat" => return "cancel",
        _ => {}
    }
    match words {
        "hoan tac" | "hoan tac cad" | "undo" => return "undo",
        "lam lai cad" | "redo" => return "redo",
        "lam tiep" | "tiep tuc" | "ve tiep" | "sua lai" | "lam lai" => return "edit",
        _ => {}
    }
    if ["", " di", " luon", " de xuat", " ban ve"]
        .iter()
        .any(|suffix| {
            matches!(
                words.strip_suffix(suffix),
                Some(
                    "thuc hien"
                        | "ap dung"
                        | "lam"
                        | "dong y"
                        | "xac nhan"
                        | "ok"
                        | "oke"
                        | "apply"
                        | "go ahead"
                )
            )
        })
    {
        return "confirm";
    }
    if has("duc|khoan|cat|bo|vat|tang|giam|doi|sua|them|bot|xoa|xoay|di chuyen|keo dai|thu nho|phong to|lam day|lam mong|resize")
        && (face || has("mm|cm|do|lo|mat|canh|goc|mau|chieu|duong kinh|ban kinh|do day|chi tiet|thanh ly|chan ban|kich thuoc|khoi|tam nay")
        || has_dimension(words)){
        return "edit"
    }
    "context"
}

// An open tab alone is not a reference to its geometry.
fn refers_to_drawing(text: &str, doc: &Value, pending: bool) -> bool {
    let s = crate::features::addons::cad::normalize(text);
    let terms = "cad|mscad|step|stp|stl|ban ve|mo hinh|3d|chi tiet|cum lap|lap rap|phac thao|kich thuoc|chieu cao|chieu dai|chieu rong|do day|duong kinh|ban kinh|the tich|khoi luong|bo tron|bo goc|bo canh|vat canh|duc lo|khoan lo|khac logo|dun|mat cat|mat nay|canh nay|khoi nay|tam nay|than ly|cai ly|xuat file|sketch|fillet|chamfer|extrude|assembly|mm|cm";
    if pending && "de xuat|ve cho toi|no|hinh nay|nhu anh|tai sao|vi sao|sua di|chua duoc|xep gan"
        .split('|').any(|term| s.contains(&format!(" {term} "))) {
        return true;
    }
    let named = |name: &Value| {
        name.as_str().is_some_and(|name| {
            let key = crate::features::addons::cad::normalize(name);
            !key.trim().is_empty() && s.contains(&format!(" {} ", key.trim()))
        })
    };
    let drawing = "dang ve|dang dung hinh|vua ve|da ve gi|model nay|model hien tai|model 3d|mau nay co hinh dang|hinh dang cua mau|hinh khoi nay|phan tron nay|hinh tron nay|what am i drawing|current drawing|3d model";
    has_dimension(&s)
        || drawing.split('|').any(|term| s.contains(&format!(" {term} ")))
        || terms.split('|').any(|term| s.contains(&format!(" {term} ")))
        || named(&doc["name"])
        || ["parts", "sketches"].iter().any(|key| {
            doc[*key].as_array().into_iter().flatten().any(|item| {
                named(&item["name"]) || item["id"].as_str().is_some_and(|id| text.contains(id))
            })
        })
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
impl Session {
    // A partial build can be edited and reopened without advancing the saved drawing.
    fn edit_history(&mut self, edit: impl FnOnce(&mut History) -> Result<()>) -> Result<()> {
        let Some(p) = &mut self.pending else { return edit(&mut self.history) };
        if !p.incomplete {
            return Err(STALE);
        }
        let mut draft = History {
            current: p.doc.take(),
            past: std::mem::take(&mut p.past),
            future: std::mem::take(&mut p.future),
        };
        let result = edit(&mut draft);
        p.doc = draft.current;
        p.past = draft.past;
        p.future = draft.future;
        result
    }

    fn mutate(&mut self, action: Action) -> Result<()> {
        match action {
            // Reserve before sending. A reconnect or a concurrent tab cannot reuse a turn.
            Action::Repair { token, attempt } => {
                let used = self.repairs.get(&token).copied().unwrap_or(0);
                if self.reviews.contains_key(&token) || !(1..=coordinator::MAX_REPAIRS).contains(&attempt) || used != attempt - 1 {
                    return Err(STALE);
                }
                self.repairs.insert(token, attempt);
                return Ok(()); // No geometry or selection change.
            }
            Action::Stage { mut proposal, run } => {
                self.check_run(run)?;
                validate(&proposal.doc)?;
                let prior=self.pending.as_ref().map_or(&self.history.current, |p| &p.doc);
                if run.is_some() && prior.get("dimensionTarget").is_some() &&
                    prior["dimensionTarget"]!=proposal.doc["dimensionTarget"] {
                    return Err(BAD);
                }
                for body in prior["parts"].as_array().ok_or(BAD)? {
                    if let Some(locks)=body.get("profileLocks") {
                        if !proposal.doc["parts"].as_array().ok_or(BAD)?.iter()
                            .any(|p|p["id"]==body["id"] && p.get("profileLocks")==Some(locks)){
                            return Err(BAD);
                        }
                    }
                }
                if let Some(old) = self.pending.as_ref().filter(|p| p.token == proposal.token && p.expected.is_some()) {
                    proposal.expected = old.expected;
                    proposal.expected_part = old.expected_part;
                }
                if proposal.expected.is_some_and(|size| size.iter().any(|v| !v.is_finite() || *v <= 0.))
                    || proposal.expected_part.is_some_and(|id| proposal.expected.is_none() || !contains(&proposal.doc, id)) {
                    return Err(BAD);
                }
                if !contains(&proposal.doc, proposal.focus) || proposal.request.len() > 192000
                    || !proposal.past.is_empty() || !proposal.future.is_empty() {
                    return Err(BAD);
                }
                if proposal.incomplete {
                    self.selected = Some(proposal.focus);
                    self.face = None;
                }
                self.pending = Some(proposal);
            }
            Action::Cancel => {
                self.pending = None;
                self.face = None;
                self.selected = self
                    .selected
                    .filter(|id| contains(&self.history.current, *id));
            }
            Action::Select { selected, face } => {
                if selected.is_some_and(|id| {
                    !contains(
                        self.pending
                            .as_ref()
                            .map_or(&self.history.current, |p| &p.doc),
                        id,
                    )
                }) || face.as_ref().is_some_and(|s| s.len() > 48000)
                {
                    return Err(BAD);
                }
                self.selected = selected;
                self.face = face;
            }
            Action::Apply { token, run, finish, .. } => {
                self.check_run(run)?;
                let p = self
                    .pending
                    .take()
                    .filter(|p| p.token == token && p.incomplete == finish)
                    .ok_or(STALE)?;
                self.last_request = Some(p.request);
                self.selected = if finish {
                    self.selected.filter(|id| contains(&p.doc,*id))
                        .or_else(|| contains(&p.doc,p.focus).then_some(p.focus))
                } else { Some(p.focus) };
                self.history.commit(p.doc);
                self.face = None;
                self.applied = true;
            }
            Action::Change { mut doc, selected } => {
                validate(&doc)?;
                if selected.is_some_and(|id| !contains(&doc, id)) {
                    return Err(BAD);
                }
                self.edit_history(|history| {
                    compiler::rebind(&history.current,&mut doc).map_err(|_|BAD)?;
                    history.commit(doc);
                    Ok(())
                })?;
                self.selected = selected;
                self.face = None;
                if self.pending.is_none() {
                    self.last_request = None;
                    self.applied = false;
                }
            }
            Action::Undo { .. } | Action::Redo => {
                if self.pending.is_none() && matches!(action, Action::Undo { chat: true }) && !self.applied
                {
                    return Err(STALE);
                }
                self.edit_history(|history| history.step(matches!(action, Action::Redo)))?;
                self.face = None;
                self.selected = None;
                if self.pending.is_none() {
                    self.last_request = None;
                    self.applied = false;
                }
            }
            _ => return Err(BAD),
        }
        self.revision = Uuid::new_v4();
        Ok(())
    }
}

// A gallery project can be opened in several chats and in the standalone viewer.
// Keep only its UUID so a delayed open or replay cannot recreate a deleted session.
fn visit_sessions(sessions: &std::path::Path, mut visit: impl FnMut(&std::path::Path) -> Result<()>) -> Result<()> {
    use std::fs;
    for entry in fs::read_dir(sessions).map_err(|_| IO)? {
        let entry = entry.map_err(|_| IO)?;
        let name = entry.file_name();
        let Some(name) = name.to_str() else { continue };
        if name != "local" && Uuid::parse_str(name).is_err() {
            continue;
        }
        let metadata = fs::symlink_metadata(entry.path()).map_err(|_| IO)?;
        if !metadata.is_dir() || metadata.is_symlink() {
            continue;
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & 0x400 != 0 {
                continue;
            }
        }
        visit(&entry.path())?;
    }
    Ok(())
}

fn delete_project(sessions: &std::path::Path, project: Uuid) -> Result<()> {
    use std::io::ErrorKind;
    visit_sessions(sessions, |dir| {
        for file in [dir.join(format!("{project}.json")), dir.join(format!("{project}.trace.json")), dir.join(format!("{project}.photos"))] {
            match std::fs::remove_file(file) {
                Ok(()) => {}
                Err(e) if e.kind() == ErrorKind::NotFound => {}
                Err(_) => return Err(IO),
            }
        }
        Ok(())
    })
}

fn transact(root: &std::path::Path, input: Input) -> Result<Value> {
    // Serialize read/compare/replace, including two tabs submitting the same revision.
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let _guard = LOCK.lock().map_err(|_| IO)?;
    let sessions = root.join("cad-sessions");
    if matches!(input.action, Action::Open { .. }) {
        trace::sweep(&sessions);
    }
    let marker = sessions.join("deleted").join(input.project.to_string());
    let deleting = matches!(input.action, Action::Delete);
    let marked = marker.try_exists().map_err(|_| IO)?;
    if deleting || marked {
        if !marked {
            std::fs::create_dir_all(sessions.join("deleted")).map_err(|_| IO)?;
            crate::core::fs::write_atomic(&marker, b"", true).map_err(|_| IO)?;
        }
        // A previous deletion may have been interrupted. Only signal Gone after cleanup succeeds.
        delete_project(&sessions, input.project)?;
        return if deleting { Ok(json!({"deleted":true})) } else { Err(StatusCode::GONE) };
    }
    let dir = sessions.join(
        input
            .chat
            .map_or_else(|| "local".into(), |id| id.to_string()),
    );
    let path = dir.join(format!("{}.json", input.project));
    let existing = match std::fs::read(&path) {
        Ok(data) => Some(serde_json::from_slice::<Session>(&data).map_err(|_| IO)?),
        // An unsent chat acquires its UUID on the first message. Adopt that
        // draft only with its exact revision, never on an unrelated open.
        Err(e)
            if e.kind() == std::io::ErrorKind::NotFound
                && input.chat.is_some()
                && input.revision.is_some()
                && !matches!(input.action, Action::Open { .. }) =>
        {
            let local = root
                .join("cad-sessions")
                .join("local")
                .join(format!("{}.json", input.project));
            match std::fs::read(local) {
                Ok(data) => Some(serde_json::from_slice(&data).map_err(|_| IO)?),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
                Err(_) => return Err(IO),
            }
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => None,
        Err(_) => return Err(IO),
    };
    let trace_path = dir.join(format!("{}.trace.json", input.project));
    trace::expire(&trace_path);
    let mut progress = None;
    let session = match input.action {
        Action::PictureBase { run } => {
            let session = existing.ok_or(StatusCode::NOT_FOUND)?;
            if input.revision != Some(session.revision) { return Err(STALE); }
            session.check_run(Some(run))?;
            if session.reviews[&run].pictures == 0 { return Ok(Value::Null); }
            let old = session.pending.filter(|p| p.token == run && !p.incomplete).ok_or(STALE)?;
            return serde_json::to_value(old).map_err(|_| IO);
        }
        Action::Inspect { token, run, finish } => {
            let session = existing.ok_or(StatusCode::NOT_FOUND)?;
            if input.revision != Some(session.revision) { return Err(STALE); }
            session.check_run(run)?;
            let p = session.pending.filter(|p| p.token == token && p.incomplete == finish).ok_or(STALE)?;
            return serde_json::to_value(p).map_err(|_| IO);
        }
        Action::Coordinate { token, event } => {
            let mut session = existing.ok_or(StatusCode::NOT_FOUND)?;
            if input.revision != Some(session.revision) { return Err(STALE); }
            progress = Some(session.coordinate(token, event)?);
            session
        }
        Action::Trace { token, attempt, frame } => {
            let session = existing.ok_or(StatusCode::NOT_FOUND)?;
            if input.revision != Some(session.revision)
                || session.repairs.get(&token).copied().unwrap_or(0) != attempt || attempt > coordinator::MAX_REPAIRS {
                return Err(STALE);
            }
            return trace::save(&trace_path, input.chat, input.project, session.revision, token, attempt, frame);
        }
        Action::Compile { mut command, selected, token, outline_patches } => {
            let session = existing.ok_or(StatusCode::NOT_FOUND)?;
            if input.revision != Some(session.revision) {
                return Err(STALE);
            }
            let doc = session
                .pending
                .as_ref()
                .map_or(&session.history.current, |p| &p.doc);
            if doc["parts"].as_array().is_some_and(Vec::is_empty) {
                // New tabs use the initial reply UUID as project ID. An already open
                // blank tab instead gets a new reply UUID for its first drawing.
                for id in [token.filter(|t| *t != input.project), Some(input.project)].into_iter().flatten() {
                    match std::fs::read(dir.join(format!("{id}.photos"))) {
                        Ok(bytes) => {
                            let [count @ 1..=5] = bytes.as_slice() else { return Err(IO) };
                            let got = command["construction"]["views"].as_array().map_or(0, Vec::len);
                            if got != usize::from(*count) {
                                return Ok(json!({"error":format!("Cần đúng {count} mục construction.views theo thứ tự ảnh gốc, đã nhận {got}.")}));
                            }
                            for (index,view) in command["construction"]["views"].as_array().unwrap().iter().enumerate() {
                                let measured=view["profiles"].as_array().is_some_and(|a|!a.is_empty());
                                if view["profiles"].as_array().is_some_and(|a|a.iter().any(|p|!p["shapeStep"].is_u64())) {
                                    return Ok(json!({"error":format!("Ảnh {} cần shapeStep cho từng biên dạng, tính từ bước 1 của thân chính hoặc 0 cho khối cơ bản.",index+1)}));
                                }
                                if view["profiles"].as_array().is_some_and(|a|a.iter().any(|p|
                                    p["plane"]=="YZ" && matches!(p["kind"].as_str(),Some("inclined"|"taper")) && p.get("end").is_none()
                                    && !view["edges"].as_array().is_some_and(|edges|edges.iter().any(|e|
                                        compiler::end_profile(view,e)==Some(p))))) {
                                    return Ok(json!({"error":format!("Ảnh {} cần end cho mặt nghiêng YZ. Xác định phía cửa từ ảnh gốc. Mặt trước dùng front/min, mặt sau dùng rear/max.",index+1)}));
                                }
                                let missing_slope=view["edges"].as_array().is_some_and(|a|a.iter().any(|e|{
                                    let plane=e["plane"].as_str().unwrap_or_default();
                                    let reverse:String=plane.chars().rev().collect();
                                    e["kind"]=="inclined" && !view["profiles"].as_array().is_some_and(|profiles|
                                        profiles.iter().any(|p| (p["plane"]==plane || p["plane"]==reverse)
                                            && matches!(p["kind"].as_str(),Some("inclined"|"taper"))))
                                }));
                                if missing_slope || (!measured && !view["perspective"].is_string()) {
                                    return Ok(json!({"error":format!("Ảnh {} cần mốc profiles cho đường bao đã xác nhận. Nếu không đo được, ghi lý do trong perspective và không khai báo cạnh nghiêng chưa chắc chắn.",index+1)}));
                                }
                            }
                            break;
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                        Err(_) => return Err(IO),
                    }
                }
            }
            let mut check = None;
            if let Some(turn) = token {
                match std::fs::read(dir.join(format!("{turn}.review"))) {
                    Ok(bytes) => {
                        let [count @ 1..=5] = bytes.as_slice() else { return Err(IO) };
                        let evidence = command.as_object_mut().and_then(|o| o.remove("photoReview")).unwrap_or_default();
                        if evidence != "detail" {
                            if evidence.is_null() {
                                return Ok(json!({"error":"Thiếu mốc ảnh gốc để kiểm tra bản sửa."}));
                            }
                            check = Some((evidence,*count));
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(_) => return Err(IO),
                }
            }
            let mut result = compiler::compile_with_repairs(doc, command, selected.or(session.selected), &outline_patches)
                .unwrap_or_else(|e| json!({"error":e.to_string()}));
            // Release the session lock before generating both native meshes.
            if let Some((target,count)) = check.filter(|_| result.get("doc").is_some()) {
                result["_outline"] = json!([doc,target,count]);
            }
            return Ok(result);
        }
        Action::Intent { text, face } => {
            let session = existing.ok_or(StatusCode::NOT_FOUND)?;
            if input.revision != Some(session.revision) {
                return Err(STALE);
            }
            let pending = session.pending.as_ref();
            let doc = pending.map_or(&session.history.current, |p| &p.doc);
            let request = pending
                .map(|p| &p.request)
                .or(session.last_request.as_ref());
            let mut action = intent(&text, face);
            if action == "context"
                && !face
                && ((doc["parts"].as_array().is_none_or(Vec::is_empty)
                    && doc["sketches"].as_array().is_none_or(Vec::is_empty))
                    || !refers_to_drawing(&text, doc, pending.is_some()))
            {
                action = "chat"
            }
            return Ok(json!({"action":action, "context":{
                "revision":session.revision,"pending":pending.is_some(),
                "lastRequest":request.map(|s|s.split("Preview selection ").next().unwrap_or("").chars().take(800).collect::<String>()),
                "selected":session.selected.or_else(||pending.map(|p|p.focus)),
                "face":session.face
            }}));
        }
        Action::Open { history } => {
            if let Some(existing) = existing {
                return serde_json::to_value(existing).map_err(|_| IO);
            }
            if history.past.len() > 20 || history.future.len() > 20 {
                return Err(BAD);
            }
            for doc in history
                .past
                .iter()
                .chain(&history.future)
                .chain([&history.current])
            {
                validate(doc)?;
            }
            Session {
                revision: Uuid::new_v4(),
                history,
                selected: None,
                face: None,
                pending: None,
                applied: false,
                last_request: None,
                repairs: Default::default(),
                reviews: Default::default(),
            }
        }
        action => {
            let mut session = existing.ok_or(StatusCode::NOT_FOUND)?;
            if Some(session.revision) != input.revision {
                return Err(STALE);
            }
            session.mutate(action)?;
            session
        }
    };
    let data = serde_json::to_vec(&session).map_err(|_| IO)?;
    if data.len() > 16 * 1024 * 1024 {
        return Err(StatusCode::PAYLOAD_TOO_LARGE);
    }
    std::fs::create_dir_all(&dir).map_err(|_| IO)?;
    crate::core::fs::write_atomic(&path, &data, true).map_err(|_| IO)?;
    if let Some(result) = progress { return Ok(result); }
    serde_json::to_value(session).map_err(|_| IO)
}
pub(crate) async fn handle(
    State(state): State<AppState>,
    Json(input): Json<Input>,
) -> Result<Json<Value>> {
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

use super::*;

// A gallery project can be opened in several chats and in the standalone viewer.
// Keep only its UUID so a delayed open or replay cannot recreate a deleted session.
pub(super) fn visit_sessions(sessions: &std::path::Path, mut visit: impl FnMut(&std::path::Path) -> Result<()>) -> Result<()> {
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

pub(super) fn transact(root: &std::path::Path, input: Input) -> Result<Value> {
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
            #[cfg(feature="native-step")]
            if matches!(action, Action::SplitColors) {
                if session.pending.is_some() { return Err(STALE); }
                return serde_json::to_value(session).map_err(|_| IO);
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

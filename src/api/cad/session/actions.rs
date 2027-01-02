use super::*;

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

    pub(super) fn mutate(&mut self, action: Action) -> Result<()> {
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
                // A repair can be reserved before the user's edit is first staged.
                if run.is_some() && self.pending.as_ref().is_some_and(|p| p.token == proposal.token || Some(p.token) == run)
                    && prior.get("dimensionTarget").is_some() &&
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

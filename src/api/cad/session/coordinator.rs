use super::*;

pub(super) const MAX_REPAIRS: u8 = 3;
const MAX_PICTURES: u8 = 3;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub(crate) enum Event {
    Repair {
        attempt: u8,
        failures: u16,
        diagnostic: Diagnostic,
        #[serde(rename = "fixedCut", default)]
        fixed_cut: bool,
        #[serde(default, rename = "singlePass")]
        single_pass: bool,
    },
    Picture {
        attempt: u8,
    },
    Stop,
}

// Keep only the location and best measurements, never the prompt or image.
#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Diagnostic {
    part_id: Uuid,
    step: u8,
    code: String,
    sketch_id: Option<Uuid>,
    stroke: Option<u16>,
    instance: Option<u16>,
    contours: Option<Vec<u16>>,
    error_mm: Option<f64>,
    fit_metrics: Option<FitMetrics>,
}

#[derive(Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
struct FitMetrics {
    shortfall_mm: Option<f64>,
    missing_area_mm2: Option<f64>,
    volume_mm3: Option<f64>,
}

impl FitMetrics {
    fn values(&self) -> [Option<f64>; 3] {
        [self.shortfall_mm, self.missing_area_mm2, self.volume_mm3]
    }

    // Compare like units only. A missing measurement is not a zero error.
    fn improves(&self, previous: &Self) -> bool {
        let mut better = false;
        for (now, old) in self.values().into_iter().zip(previous.values()) {
            match (now, old) {
                (Some(a), Some(b)) if a <= b => better |= a < b,
                (None, None) => {}
                _ => return false,
            }
        }
        better
    }
}

#[derive(Serialize, Deserialize)]
struct Best {
    location: Diagnostic,
    failures: u16,
    distance: Option<f64>,
    fit_metrics: Option<FitMetrics>,
    #[serde(default)]
    retried_cut: bool,
}

#[derive(Default, Serialize, Deserialize)]
pub(super) struct Review {
    seen: Vec<Best>,
    pub(super) pictures: u8,
    stopped: Option<String>,
}

impl Review {
    fn improvement(&mut self, mut location: Diagnostic, failures: u16) -> bool {
        let distance = location.error_mm.take();
        let fit_metrics = location.fit_metrics.take();
        if let Some(best) = self.seen.iter_mut().find(|b| b.location == location) {
            let closer = match (&fit_metrics, &best.fit_metrics) {
                (Some(now), Some(old)) => now.improves(old),
                _ => matches!((distance, best.distance), (Some(a), Some(b)) if a < b),
            };
            if failures > best.failures {
                return false;
            }
            if failures == best.failures && !closer {
                // A depth-only edit cannot fix a lateral miss. Allow one change of strategy.
                if location.code != "CUT_NO_EFFECT" || best.retried_cut || distance != best.distance
                {
                    return false;
                }
                best.retried_cut = true;
                return true;
            }
            best.failures = failures;
            best.distance = distance;
            best.fit_metrics = fit_metrics;
        } else {
            self.seen.push(Best {
                location,
                failures,
                distance,
                fit_metrics,
                retried_cut: false,
            });
        }
        true
    }
}

impl Session {
    // Manual edits and explicit recovery have no AI run. Automated writes must
    // still own a live reservation, even if the geometry revision did not move.
    pub(super) fn check_run(&self, run: Option<Uuid>) -> Result<()> {
        if let Some(token) = run {
            let review = self.reviews.get(&token).ok_or(STALE)?;
            if review.stopped.as_deref() == Some("cancelled") {
                return Err(STALE);
            }
        }
        Ok(())
    }

    // Called under the session transaction lock. Reserving a turn does not
    // invalidate the revision of the geometry being repaired.
    pub(super) fn coordinate(&mut self, token: Uuid, event: Event) -> Result<Value> {
        let used = self.repairs.get(&token).copied().unwrap_or(0);
        let review = self.reviews.entry(token).or_default();
        let (action, attempt, limit) = match event {
            Event::Stop => {
                review.stopped = Some("cancelled".into());
                ("stop", used, MAX_REPAIRS)
            }
            Event::Picture { attempt } => {
                if !self
                    .pending
                    .as_ref()
                    .is_some_and(|p| p.token == token && !p.incomplete)
                    || review.pictures.checked_add(1) != Some(attempt)
                {
                    return Err(STALE);
                }
                if review.stopped.is_some() || review.pictures >= MAX_PICTURES {
                    ("stop", review.pictures, MAX_PICTURES)
                } else {
                    review.pictures = attempt;
                    ("picture", attempt, MAX_PICTURES)
                }
            }
            Event::Repair {
                attempt,
                failures,
                diagnostic,
                fixed_cut,
                single_pass,
            } => {
                let limit = if single_pass { 1 } else { MAX_REPAIRS };
                if used.checked_add(1) != Some(attempt) || review.pictures != 0 {
                    return Err(STALE);
                }
                // Up to 100 parts, each with 16 fits and a separate overlap.
                if !(1..=1700).contains(&failures)
                    || !(1..=32).contains(&diagnostic.step)
                    || diagnostic.code.is_empty()
                    || diagnostic.code.len() > 64
                    || diagnostic.contours.as_ref().is_some_and(|c| c.len() > 2)
                    || diagnostic.error_mm.is_some_and(|d| d < 0.)
                    || diagnostic.fit_metrics.as_ref().is_some_and(|m| {
                        m.values()
                            .into_iter()
                            .flatten()
                            .any(|v| !v.is_finite() || v < 0.)
                    })
                {
                    return Err(BAD);
                }
                if review.stopped.is_none() {
                    review.stopped = if used >= limit {
                        Some("limit".into())
                    } else if fixed_cut || diagnostic.code == "UNVERIFIED_FIT" {
                        Some("manual".into())
                    } else if !review.improvement(diagnostic, failures) {
                        Some("unchanged".into())
                    } else {
                        None
                    };
                }
                if review.stopped.is_some() {
                    ("stop", used, limit)
                } else {
                    self.repairs.insert(token, attempt);
                    ("repair", attempt, limit)
                }
            }
        };
        Ok(
            json!({"revision":self.revision,"token":token,"action":action,
            "attempt":attempt,"limit":limit,"reason":review.stopped}),
        )
    }
}

mod auth;
mod github;
#[cfg(test)]
mod tests;

use serde::Serialize;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

const CI_RUNNING_TTL: Duration = Duration::from_secs(10);
const CI_IDLE_TTL: Duration = Duration::from_secs(20);
const CI_UNAUTH_IDLE_TTL: Duration = Duration::from_secs(45);
const CI_FORCE_MIN_GAP: Duration = Duration::from_secs(3);
pub(self) const CI_HTTP_TIMEOUT: Duration = Duration::from_secs(6);
pub(self) const MAX_RATE_LIMIT_BACKOFF: Duration = Duration::from_secs(15 * 60);

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct GitCiStatus {
    /// `"running"` | `"failure"` | `"success"`
    pub(super) state: &'static str,
    pub(super) active_count: u32,
    pub(super) workflow_name: String,
    pub(super) html_url: String,
    pub(super) updated_at: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(self) failure_step: Option<GitCiFailureStep>,
    #[serde(skip)]
    pub(self) failed_run: Option<FailedRun>,
    #[serde(skip)]
    pub(self) jobs_retry_at: Option<Instant>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub(self) struct GitCiFailureStep {
    pub(self) name: String,
    pub(self) log_url: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(self) struct FailedRun {
    pub(self) id: u64,
    pub(self) attempt: u64,
}

#[derive(Clone)]
struct CiCacheEntry {
    in_flight: bool,
    last_started: Instant,
    last_completed: Option<Instant>,
    backoff_until: Option<Instant>,
    etag: Option<String>,
    authenticated: bool,
    status: Option<GitCiStatus>,
}

impl CiCacheEntry {
    fn new_in_flight(now: Instant) -> Self {
        Self {
            in_flight: true,
            last_started: now,
            last_completed: None,
            backoff_until: None,
            etag: None,
            authenticated: false,
            status: None,
        }
    }

    fn ttl(&self) -> Duration {
        if self
            .status
            .as_ref()
            .is_some_and(|status| status.state == "running")
        {
            CI_RUNNING_TTL
        } else if self.authenticated {
            CI_IDLE_TTL
        } else {
            CI_UNAUTH_IDLE_TTL
        }
    }
}

static CI_CACHE: OnceLock<Mutex<HashMap<(PathBuf, String), CiCacheEntry>>> = OnceLock::new();
static HTTP_CLIENT: OnceLock<Option<reqwest::Client>> = OnceLock::new();

pub(self) fn http_client() -> Option<&'static reqwest::Client> {
    HTTP_CLIENT
        .get_or_init(|| {
            reqwest::Client::builder()
                .timeout(CI_HTTP_TIMEOUT)
                .user_agent("MutiS")
                .build()
                .ok()
        })
        .as_ref()
}

/// Reads the cached GitHub Actions status for `(dir, branch)` without blocking.
/// When `spawn_refresh` is true and the cache entry is missing or stale, spawns a background
/// check so subsequent polls pick up fresh status without slowing down local Git inspection.
pub(super) fn ci_status_for(
    dir: &Path,
    branch: Option<&str>,
    remote: Option<&str>,
    spawn_refresh: bool,
    force: bool,
) -> Option<GitCiStatus> {
    let branch = branch.map(str::trim).filter(|b| !b.is_empty())?;
    let key = (dir.to_path_buf(), branch.to_owned());
    let cache = CI_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let now = Instant::now();

    let (cached_status, should_spawn, etag) = {
        let Ok(mut guard) = cache.lock() else {
            return None;
        };
        match guard.get_mut(&key) {
            Some(entry) => {
                let status = entry.status.clone();
                let in_backoff = entry.backoff_until.is_some_and(|until| now < until);
                let elapsed = entry
                    .last_completed
                    .unwrap_or(entry.last_started)
                    .elapsed();
                let due = if force {
                    elapsed >= CI_FORCE_MIN_GAP
                } else {
                    elapsed >= entry.ttl()
                };
                if spawn_refresh && !entry.in_flight && !in_backoff && due {
                    entry.in_flight = true;
                    entry.last_started = now;
                    (status, true, entry.etag.clone())
                } else {
                    (status, false, None)
                }
            }
            None => {
                if spawn_refresh {
                    guard.insert(key.clone(), CiCacheEntry::new_in_flight(now));
                    (None, true, None)
                } else {
                    (None, false, None)
                }
            }
        }
    };

    if should_spawn {
        let previous = cached_status.clone();
        let dir_owned = dir.to_path_buf();
        let branch_owned = branch.to_owned();
        let remote_owned = remote.map(str::to_owned);
        tokio::spawn(async move {
            refresh_ci_entry(dir_owned, branch_owned, remote_owned, etag, previous).await;
        });
    }

    cached_status
}

/// Triggers an immediate (debounced) background CI refresh, e.g. after pushing or manual refresh.
pub(super) fn trigger_ci_refresh(dir: &Path, branch: Option<&str>, remote: Option<&str>) {
    let _ = ci_status_for(dir, branch, remote, true, true);
}

async fn refresh_ci_entry(
    dir: PathBuf,
    branch: String,
    remote: Option<String>,
    etag: Option<String>,
    previous: Option<GitCiStatus>,
) {
    let key = (dir.clone(), branch.clone());
    let Some(repo) = auth::resolve_github_repo(&dir, remote.as_deref()).await else {
        finish_ci_entry(&key, CiFetchOutcome::NoGitHubRepo);
        return;
    };

    let outcome = github::fetch_github_ci(&repo, &branch, etag, previous).await;
    finish_ci_entry(&key, outcome);
}

pub(self) enum CiFetchOutcome {
    NoGitHubRepo,
    Updated {
        status: Option<GitCiStatus>,
        etag: Option<String>,
        authenticated: bool,
    },
    RateLimited { backoff: Duration },
    TransientError,
}

fn finish_ci_entry(key: &(PathBuf, String), outcome: CiFetchOutcome) {
    let cache = CI_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    let Ok(mut guard) = cache.lock() else {
        return;
    };
    let now = Instant::now();
    let entry = guard
        .entry(key.clone())
        .or_insert_with(|| CiCacheEntry::new_in_flight(now));
    entry.in_flight = false;
    entry.last_completed = Some(now);

    match outcome {
        CiFetchOutcome::NoGitHubRepo => {
            entry.status = None;
            entry.etag = None;
            entry.authenticated = false;
            entry.backoff_until = Some(now + Duration::from_secs(300));
        }
        CiFetchOutcome::Updated {
            status,
            etag,
            authenticated,
        } => {
            entry.status = status;
            entry.etag = etag;
            entry.authenticated = authenticated;
            entry.backoff_until = None;
        }
        CiFetchOutcome::RateLimited { backoff } => {
            entry.backoff_until = Some(now + backoff.min(MAX_RATE_LIMIT_BACKOFF));
        }
        CiFetchOutcome::TransientError => {
            entry.backoff_until = Some(now + Duration::from_secs(60));
        }
    }
}

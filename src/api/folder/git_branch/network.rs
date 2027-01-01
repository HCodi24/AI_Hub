use crate::core::process::{configure_hidden, run_with_timeout};
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::{Output, Stdio},
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::process::Command;

const BACKGROUND_FETCH_INTERVAL: Duration = Duration::from_secs(180);
pub(super) const FETCH_TIMEOUT: Duration = Duration::from_secs(15);
pub(super) const PULL_TIMEOUT: Duration = Duration::from_secs(30);

#[derive(Clone, Copy)]
struct FetchEntry {
    in_flight: bool,
    last_started: Instant,
    last_fetched_at: Option<u64>,
}

static FETCH_STATE: OnceLock<Mutex<HashMap<PathBuf, FetchEntry>>> = OnceLock::new();

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .unwrap_or(0)
}

pub(in crate::api::folder) async fn git_network_output(
    repo: &Path,
    args: &[&str],
    limit: Duration,
) -> std::io::Result<Output> {
    let mut command = Command::new("git");
    command
        .args(args)
        .current_dir(repo)
        .stdin(Stdio::null())
        // Never block waiting for interactive credential or SSH prompts.
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("SSH_ASKPASS_REQUIRE", "never");
    configure_hidden(&mut command);
    run_with_timeout(&mut command, limit).await
}

pub(super) fn fetch_state_for(dir: &Path) -> (bool, Option<u64>) {
    let cache = FETCH_STATE.get_or_init(|| Mutex::new(HashMap::new()));
    cache
        .lock()
        .ok()
        .and_then(|guard| guard.get(dir).copied())
        .map(|entry| (entry.in_flight, entry.last_fetched_at))
        .unwrap_or((false, None))
}

pub(in crate::api::folder) fn record_fetch_done(dir: &Path, succeeded: bool) -> Option<u64> {
    let cache = FETCH_STATE.get_or_init(|| Mutex::new(HashMap::new()));
    let now = Instant::now();
    let stamp = succeeded.then(now_unix_secs);
    if let Ok(mut guard) = cache.lock() {
        let entry = guard.entry(dir.to_path_buf()).or_insert(FetchEntry {
            in_flight: false,
            last_started: now,
            last_fetched_at: None,
        });
        entry.in_flight = false;
        entry.last_started = now;
        if let Some(ts) = stamp {
            entry.last_fetched_at = Some(ts);
        }
        return entry.last_fetched_at;
    }
    stamp
}

pub(super) fn maybe_spawn_background_fetch(dir: &Path, remote: &str) -> (bool, Option<u64>) {
    if remote.is_empty() || remote.starts_with('-') {
        return (false, None);
    }
    let cache = FETCH_STATE.get_or_init(|| Mutex::new(HashMap::new()));
    let should_spawn = {
        let Ok(mut guard) = cache.lock() else {
            return (false, None);
        };
        match guard.get_mut(dir) {
            Some(entry) if entry.in_flight => return (true, entry.last_fetched_at),
            Some(entry) if entry.last_started.elapsed() < BACKGROUND_FETCH_INTERVAL => {
                return (false, entry.last_fetched_at);
            }
            Some(entry) => {
                entry.in_flight = true;
                entry.last_started = Instant::now();
                true
            }
            None => {
                guard.insert(
                    dir.to_path_buf(),
                    FetchEntry {
                        in_flight: true,
                        last_started: Instant::now(),
                        last_fetched_at: None,
                    },
                );
                true
            }
        }
    };

    if should_spawn {
        let dir_owned = dir.to_path_buf();
        let remote_owned = remote.to_owned();
        tokio::spawn(async move {
            let ok = git_network_output(
                &dir_owned,
                &["fetch", "--quiet", "--no-tags", &remote_owned],
                FETCH_TIMEOUT,
            )
            .await
            .is_ok_and(|output| output.status.success());
            record_fetch_done(&dir_owned, ok);
        });
    }

    fetch_state_for(dir)
}

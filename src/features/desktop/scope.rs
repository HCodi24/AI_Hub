//! Desktop-control authorization, window scoping, and emergency stop enforcement.

use std::sync::{Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Serialize, Serializer};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_PAUSE};

use crate::features::desktop::{set_stop, stop_requested, DesktopError, DesktopResult};

const MIN_TTL_SECS: u64 = 60;
const MAX_TTL_SECS: u64 = 7200;
const WATCHER_POLL_INTERVAL: Duration = Duration::from_millis(50);

/// Authorised target scope for native desktop control.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Scope {
    /// Restrict actions to specific process names (lower-case, without `.exe`).
    Apps(Vec<String>),
    /// Allow actions across the entire Windows desktop.
    Desktop,
}

impl Scope {
    /// Builds an `Apps` scope with normalised, deduplicated process names.
    pub fn apps<I, S>(apps: I) -> Self
    where
        I: IntoIterator<Item = S>,
        S: AsRef<str>,
    {
        Self::Apps(normalize_app_list(apps))
    }

    /// Returns a normalised copy of this scope (lower-case app names without `.exe`).
    pub fn normalize(self) -> Self {
        match self {
            Self::Apps(apps) => Self::Apps(normalize_app_list(apps)),
            Self::Desktop => Self::Desktop,
        }
    }

    /// Returns `true` if `app` is permitted by this scope (case-insensitive, with or without `.exe`).
    pub fn allows(&self, app: &str) -> bool {
        match self {
            Self::Desktop => true,
            Self::Apps(allowed) => {
                let needle = normalize_app_name(app);
                if needle.is_empty() {
                    return false;
                }
                allowed.iter().any(|entry| normalize_app_name(entry) == needle)
            }
        }
    }
}

impl Serialize for Scope {
    fn serialize<S>(&self, serializer: S) -> Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        #[derive(Serialize)]
        #[serde(tag = "kind", rename_all = "lowercase")]
        enum ScopeWire<'a> {
            Apps { apps: &'a [String] },
            Desktop,
        }

        let wire = match self {
            Self::Apps(apps) => ScopeWire::Apps { apps },
            Self::Desktop => ScopeWire::Desktop,
        };
        wire.serialize(serializer)
    }
}

/// Active desktop-control permission grant with expiration timestamps (Unix seconds).
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct Grant {
    pub scope: Scope,
    pub granted_at_unix: u64,
    pub expires_at_unix: u64,
}

#[derive(Default)]
struct GrantState {
    active: Option<Grant>,
    watcher_running: bool,
}

impl GrantState {
    fn grant_at(&mut self, scope: Scope, ttl_secs: u64, now_unix: u64) -> Grant {
        let ttl = clamp_ttl_secs(ttl_secs);
        let grant = Grant {
            scope: scope.normalize(),
            granted_at_unix: now_unix,
            expires_at_unix: now_unix.saturating_add(ttl),
        };
        self.active = Some(grant.clone());
        grant
    }

    fn revoke(&mut self) {
        self.active = None;
    }

    fn current_at(&mut self, now_unix: u64) -> Option<Grant> {
        let is_expired = self
            .active
            .as_ref()
            .is_some_and(|grant| now_unix >= grant.expires_at_unix);
        if is_expired {
            self.active = None;
            return None;
        }
        self.active.clone()
    }

    fn check_granted_at(&mut self, now_unix: u64, stopped: bool) -> DesktopResult<Grant> {
        let grant = self.current_at(now_unix).ok_or(DesktopError::NotGranted)?;
        if stopped {
            return Err(DesktopError::Stopped);
        }
        Ok(grant)
    }

    fn check_at(&mut self, app: &str, now_unix: u64, stopped: bool) -> DesktopResult<()> {
        let grant = self.check_granted_at(now_unix, stopped)?;
        if !grant.scope.allows(app) {
            return Err(DesktopError::OutOfScope(app.to_string()));
        }
        Ok(())
    }
}

fn state_mutex() -> &'static Mutex<GrantState> {
    static STATE: OnceLock<Mutex<GrantState>> = OnceLock::new();
    STATE.get_or_init(|| Mutex::new(GrantState::default()))
}

fn now_unix_secs() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

fn clamp_ttl_secs(ttl_secs: u64) -> u64 {
    ttl_secs.clamp(MIN_TTL_SECS, MAX_TTL_SECS)
}

fn normalize_app_name(raw: &str) -> String {
    let file_name = raw
        .trim()
        .rsplit(['\\', '/'])
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    file_name
        .strip_suffix(".exe")
        .unwrap_or(&file_name)
        .to_string()
}

fn normalize_app_list<I, S>(apps: I) -> Vec<String>
where
    I: IntoIterator<Item = S>,
    S: AsRef<str>,
{
    let mut result = Vec::new();
    for item in apps {
        let norm = normalize_app_name(item.as_ref());
        if !norm.is_empty() && !result.contains(&norm) {
            result.push(norm);
        }
    }
    result
}

/// Grants desktop control for the given `scope` and `ttl_secs` (clamped to `60..=7200`).
/// Replaces any previous grant, clears the global `STOP` flag, and starts the
/// background Pause-key watcher if it is not already running.
pub fn grant(scope: Scope, ttl_secs: u64) -> Grant {
    let now = now_unix_secs();
    let (grant, should_spawn) = {
        let mut state = state_mutex()
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        let grant = state.grant_at(scope, ttl_secs, now);
        set_stop(false);
        let should_spawn = !state.watcher_running;
        if should_spawn {
            state.watcher_running = true;
        }
        (grant, should_spawn)
    };

    if should_spawn {
        let spawned = std::thread::Builder::new()
            .name("desktop-stop-watcher".into())
            .spawn(pause_watcher_loop);
        if spawned.is_err() {
            let mut state = state_mutex()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            state.watcher_running = false;
        }
    }

    grant
}

/// Immediately revokes any active desktop-control grant.
pub fn revoke() {
    let mut state = state_mutex()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    state.revoke();
}

/// Returns the currently active grant, clearing internal state and returning `None` if expired.
pub fn current() -> Option<Grant> {
    let mut state = state_mutex()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    state.current_at(now_unix_secs())
}

/// Verifies that an active grant exists and that emergency stop is not engaged.
pub fn check_granted() -> DesktopResult<Grant> {
    let mut state = state_mutex()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    state.check_granted_at(now_unix_secs(), stop_requested())
}

/// Verifies that an active grant exists, emergency stop is not engaged, and `app` is in scope.
pub fn check(app: &str) -> DesktopResult<()> {
    let mut state = state_mutex()
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner());
    state.check_at(app, now_unix_secs(), stop_requested())
}

/// Engages the global emergency-stop flag without revoking the active grant.
pub fn request_stop() {
    set_stop(true);
}

/// Clears the global emergency-stop flag so an active grant may continue.
pub fn resume() {
    set_stop(false);
}

fn pause_watcher_loop() {
    // Discard any latched Pause key press that happened before the grant started.
    let _ = unsafe { GetAsyncKeyState(VK_PAUSE as i32) };

    loop {
        std::thread::sleep(WATCHER_POLL_INTERVAL);

        {
            let mut state = state_mutex()
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner());
            if state.current_at(now_unix_secs()).is_none() {
                state.watcher_running = false;
                return;
            }
        }

        let key_state = unsafe { GetAsyncKeyState(VK_PAUSE as i32) } as u16;
        if (key_state & 0x8001) != 0 && !stop_requested() {
            request_stop();
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn scope_allows_normalises_case_and_exe_suffix() {
        let apps = Scope::apps(["Notepad.EXE", "  chrome ", "notepad", ""]);
        assert_eq!(
            apps,
            Scope::Apps(vec!["notepad".to_string(), "chrome".to_string()])
        );
        assert!(apps.allows("notepad"));
        assert!(apps.allows("NOTEPAD.EXE"));
        assert!(apps.allows("  Chrome.exe "));
        assert!(!apps.allows("firefox"));
        assert!(!apps.allows(""));

        let unnormalised = Scope::Apps(vec!["Code.EXE".to_string()]);
        assert!(unnormalised.allows("code"));
        assert!(unnormalised.allows("CODE.exe"));

        assert!(Scope::Desktop.allows("anything"));
        assert!(Scope::Desktop.allows("notepad.exe"));
    }

    #[test]
    fn ttl_is_clamped_to_60_through_7200() {
        assert_eq!(clamp_ttl_secs(0), 60);
        assert_eq!(clamp_ttl_secs(59), 60);
        assert_eq!(clamp_ttl_secs(60), 60);
        assert_eq!(clamp_ttl_secs(1800), 1800);
        assert_eq!(clamp_ttl_secs(7200), 7200);
        assert_eq!(clamp_ttl_secs(99999), 7200);
    }

    #[test]
    fn grant_lifecycle_expiry_and_replacement_with_injectable_clock() {
        let mut state = GrantState::default();
        assert!(state.current_at(1000).is_none());
        assert_eq!(
            state.check_granted_at(1000, false).unwrap_err(),
            DesktopError::NotGranted
        );

        let first = state.grant_at(Scope::Apps(vec!["Notepad.EXE".into()]), 10, 1000);
        assert_eq!(first.granted_at_unix, 1000);
        assert_eq!(first.expires_at_unix, 1060);
        assert_eq!(first.scope, Scope::Apps(vec!["notepad".into()]));

        assert!(state.check_at("notepad.exe", 1059, false).is_ok());
        assert_eq!(
            state.check_at("chrome", 1059, false).unwrap_err(),
            DesktopError::OutOfScope("chrome".into())
        );

        // Stop blocks both check_granted and check without revoking the grant.
        assert_eq!(
            state.check_granted_at(1059, true).unwrap_err(),
            DesktopError::Stopped
        );
        assert_eq!(
            state.check_at("notepad", 1059, true).unwrap_err(),
            DesktopError::Stopped
        );
        assert!(state.current_at(1059).is_some());

        // Expiry clears the active grant.
        assert!(state.current_at(1060).is_none());
        assert!(state.active.is_none());
        assert_eq!(
            state.check_at("notepad", 1060, false).unwrap_err(),
            DesktopError::NotGranted
        );

        // Replacing grant and revoking.
        let second = state.grant_at(Scope::Desktop, 9000, 2000);
        assert_eq!(second.expires_at_unix, 9200);
        assert!(state.check_at("anything", 5000, false).is_ok());
        state.revoke();
        assert!(state.current_at(5000).is_none());
    }

    #[test]
    fn scope_and_grant_serialise_to_expected_json_shape() {
        let apps_json = serde_json::to_value(Scope::apps(["Chrome.exe", "notepad"])).unwrap();
        assert_eq!(
            apps_json,
            serde_json::json!({
                "kind": "apps",
                "apps": ["chrome", "notepad"]
            })
        );

        let desktop_json = serde_json::to_value(Scope::Desktop).unwrap();
        assert_eq!(desktop_json, serde_json::json!({ "kind": "desktop" }));

        let grant = Grant {
            scope: Scope::apps(["notepad"]),
            granted_at_unix: 100,
            expires_at_unix: 1900,
        };
        let grant_json = serde_json::to_value(grant).unwrap();
        assert_eq!(
            grant_json,
            serde_json::json!({
                "scope": { "kind": "apps", "apps": ["notepad"] },
                "granted_at_unix": 100,
                "expires_at_unix": 1900
            })
        );
    }

    #[test]
    fn request_stop_and_resume_toggle_shared_flag() {
        request_stop();
        assert!(stop_requested());
        resume();
        assert!(!stop_requested());
    }
}

use serde::Deserialize;
use std::{
    cmp::Ordering,
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};

const CACHE_OK_TTL: Duration = Duration::from_secs(15 * 60);
const CACHE_ERR_TTL: Duration = Duration::from_secs(2 * 60);
const FETCH_TIMEOUT: Duration = Duration::from_secs(4);

#[derive(Clone)]
struct CachedVersion {
    version: Option<String>,
    checked_at: Instant,
}

static CACHE: OnceLock<Mutex<HashMap<&'static str, CachedVersion>>> = OnceLock::new();

#[derive(Deserialize)]
struct NpmLatest {
    version: String,
}

#[derive(Debug, PartialEq, Eq)]
struct SemVer {
    major: u64,
    minor: u64,
    patch: u64,
    prerelease: Option<String>,
}

impl Ord for SemVer {
    fn cmp(&self, other: &Self) -> Ordering {
        (self.major, self.minor, self.patch)
            .cmp(&(other.major, other.minor, other.patch))
            .then_with(|| match (&self.prerelease, &other.prerelease) {
                (None, None) => Ordering::Equal,
                (None, Some(_)) => Ordering::Greater,
                (Some(_), None) => Ordering::Less,
                (Some(left), Some(right)) => compare_prerelease(left, right),
            })
    }
}

impl PartialOrd for SemVer {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

fn compare_prerelease(left: &str, right: &str) -> Ordering {
    let mut left_parts = left.split('.');
    let mut right_parts = right.split('.');
    loop {
        match (left_parts.next(), right_parts.next()) {
            (None, None) => return Ordering::Equal,
            (None, Some(_)) => return Ordering::Less,
            (Some(_), None) => return Ordering::Greater,
            (Some(a), Some(b)) => {
                let ord = match (a.parse::<u64>(), b.parse::<u64>()) {
                    (Ok(na), Ok(nb)) => na.cmp(&nb),
                    (Ok(_), Err(_)) => Ordering::Less,
                    (Err(_), Ok(_)) => Ordering::Greater,
                    (Err(_), Err(_)) => a.cmp(b),
                };
                if ord != Ordering::Equal {
                    return ord;
                }
            }
        }
    }
}

fn parse_semver(raw: &str) -> Option<SemVer> {
    raw.split_whitespace().find_map(parse_semver_token)
}

fn parse_semver_token(token: &str) -> Option<SemVer> {
    let cleaned = token
        .trim_matches(|ch: char| ch == ',' || ch == ';' || ch == '(' || ch == ')')
        .strip_prefix('v')
        .or_else(|| {
            token
                .trim_matches(|ch: char| ch == ',' || ch == ';' || ch == '(' || ch == ')')
                .strip_prefix('V')
        })
        .unwrap_or_else(|| {
            token.trim_matches(|ch: char| ch == ',' || ch == ';' || ch == '(' || ch == ')')
        });
    let without_build = cleaned.split('+').next()?;
    let (core, prerelease) = match without_build.split_once('-') {
        Some((core, pre)) if !pre.is_empty() => (core, Some(pre.to_owned())),
        Some((core, _)) => (core, None),
        None => (without_build, None),
    };
    let mut nums = core.split('.');
    let major = nums.next()?.parse::<u64>().ok()?;
    let minor = nums.next()?.parse::<u64>().ok()?;
    let patch = nums.next()?.parse::<u64>().ok()?;
    if nums.next().is_some() {
        return None;
    }
    Some(SemVer {
        major,
        minor,
        patch,
        prerelease,
    })
}

/// Returns a normalized SemVer string (without a leading `v`) when `raw` contains a valid version.
pub fn normalize_semver(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    parse_semver(trimmed)?;
    let display = trimmed
        .strip_prefix('v')
        .or_else(|| trimmed.strip_prefix('V'))
        .unwrap_or(trimmed);
    Some(display.to_owned())
}

/// Returns the normalized latest version only when it is strictly greater than `installed`.
pub fn update_version_for(installed: &str, latest: Option<&str>) -> Option<String> {
    let latest = latest?.trim();
    let current = parse_semver(installed)?;
    let candidate = parse_semver(latest)?;
    if candidate > current {
        let display = latest
            .strip_prefix('v')
            .or_else(|| latest.strip_prefix('V'))
            .unwrap_or(latest);
        Some(display.to_owned())
    } else {
        None
    }
}

pub fn invalidate_cache(package: &'static str) {
    if let Some(cache) = CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            guard.remove(package);
        }
    }
}

pub async fn latest_npm_version(package: &'static str) -> Option<String> {
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(entry) = guard.get(package) {
            let ttl = if entry.version.is_some() {
                CACHE_OK_TTL
            } else {
                CACHE_ERR_TTL
            };
            if entry.checked_at.elapsed() < ttl {
                return entry.version.clone();
            }
        }
    }

    let fetched = fetch_npm_latest(package).await;
    if let Ok(mut guard) = cache.lock() {
        guard.insert(
            package,
            CachedVersion {
                version: fetched.clone(),
                checked_at: Instant::now(),
            },
        );
    }
    fetched
}

async fn fetch_npm_latest(package: &str) -> Option<String> {
    let encoded = package.replace('/', "%2F");
    let url = format!("https://registry.npmjs.org/{encoded}/latest");
    let client = reqwest::Client::builder()
        .timeout(FETCH_TIMEOUT)
        .user_agent("mutis-ai-hub")
        .build()
        .ok()?;
    let response = client
        .get(url)
        .header(reqwest::header::ACCEPT, "application/json")
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let payload = response.json::<NpmLatest>().await.ok()?;
    let version = payload.version.trim().to_owned();
    parse_semver(&version)?;
    Some(version)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detects_strictly_newer_semver_versions() {
        assert_eq!(
            update_version_for("1.6.2", Some("1.6.7")),
            Some("1.6.7".into())
        );
        assert_eq!(
            update_version_for("1.6.7", Some("1.10.0")),
            Some("1.10.0".into())
        );
        assert_eq!(
            update_version_for("codegraph v1.6.2", Some("v1.7.0")),
            Some("1.7.0".into())
        );
        assert_eq!(
            update_version_for("1.7.0-beta.1", Some("1.7.0")),
            Some("1.7.0".into())
        );
        assert_eq!(
            update_version_for("1.7.0-beta.2", Some("1.7.0-beta.10")),
            Some("1.7.0-beta.10".into())
        );
    }

    #[test]
    fn hides_upgrade_when_equal_older_or_invalid() {
        assert_eq!(update_version_for("1.6.7", Some("1.6.7")), None);
        assert_eq!(update_version_for("1.6.7", Some("1.6.2")), None);
        assert_eq!(update_version_for("2.0.0", Some("1.9.9")), None);
        assert_eq!(update_version_for("1.7.0", Some("1.7.0-rc.1")), None);
        assert_eq!(update_version_for("1.6.7", None), None);
        assert_eq!(update_version_for("1.6.7", Some("not-a-version")), None);
        assert_eq!(update_version_for("unknown", Some("1.6.7")), None);
    }
}

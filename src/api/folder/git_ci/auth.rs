use crate::core::process::{configure_hidden, git_output, run_with_timeout};
use std::{
    path::Path,
    process::Stdio,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant},
};
use tokio::{io::AsyncWriteExt, process::Command};

const TOKEN_CMD_TIMEOUT: Duration = Duration::from_secs(3);
const TOKEN_CACHE_TTL: Duration = Duration::from_secs(10 * 60);

#[derive(Debug, Clone, PartialEq, Eq)]
pub(super) struct GitHubRepo {
    pub(super) owner: String,
    pub(super) name: String,
}

#[derive(Clone)]
struct TokenCache {
    token: Option<String>,
    checked_at: Instant,
}

static TOKEN_CACHE: OnceLock<Mutex<Option<TokenCache>>> = OnceLock::new();

pub(super) async fn resolve_github_repo(
    dir: &Path,
    preferred_remote: Option<&str>,
) -> Option<GitHubRepo> {
    let candidates: [&str; 2] =
        match preferred_remote.filter(|r| !r.is_empty() && !r.starts_with('-')) {
            Some(remote) if remote != "origin" => [remote, "origin"],
            Some(remote) => [remote, ""],
            None => ["origin", ""],
        };

    for remote in candidates {
        if remote.is_empty() {
            continue;
        }
        let Ok(output) = git_output(dir, &["remote", "get-url", remote]).await else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        let url = String::from_utf8_lossy(&output.stdout);
        if let Some(repo) = parse_github_remote(url.trim()) {
            return Some(repo);
        }
    }
    None
}

pub(super) fn parse_github_remote(raw: &str) -> Option<GitHubRepo> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }

    let path_part = if let Some(rest) = trimmed.strip_prefix("git@") {
        let (host, path) = rest.split_once(':')?;
        if !host.eq_ignore_ascii_case("github.com") {
            return None;
        }
        path
    } else if let Some((_, rest)) = trimmed.split_once("://") {
        let (authority, path) = rest.split_once('/')?;
        let host_port = authority.rsplit('@').next().unwrap_or(authority);
        let host = host_port.split(':').next().unwrap_or(host_port);
        if !host.eq_ignore_ascii_case("github.com") {
            return None;
        }
        path
    } else {
        return None;
    };

    let clean_path = path_part.trim_start_matches('/').trim_end_matches('/');
    let mut segments = clean_path.split('/');
    let owner = segments.next()?;
    let raw_repo = segments.next()?;
    if segments.next().is_some() {
        return None;
    }
    let repo = raw_repo.strip_suffix(".git").unwrap_or(raw_repo);
    if !is_valid_github_segment(owner) || !is_valid_github_segment(repo) {
        return None;
    }
    Some(GitHubRepo {
        owner: owner.to_owned(),
        name: repo.to_owned(),
    })
}

fn is_valid_github_segment(segment: &str) -> bool {
    !segment.is_empty()
        && segment != "."
        && segment != ".."
        && segment
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
}

pub(super) async fn resolve_github_token() -> Option<String> {
    let cache = TOKEN_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some(entry) = guard.as_ref() {
            if entry.checked_at.elapsed() < TOKEN_CACHE_TTL {
                return entry.token.clone();
            }
        }
    }

    let token = match read_gh_cli_token().await {
        Some(t) => Some(t),
        None => read_git_credential_token().await,
    };

    if let Ok(mut guard) = cache.lock() {
        *guard = Some(TokenCache {
            token: token.clone(),
            checked_at: Instant::now(),
        });
    }
    token
}

pub(super) fn invalidate_token_cache() {
    let cache = TOKEN_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(mut guard) = cache.lock() {
        *guard = None;
    }
}

async fn read_gh_cli_token() -> Option<String> {
    let mut command = Command::new("gh");
    command
        .args(["auth", "token", "--hostname", "github.com"])
        .stdin(Stdio::null())
        .env("GH_PROMPT_DISABLED", "1");
    configure_hidden(&mut command);
    let output = run_with_timeout(&mut command, TOKEN_CMD_TIMEOUT)
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let token = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    (!token.is_empty()).then_some(token)
}

async fn read_git_credential_token() -> Option<String> {
    let mut command = Command::new("git");
    command
        .args(["credential", "fill"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GCM_INTERACTIVE", "never")
        .env("GCM_GUI_PROMPT", "false")
        .env("SSH_ASKPASS_REQUIRE", "never")
        .kill_on_drop(true);
    configure_hidden(&mut command);

    let mut child = command.spawn().ok()?;
    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin
            .write_all(b"protocol=https\nhost=github.com\n\n")
            .await;
        let _ = stdin.shutdown().await;
    }
    let output = tokio::time::timeout(TOKEN_CMD_TIMEOUT, child.wait_with_output())
        .await
        .ok()?
        .ok()?;
    if !output.status.success() {
        return None;
    }
    parse_git_credential_password(&String::from_utf8_lossy(&output.stdout))
}

pub(super) fn parse_git_credential_password(stdout: &str) -> Option<String> {
    for line in stdout.lines() {
        if let Some(password) = line.strip_prefix("password=") {
            let trimmed = password.trim();
            if !trimmed.is_empty() {
                return Some(trimmed.to_owned());
            }
        }
    }
    None
}

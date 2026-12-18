use super::version;
use futures_util::StreamExt;
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime},
};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt},
    sync::mpsc,
    time::timeout,
};
use tokio_util::sync::CancellationToken;

pub const REPO: &str = "HCodi24/docsift_mcp";
pub const HOMEPAGE: &str = "https://github.com/HCodi24/docsift_mcp";
const RELEASE_API: &str = "https://api.github.com/repos/HCodi24/docsift_mcp/releases/latest";
const RELEASE_DOWNLOAD_PREFIX: &str = "https://github.com/HCodi24/docsift_mcp/releases/download/";

const CACHE_OK_TTL: Duration = Duration::from_secs(15 * 60);
const CACHE_ERR_TTL: Duration = Duration::from_secs(2 * 60);
const API_TIMEOUT: Duration = Duration::from_secs(5);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(180);
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const MAX_ZIP_BYTES: u64 = 128 * 1024 * 1024;
const MCP_INITIALIZE_REQ: &str =
    r#"{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"mutis","version":"1"}}}"#;

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct DocsiftRelease {
    pub version: String,
    pub tag: String,
    pub asset_name: String,
    pub download_url: String,
}

#[derive(Clone)]
struct CachedRelease {
    release: Option<DocsiftRelease>,
    checked_at: Instant,
}

#[derive(Clone)]
struct CachedExeVersion {
    modified: Option<SystemTime>,
    len: u64,
    version: Option<String>,
}

static RELEASE_CACHE: OnceLock<Mutex<Option<CachedRelease>>> = OnceLock::new();
static EXE_VERSION_CACHE: OnceLock<Mutex<HashMap<PathBuf, CachedExeVersion>>> = OnceLock::new();

#[derive(Deserialize)]
struct GithubRelease {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    assets: Vec<GithubAsset>,
}

#[derive(Deserialize)]
struct GithubAsset {
    name: String,
    browser_download_url: String,
}

pub fn invalidate_cache() {
    if let Some(cache) = RELEASE_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            *guard = None;
        }
    }
    if let Some(cache) = EXE_VERSION_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            guard.clear();
        }
    }
}

/// Probes an installed `docsift` MCP binary by sending a single JSON-RPC `initialize` request
/// and reading `result.serverInfo.version`. Results are cached per `(path, modified, size)`.
pub async fn probe_version(exe: &Path) -> Option<String> {
    if !exe.is_file() {
        return None;
    }
    if std::env::current_exe().ok().as_deref() == Some(exe) {
        return None;
    }
    let meta = std::fs::metadata(exe).ok()?;
    let modified = meta.modified().ok();
    let len = meta.len();

    let cache = EXE_VERSION_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(entry) = guard.get(exe) {
            if entry.modified == modified && entry.len == len {
                return entry.version.clone();
            }
        }
    }

    let probed = run_initialize_probe(exe).await;
    if let Ok(mut guard) = cache.lock() {
        guard.insert(
            exe.to_path_buf(),
            CachedExeVersion {
                modified,
                len,
                version: probed.clone(),
            },
        );
    }
    probed
}

async fn run_initialize_probe(exe: &Path) -> Option<String> {
    let mut cmd = tokio::process::Command::new(exe);
    if let Some(parent) = exe.parent() {
        cmd.current_dir(parent);
    }
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd.stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let mut child = cmd.spawn().ok()?;
    if let Some(mut stdin) = child.stdin.take() {
        let mut req = String::with_capacity(MCP_INITIALIZE_REQ.len() + 1);
        req.push_str(MCP_INITIALIZE_REQ);
        req.push('\n');
        let _ = timeout(PROBE_TIMEOUT, stdin.write_all(req.as_bytes())).await;
        let _ = timeout(PROBE_TIMEOUT, stdin.flush()).await;
        drop(stdin);
    }
    let stdout = child.stdout.take()?;
    let mut reader = tokio::io::BufReader::new(stdout);
    let mut line = String::new();
    let read_ok = timeout(PROBE_TIMEOUT, reader.read_line(&mut line))
        .await
        .ok()?
        .ok()?;
    let _ = child.kill().await;
    if read_ok == 0 {
        return None;
    }
    parse_initialize_version(&line)
}

fn parse_initialize_version(line: &str) -> Option<String> {
    let value: Value = serde_json::from_str(line.trim()).ok()?;
    let raw = value
        .get("result")?
        .get("serverInfo")?
        .get("version")?
        .as_str()?;
    version::normalize_semver(raw)
}

pub async fn latest_release(force_refresh: bool) -> Option<DocsiftRelease> {
    let cache = RELEASE_CACHE.get_or_init(|| Mutex::new(None));
    if !force_refresh {
        if let Ok(guard) = cache.lock() {
            if let Some(entry) = guard.as_ref() {
                let ttl = if entry.release.is_some() {
                    CACHE_OK_TTL
                } else {
                    CACHE_ERR_TTL
                };
                if entry.checked_at.elapsed() < ttl {
                    return entry.release.clone();
                }
            }
        }
    }

    let fetched = fetch_latest_release().await;
    if let Ok(mut guard) = cache.lock() {
        *guard = Some(CachedRelease {
            release: fetched.clone(),
            checked_at: Instant::now(),
        });
    }
    fetched
}

async fn fetch_latest_release() -> Option<DocsiftRelease> {
    let client = reqwest::Client::builder()
        .timeout(API_TIMEOUT)
        .user_agent("mutis-ai-hub")
        .build()
        .ok()?;
    let response = client
        .get(RELEASE_API)
        .header(reqwest::header::ACCEPT, "application/vnd.github+json")
        .send()
        .await
        .ok()?;
    if !response.status().is_success() {
        return None;
    }
    let payload = response.json::<GithubRelease>().await.ok()?;
    select_windows_release(&payload)
}

fn select_windows_release(payload: &GithubRelease) -> Option<DocsiftRelease> {
    if payload.draft || payload.prerelease {
        return None;
    }
    let version = version::normalize_semver(&payload.tag_name)?;
    let asset = payload
        .assets
        .iter()
        .find(|asset| {
            let lower = asset.name.to_ascii_lowercase();
            lower.ends_with("-windows-x64.zip")
                && asset.browser_download_url.starts_with(RELEASE_DOWNLOAD_PREFIX)
        })
        .or_else(|| {
            payload.assets.iter().find(|asset| {
                let lower = asset.name.to_ascii_lowercase();
                lower.contains("windows")
                    && lower.ends_with(".zip")
                    && asset.browser_download_url.starts_with(RELEASE_DOWNLOAD_PREFIX)
            })
        })?;
    Some(DocsiftRelease {
        version,
        tag: payload.tag_name.trim().to_owned(),
        asset_name: asset.name.clone(),
        download_url: asset.browser_download_url.clone(),
    })
}

/// Downloads the latest `docsift` Windows x64 zip from GitHub Releases into a versioned directory
/// under `tools_root` (so an active `docsift.exe` process does not block upgrades on Windows),
/// verifies it responds to MCP `initialize`, and returns `(version, exe_path)`.
pub async fn install_latest(
    tx: &mpsc::Sender<Result<String, String>>,
    token: CancellationToken,
    tools_root: PathBuf,
) -> Result<(String, PathBuf), String> {
    if !cfg!(windows) {
        return Err("Tự động tải docsift hiện chỉ hỗ trợ trên Windows.".to_owned());
    }

    let _ = tx
        .send(Ok(format!(
            "Đang kiểm tra bản phát hành mới nhất từ GitHub ({REPO})..."
        )))
        .await;

    let release = tokio::select! {
        _ = token.cancelled() => return Err("Đã dừng".to_owned()),
        rel = latest_release(true) => rel,
    }
    .ok_or_else(|| {
        "Không lấy được thông tin bản phát hành mới nhất của docsift từ GitHub.".to_owned()
    })?;

    let _ = tx
        .send(Ok(format!(
            "Tìm thấy docsift v{} ({}). Đang tải xuống...",
            release.version, release.asset_name
        )))
        .await;

    std::fs::create_dir_all(&tools_root)
        .map_err(|error| format!("Không tạo được thư mục {}: {error}", tools_root.display()))?;

    let run_id = uuid::Uuid::new_v4().simple().to_string();
    let short_id = &run_id[..8];
    let zip_path = tools_root.join(format!(".download-{short_id}.zip"));
    let stage_dir = tools_root.join(format!(".stage-{short_id}"));

    let outcome = async {
        download_zip(&release.download_url, &zip_path, &token).await?;
        let _ = tx.send(Ok("Đang giải nén gói docsift...".to_owned())).await;
        extract_zip(&zip_path, &stage_dir, &token).await?;

        let (staged_exe, staged_pdfium) = find_extracted_binaries(&stage_dir)
            .ok_or_else(|| "Gói tải về thiếu docsift.exe hoặc pdfium.dll.".to_owned())?;

        let _ = tx
            .send(Ok("Đang kiểm tra docsift.exe vừa tải...".to_owned()))
            .await;
        let probed = run_initialize_probe(&staged_exe).await.ok_or_else(|| {
            "docsift.exe vừa tải không phản hồi MCP initialize hợp lệ.".to_owned()
        })?;
        let installed_version = if probed.is_empty() {
            release.version.clone()
        } else {
            probed
        };

        let target_dir = prepare_version_dir(&tools_root, &installed_version, short_id)?;
        let source_dir = staged_exe
            .parent()
            .unwrap_or(stage_dir.as_path())
            .to_path_buf();
        copy_dir_contents(&source_dir, &target_dir)?;

        let final_exe = target_dir.join("docsift.exe");
        let final_pdfium = target_dir.join("pdfium.dll");
        if !final_exe.is_file() || !final_pdfium.is_file() {
            // Ensure both required files exist in target_dir even if zip layout placed them separately.
            if !final_exe.is_file() {
                std::fs::copy(&staged_exe, &final_exe).map_err(|e| e.to_string())?;
            }
            if !final_pdfium.is_file() {
                std::fs::copy(&staged_pdfium, &final_pdfium).map_err(|e| e.to_string())?;
            }
        }

        prune_old_versions(&tools_root, &target_dir);
        invalidate_cache();

        let _ = tx
            .send(Ok(format!(
                "Đã cài xong docsift v{installed_version} tại {}",
                final_exe.display()
            )))
            .await;
        Ok((installed_version, final_exe))
    }
    .await;

    let _ = std::fs::remove_file(&zip_path);
    let _ = std::fs::remove_dir_all(&stage_dir);
    outcome
}

async fn download_zip(
    url: &str,
    dest: &Path,
    token: &CancellationToken,
) -> Result<(), String> {
    if !url.starts_with(RELEASE_DOWNLOAD_PREFIX) {
        return Err("Đường dẫn tải docsift không thuộc kho phát hành chính thức.".to_owned());
    }
    let client = reqwest::Client::builder()
        .timeout(DOWNLOAD_TIMEOUT)
        .user_agent("mutis-ai-hub")
        .build()
        .map_err(|error| format!("Không khởi tạo được HTTP client: {error}"))?;
    let response = tokio::select! {
        _ = token.cancelled() => return Err("Đã dừng".to_owned()),
        resp = client.get(url).send() => resp.map_err(|error| format!("Lỗi tải docsift: {error}"))?,
    };
    if !response.status().is_success() {
        return Err(format!("GitHub trả về mã lỗi HTTP {}.", response.status()));
    }
    let mut file = tokio::fs::File::create(dest)
        .await
        .map_err(|error| format!("Không tạo được tệp tạm: {error}"))?;
    let mut stream = response.bytes_stream();
    let mut written: u64 = 0;
    loop {
        let next = tokio::select! {
            _ = token.cancelled() => return Err("Đã dừng".to_owned()),
            item = stream.next() => item,
        };
        let Some(chunk) = next else {
            break;
        };
        let bytes = chunk.map_err(|error| format!("Lỗi đọc dữ liệu tải xuống: {error}"))?;
        written = written.saturating_add(bytes.len() as u64);
        if written > MAX_ZIP_BYTES {
            return Err("Gói docsift vượt quá giới hạn dung lượng cho phép.".to_owned());
        }
        file.write_all(&bytes)
            .await
            .map_err(|error| format!("Không ghi được tệp tạm: {error}"))?;
    }
    file.flush()
        .await
        .map_err(|error| format!("Không lưu được tệp tạm: {error}"))?;
    Ok(())
}

async fn extract_zip(
    zip_path: &Path,
    stage_dir: &Path,
    token: &CancellationToken,
) -> Result<(), String> {
    std::fs::create_dir_all(stage_dir)
        .map_err(|error| format!("Không tạo được thư mục tạm giải nén: {error}"))?;

    let mut cmd = tokio::process::Command::new("powershell.exe");
    #[cfg(windows)]
    cmd.creation_flags(0x0800_0000);
    cmd.args([
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Expand-Archive -LiteralPath $env:DOCSIFT_ZIP -DestinationPath $env:DOCSIFT_DEST -Force",
    ])
    .env("DOCSIFT_ZIP", zip_path)
    .env("DOCSIFT_DEST", stage_dir)
    .stdout(Stdio::piped())
    .stderr(Stdio::piped())
    .kill_on_drop(true);

    let mut child = cmd
        .spawn()
        .map_err(|error| format!("Không chạy được PowerShell để giải nén: {error}"))?;

    let status = tokio::select! {
        _ = token.cancelled() => {
            crate::providers::cli_support::terminate_child_tree(&mut child).await;
            return Err("Đã dừng".to_owned());
        }
        result = child.wait() => result.map_err(|error| format!("Lỗi giải nén zip: {error}"))?,
    };
    if !status.success() {
        return Err(format!("Giải nén docsift thất bại ({status})."));
    }
    Ok(())
}

fn find_extracted_binaries(root: &Path) -> Option<(PathBuf, PathBuf)> {
    let mut exe = None;
    let mut pdfium = None;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
                if name.eq_ignore_ascii_case("docsift.exe") && exe.is_none() {
                    exe = Some(path);
                } else if name.eq_ignore_ascii_case("pdfium.dll") && pdfium.is_none() {
                    pdfium = Some(path);
                }
            }
        }
    }
    Some((exe?, pdfium?))
}

fn prepare_version_dir(
    tools_root: &Path,
    version: &str,
    short_id: &str,
) -> Result<PathBuf, String> {
    let safe_version: String = version
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric() || *ch == '.' || *ch == '-' || *ch == '_')
        .collect();
    let folder = if safe_version.is_empty() {
        short_id.to_owned()
    } else {
        safe_version
    };
    let preferred = tools_root.join(&folder);
    if preferred.exists() {
        if std::fs::remove_dir_all(&preferred).is_ok() {
            std::fs::create_dir_all(&preferred).map_err(|e| e.to_string())?;
            return Ok(preferred);
        }
        let fallback = tools_root.join(format!("{folder}-{short_id}"));
        std::fs::create_dir_all(&fallback).map_err(|e| e.to_string())?;
        return Ok(fallback);
    }
    std::fs::create_dir_all(&preferred).map_err(|e| e.to_string())?;
    Ok(preferred)
}

fn copy_dir_contents(src: &Path, dst: &Path) -> Result<(), String> {
    std::fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    let entries = std::fs::read_dir(src).map_err(|e| e.to_string())?;
    for entry in entries {
        let entry = entry.map_err(|e| e.to_string())?;
        let from = entry.path();
        let to = dst.join(entry.file_name());
        if from.is_dir() {
            copy_dir_contents(&from, &to)?;
        } else {
            std::fs::copy(&from, &to)
                .map_err(|error| format!("Không sao chép được {}: {error}", from.display()))?;
        }
    }
    Ok(())
}

fn prune_old_versions(tools_root: &Path, keep_dir: &Path) {
    let Ok(entries) = std::fs::read_dir(tools_root) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path == keep_dir {
            continue;
        }
        if let Some(name) = path.file_name().and_then(|n| n.to_str()) {
            if name.starts_with('.') {
                continue;
            }
        }
        if path.is_dir() {
            let _ = std::fs::remove_dir_all(&path);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_version_from_mcp_initialize_reply() {
        let line = r#"{"id":1,"jsonrpc":"2.0","result":{"capabilities":{"tools":{}},"protocolVersion":"2024-11-05","serverInfo":{"name":"docsift","version":"0.1.3"}}}"#;
        assert_eq!(parse_initialize_version(line), Some("0.1.3".into()));
        assert_eq!(
            parse_initialize_version(r#"{"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"version":"v1.2.0"}}}"#),
            Some("1.2.0".into())
        );
        assert_eq!(parse_initialize_version("not-json"), None);
        assert_eq!(
            parse_initialize_version(r#"{"jsonrpc":"2.0","id":1,"result":{"serverInfo":{"version":"invalid"}}}"#),
            None
        );
    }

    #[test]
    fn selects_official_windows_zip_from_github_release() {
        let release = GithubRelease {
            tag_name: "v0.1.4".into(),
            draft: false,
            prerelease: false,
            assets: vec![
                GithubAsset {
                    name: "docsift-v0.1.4-linux-x64.tar.gz".into(),
                    browser_download_url: "https://github.com/HCodi24/docsift_mcp/releases/download/v0.1.4/docsift-v0.1.4-linux-x64.tar.gz".into(),
                },
                GithubAsset {
                    name: "docsift-v0.1.4-windows-x64.zip".into(),
                    browser_download_url: "https://github.com/HCodi24/docsift_mcp/releases/download/v0.1.4/docsift-v0.1.4-windows-x64.zip".into(),
                },
            ],
        };
        let picked = select_windows_release(&release).expect("windows release asset");
        assert_eq!(picked.version, "0.1.4");
        assert_eq!(picked.asset_name, "docsift-v0.1.4-windows-x64.zip");

        let untrusted = GithubRelease {
            tag_name: "v0.1.4".into(),
            draft: false,
            prerelease: false,
            assets: vec![GithubAsset {
                name: "docsift-v0.1.4-windows-x64.zip".into(),
                browser_download_url: "https://evil.example/docsift-v0.1.4-windows-x64.zip".into(),
            }],
        };
        assert!(select_windows_release(&untrusted).is_none());

        let prerelease = GithubRelease {
            prerelease: true,
            ..release
        };
        assert!(select_windows_release(&prerelease).is_none());
    }

    #[test]
    fn finds_binaries_at_root_or_nested_folder() {
        let dir = std::env::temp_dir().join(format!("mutis-docsift-find-{}", uuid::Uuid::new_v4()));
        let nested = dir.join("docsift-v0.1.3-windows-x64");
        std::fs::create_dir_all(&nested).unwrap();
        let exe = nested.join("docsift.exe");
        let dll = nested.join("pdfium.dll");
        std::fs::write(&exe, b"exe").unwrap();
        std::fs::write(&dll, b"dll").unwrap();

        let (found_exe, found_dll) = find_extracted_binaries(&dir).expect("both files");
        assert_eq!(found_exe, exe);
        assert_eq!(found_dll, dll);
        std::fs::remove_dir_all(dir).unwrap();
    }
}

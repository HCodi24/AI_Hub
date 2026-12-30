use super::status::{ActionView, Card};
use crate::{
    app::AppState,
    config::{self, McpServerConfig, SPACE_SERVER},
};
use anyhow::{ensure, Context, Result};
use serde::Deserialize;
use std::{
    fs,
    io::Read,
    path::{Path, PathBuf},
    time::Duration,
};
use tokio_util::sync::CancellationToken;

#[derive(Deserialize, PartialEq)]
struct Pins {
    version: String,
    exe: String,
    dll: String,
    model: String,
    url: String,
}
const SPEC: &str = include_str!("../../../scripts/spacesift.json");
fn pins() -> Pins {
    serde_json::from_str(SPEC).unwrap()
}
fn bundle() -> Result<PathBuf> {
    let name = format!("spacesift-{}-windows-x64.zip", pins().version);
    let path = std::env::current_exe()?
        .with_file_name("tools")
        .join("spacesift")
        .join(&name);
    #[cfg(debug_assertions)]
    if !path.exists() {
        return Ok(Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("target/spacesift")
            .join(name));
    }
    Ok(path)
}
struct Slots {
    active: Option<PathBuf>,
    next: PathBuf,
}
fn slots(path: &Path, s: Option<&McpServerConfig>) -> Result<Slots> {
    let root = crate::core::paths::data_dir(path)?.join("tools/spacesift");
    let a = root.join("a");
    let b = root.join("b");
    let active = [&a, &b]
        .into_iter()
        .find(|d| s.is_some_and(|s| Path::new(&s.command) == d.join("spacesift.exe")))
        .cloned();
    let next = if active.as_ref() == Some(&a) { b } else { a };
    Ok(Slots { active, next })
}
fn receipt(dir: &Path) -> Result<Pins> {
    Ok(serde_json::from_slice(&fs::read(
        dir.join("spacesift.json"),
    )?)?)
}
pub fn card(path: &Path, s: Option<&McpServerConfig>) -> Result<Card> {
    let Slots { active, next } = slots(path, s)?;
    let installed = active
        .as_deref()
        .and_then(|d| receipt(d).ok());
    let version = installed.as_ref().map(|p| p.version.clone());
    let mut actions = vec![];
    let mut add = |id, label, msg: &str| {
        actions.push(ActionView {
            id,
            label,
            command: msg.into(),
            modifies: r"%APPDATA%\ai-hub\tools\spacesift",
        })
    };
    let available = bundle()?.is_file();
    let mut update_version = None;
    if let Some(s) = s {
        if s.enabled {
            add("stop", "Tắt", "Tắt SpaceSift trong MSCAD")
        } else {
            add("start", "Bật", "Bật SpaceSift trong MSCAD")
        }
        if active.is_some() {
            if available && installed.as_ref() != Some(&pins()) {
                update_version = Some(pins().version);
                add("upgrade", "Cập nhật", "Cài gói đi kèm và giữ bản hiện tại")
            }
            if let Ok(prev) = receipt(&next) {
                add(
                    "rollback",
                    "Quay lui",
                    &format!("Chuyển sang SpaceSift {}", prev.version),
                )
            }
            add(
                "uninstall",
                "Gỡ cài đặt",
                "Gỡ hai bản do MutiS quản lý và trọng số đi kèm",
            );
        } else if available
            && Path::new(&s.command).ends_with("target/release/spacesift.exe")
            && s.env.is_empty()
            && s.args.len() == 3
            && s.args[0] == "serve"
            && s.args[1] == "--model"
        {
            add(
                "migrate",
                "Dùng gói nội bộ",
                "Thay cấu hình bản phát triển, giữ nguyên tệp nguồn. Có thể tải 27 MB trọng số.",
            )
        }
    } else if available {
        add("install", "Cài đặt", "Cài gói nội bộ và tải 27 MB trọng số")
    }
    Ok(Card {
        id: SPACE_SERVER,
        name: "SpaceSift",
        description: if s.is_some() && active.is_none() {
            "Phân tích ảnh cho MSCAD. Đang dùng bản bên ngoài MutiS."
        } else if !available && s.is_none() {
            "Bản MutiS này chưa kèm gói SpaceSift."
        } else {
            "Phân tích chiều sâu ảnh tham chiếu cho MSCAD trên máy. Bản nội bộ."
        },
        homepage: "",
        installed: s.is_some(),
        enabled: s.map(|s| s.enabled),
        codex: false,
        claude: false,
        folder_indexed: None,
        version,
        update_version,
        actions,
    })
}
fn check(data: &[u8], expected: &str) -> Result<()> {
    use ring::digest::{digest, SHA256};
    let hash: String = digest(&SHA256, data)
        .as_ref()
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    ensure!(hash == expected, "Sai SHA-256 SpaceSift");
    Ok(())
}
fn files(p: &Pins) -> [(&'static str, &str); 3] {
    [
        ("spacesift.exe", &p.exe),
        ("DirectML.dll", &p.dll),
        ("model.onnx", &p.model),
    ]
}
fn unpack(src: &Path, dest: &Path) -> Result<()> {
    let mut zip = zip::ZipArchive::new(fs::File::open(src)?)?;
    for (name, hash) in files(&pins()).into_iter().take(2) {
        let mut data = vec![];
        zip.by_name(name)?
            .take(64 * 1024 * 1024)
            .read_to_end(&mut data)?;
        check(&data, hash)?;
        fs::write(dest.join(name), data)?;
    }
    Ok(())
}
async fn weights(old: Option<&McpServerConfig>, local: &Path) -> Result<Vec<u8>> {
    let p = pins();
    let previous = old
        .and_then(|s| s.args.windows(2).find(|a| a[0] == "--model"))
        .map(|a| Path::new(&a[1]));
    for file in previous.into_iter().chain([local]) {
        if file.metadata().is_ok_and(|m| m.len() == 27_258_801) {
            let data = tokio::fs::read(file).await?;
            if check(&data, &p.model).is_ok() {
                return Ok(data);
            }
        }
    }
    let mut response = reqwest::Client::builder()
        .https_only(true)
        .timeout(Duration::from_secs(180))
        .build()?
        .get(p.url)
        .send()
        .await?
        .error_for_status()?;
    let mut data = vec![];
    while let Some(chunk) = response.chunk().await? {
        ensure!(data.len() + chunk.len() <= 27258801, "Trọng số quá lớn");
        data.extend_from_slice(&chunk);
    }
    check(&data, &p.model)?;
    Ok(data)
}
async fn probe(dir: &Path, p: &Pins) -> Result<()> {
    for (name, hash) in files(p) {
        check(&tokio::fs::read(dir.join(name)).await?, hash)?;
    }
    let mut cmd = tokio::process::Command::new(dir.join("spacesift.exe"));
    #[cfg(windows)]
    cmd.creation_flags(0x08000000);
    let out = tokio::time::timeout(
        Duration::from_secs(10),
        cmd.current_dir(dir)
            .kill_on_drop(true)
            .arg("--version")
            .output(),
    )
    .await??;
    ensure!(
        out.status.success()
            && String::from_utf8_lossy(&out.stdout).trim() == format!("spacesift {}", p.version),
        "Phiên bản SpaceSift không tương thích"
    );
    Ok(())
}
fn cleanup(dir: &Path) -> Result<()> {
    if !dir.exists() {
        return Ok(());
    }
    ensure!(
        dir.symlink_metadata()?.file_type().is_dir(),
        "Thư mục không hợp lệ"
    );
    for name in [
        "spacesift.exe",
        "DirectML.dll",
        "model.onnx",
        "spacesift.json",
    ] {
        let path = dir.join(name);
        if path.exists() {
            fs::remove_file(path)?;
        }
    }
    fs::remove_dir(dir)?;
    Ok(())
}
async fn prepare(
    next: &Path,
    old: Option<&McpServerConfig>,
    token: &CancellationToken,
) -> Result<()> {
    let stage = next.with_file_name(uuid::Uuid::new_v4().to_string());
    fs::create_dir_all(&stage)?;
    let result: Result<()> = async {
        let dest = stage.clone();
        tokio::task::spawn_blocking(move || unpack(&bundle()?, &dest)).await??;
        let local = next.with_file_name("model.onnx");
        let data =
            tokio::select! {_=token.cancelled()=>anyhow::bail!("Đã hủy"),r=weights(old,&local)=>r?};
        tokio::fs::write(stage.join("model.onnx"), data).await?;
        probe(&stage, &pins()).await?;
        fs::write(stage.join("spacesift.json"), SPEC)?;
        ensure!(!token.is_cancelled(), "Đã hủy");
        cleanup(next)?;
        // Windows can briefly retain the executable after the version probe exits.
        for attempt in 0..=10 {
            match fs::rename(&stage, next) {
                Ok(()) => break,
                Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied && attempt < 10 => {
                    tokio::time::sleep(Duration::from_millis(150)).await
                }
                Err(e) => return Err(e).context("Không thể chuyển gói sang thư mục cài đặt"),
            }
        }
        Ok(())
    }
    .await;
    if result.is_err() {
        let _ = cleanup(&stage);
    }
    result
}
pub async fn run(state: &AppState, action: &str, token: CancellationToken) -> Result<()> {
    let path = &state.config_path;
    let old = state
        .config
        .read()
        .await
        .mcp_servers
        .iter()
        .find(|s| s.name == SPACE_SERVER)
        .cloned();
    ensure!(
        card(path, old.as_ref())?
            .actions
            .iter()
            .any(|a| a.id == action),
        "Thao tác SpaceSift không khả dụng"
    );
    let Slots { active, next } = slots(path, old.as_ref())?;
    let mut server = old.clone();
    match action {
        "start" | "stop" => server.as_mut().context("Chưa cài")?.enabled = action == "start",
        "uninstall" => {
            fs::write(next.with_file_name("uninstalled"), b"")?;
            server = None;
        }
        "migrate" | "install" | "upgrade" | "rollback" => {
            if action == "rollback" {
                let previous = receipt(&next)?;
                // Retain approved manifests here when shipping a new version.
                ensure!(
                    [pins()].contains(&previous),
                    "Phiên bản quay lui chưa được xác minh"
                );
                probe(&next, &previous).await?
            } else {
                prepare(&next, old.as_ref(), &token).await?
            }
            server = Some(McpServerConfig {
                name: SPACE_SERVER.into(),
                command: next.join("spacesift.exe").to_string_lossy().into_owned(),
                args: vec![
                    "serve".into(),
                    "--model".into(),
                    next.join("model.onnx").to_string_lossy().into_owned(),
                ],
                enabled: old.as_ref().is_none_or(|s| s.enabled),
                ..Default::default()
            });
        }
        _ => anyhow::bail!("Thao tác không hợp lệ"),
    }
    let mut cfg = state.config.write().await;
    let current = cfg.mcp_servers.iter().find(|s| s.name == SPACE_SERVER);
    ensure!(
        serde_json::to_value(current)? == serde_json::to_value(&old)? && !token.is_cancelled(),
        "Đã hủy hoặc cấu hình đã thay đổi"
    );
    let mut updated = cfg.clone();
    updated.mcp_servers.retain(|s| s.name != SPACE_SERVER);
    updated.mcp_servers.extend(server);
    config::validate_mcp_servers(&updated.mcp_servers)?;
    config::save(path, &updated)?;
    *cfg = updated;
    if action == "uninstall" {
        cleanup(&next)?;
        cleanup(&active.context("Chưa cài")?)?;
    }
    Ok(())
}

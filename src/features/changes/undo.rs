//! Undo of one chat run. The folder is stored before and after the run in a private git repository under the data folder
//! (never the project's own), byte for byte, and only files still as the run left them are put back.
use crate::core::process::{configure_hidden, git_output, run_with_timeout};
use anyhow::{bail, Context, Result};
use serde::{Deserialize, Serialize};
use std::{
    hash::{Hash, Hasher},
    path::{Path, PathBuf},
    time::Duration,
};
use tokio::process::Command;

/// Git trees of the folder before and after a run.
#[derive(Clone, Debug, Deserialize, Serialize)]
pub struct Undo {
    pub before: String,
    pub after: String,
}

#[derive(Debug, Default, Serialize)]
pub struct Restored {
    pub restored: Vec<String>,
    /// Files changed again after the run (by the user or a later run), left as they are.
    pub skipped: Vec<String>,
}

struct Shadow {
    store: PathBuf,
    top: PathBuf,
    folder: PathBuf,
}

impl Shadow {
    /// `None` outside a git work tree: undo is not offered there, so a home or drive folder is never copied.
    /// shortcut: the store only grows (one per folder, never pruned), add a cleanup if its size becomes a problem.
    async fn open(config_path: &Path, folder: &Path) -> Result<Option<Self>> {
        let top = git_output(folder, &["rev-parse", "--show-toplevel"]).await?;
        if !top.status.success() {
            return Ok(None);
        }
        let top = PathBuf::from(String::from_utf8(top.stdout)?.trim());
        let mut hasher = std::collections::hash_map::DefaultHasher::new();
        folder.to_string_lossy().to_lowercase().hash(&mut hasher);
        let data = std::path::absolute(crate::core::paths::data_dir(config_path)?)?;
        let store = data.join("undo").join(format!("{:016x}", hasher.finish()));
        let shadow = Self { store, top, folder: folder.to_owned() };
        if !shadow.store.join("HEAD").is_file() {
            std::fs::create_dir_all(&shadow.store)?;
            let init = git_output(&shadow.store, &["init", "--bare", "-q", "."]).await?;
            if !init.status.success() {
                bail!("git init thất bại cho kho hoàn tác");
            }
            shadow.git(&["config", "core.bare", "false"]).await?;
        }
        std::fs::create_dir_all(shadow.store.join("info"))?;
        // Overrides the project's .gitattributes: no line-ending or filter conversion, the stored bytes are the file's bytes.
        std::fs::write(shadow.store.join("info/attributes"), "* -text -filter -ident -working-tree-encoding\n")?;
        let mut exclude = String::new();
        let own = git_output(folder, &["rev-parse", "--git-path", "info/exclude"]).await?;
        if own.status.success() {
            let path = folder.join(String::from_utf8_lossy(&own.stdout).trim());
            exclude = std::fs::read_to_string(path).unwrap_or_default();
        }
        // A data folder inside the project must not store itself.
        if let Ok(inside) = data.join("undo").strip_prefix(std::path::absolute(&shadow.top)?) {
            exclude.push_str(&format!("\n/{}/\n", inside.to_string_lossy().replace('\\', "/")));
        }
        std::fs::write(shadow.store.join("info/exclude"), exclude)?;
        Ok(Some(shadow))
    }

    async fn git(&self, args: &[&str]) -> Result<Vec<u8>> {
        let mut command = Command::new("git");
        command
            .arg("--git-dir")
            .arg(&self.store)
            .arg("--work-tree")
            .arg(&self.top)
            .args(["-c", "core.autocrlf=false", "-c", "core.safecrlf=false", "-c", "core.longpaths=true"])
            .args(args)
            .current_dir(&self.folder);
        configure_hidden(&mut command);
        let output = run_with_timeout(&mut command, Duration::from_secs(120)).await?;
        if !output.status.success() {
            bail!("git {}: {}", args[0], String::from_utf8_lossy(&output.stderr).trim());
        }
        Ok(output.stdout)
    }

    async fn tree(&self) -> Result<String> {
        self.git(&["add", "-A", "--", "."]).await?;
        Ok(String::from_utf8(self.git(&["write-tree"]).await?)?.trim().to_owned())
    }
}

/// The folder as it is now, or `None` when undo cannot be offered (not git, or git failed: logged).
pub async fn capture(config_path: &Path, folder: &Path) -> Option<String> {
    let tree = async {
        match Shadow::open(config_path, folder).await? {
            Some(shadow) => shadow.tree().await.map(Some),
            None => Ok(None),
        }
    };
    let tree: Result<Option<String>> = tree.await;
    tree.unwrap_or_else(|error| {
        eprintln!("Could not capture the folder for undo: {error:#}");
        None
    })
}

fn is_object_id(id: &str) -> bool {
    matches!(id.len(), 40 | 64) && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Puts back what the run changed. A file that no longer matches what the run left is never touched.
pub async fn restore(config_path: &Path, folder: &Path, undo: &Undo) -> Result<Restored> {
    if !is_object_id(&undo.before) || !is_object_id(&undo.after) {
        bail!("Dữ liệu hoàn tác không hợp lệ");
    }
    let shadow = Shadow::open(config_path, folder).await?.context("Thư mục không còn là kho git")?;
    let listing = shadow
        .git(&["diff-tree", "-r", "-z", "--no-renames", &undo.before, &undo.after])
        .await
        .context("Không còn dữ liệu để hoàn tác lượt này")?;
    let listing = String::from_utf8(listing).context("Tên tệp không phải UTF-8")?;
    let mut fields = listing.split('\0');
    let mut report = Restored::default();
    // Each change is ":<old mode> <new mode> <old id> <new id> <status>" followed by the path.
    while let (Some(header), Some(path)) = (fields.next(), fields.next()) {
        let parts: Vec<&str> = header.trim_start_matches(':').split(' ').collect();
        let [old_mode, new_mode, old_id, new_id, _] = parts[..] else {
            bail!("Không đọc được danh sách thay đổi");
        };
        let target = shadow.top.join(path);
        // Links and nested repositories are left alone.
        if [old_mode, new_mode].iter().any(|mode| matches!(*mode, "120000" | "160000")) {
            report.skipped.push(path.to_owned());
            continue;
        }
        let current = match std::fs::symlink_metadata(&target) {
            Ok(metadata) if metadata.is_file() => {
                let id = shadow.git(&["hash-object", "--no-filters", "--", &target.to_string_lossy()]).await?;
                Some(String::from_utf8(id)?.trim().to_owned())
            }
            Ok(_) => {
                report.skipped.push(path.to_owned());
                continue;
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => return Err(error).with_context(|| format!("Không đọc được {path}")),
        };
        let before = (old_mode != "000000").then_some(old_id);
        let after = (new_mode != "000000").then_some(new_id);
        if current.as_deref() == before {
            continue;
        }
        if current.as_deref() != after {
            report.skipped.push(path.to_owned());
            continue;
        }
        match before {
            None => std::fs::remove_file(&target).with_context(|| format!("Không xóa được {path}"))?,
            Some(id) => {
                let content = shadow.git(&["cat-file", "blob", id]).await?;
                if let Some(parent) = target.parent() {
                    std::fs::create_dir_all(parent)?;
                }
                std::fs::write(&target, content).with_context(|| format!("Không ghi được {path}"))?;
            }
        }
        report.restored.push(path.to_owned());
    }
    Ok(report)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn only_what_the_run_changed_and_nobody_touched_since_is_restored() {
        let root = std::env::temp_dir().join(format!("mutis-undo-{}", uuid::Uuid::new_v4()));
        let folder = root.join("project");
        std::fs::create_dir_all(&folder).unwrap();
        let folder = crate::core::text::strip_verbatim(folder.canonicalize().unwrap());
        assert!(git_output(&folder, &["init", "-q"]).await.unwrap().status.success());
        let write = |name: &str, text: &str| std::fs::write(folder.join(name), text).unwrap();
        let read = |name: &str| std::fs::read_to_string(folder.join(name)).unwrap();
        write(".gitignore", "secret.txt\n");
        write(".gitattributes", "* text=auto\n");
        write("edited.txt", "one\r\ntwo\r\n");
        write("deleted.txt", "keep me");
        write("later.txt", "v1");
        write("mine.txt", "mine before");
        write("secret.txt", "s1");
        let config = root.join("config.json");
        let before = capture(&config, &folder).await.unwrap();

        write("edited.txt", "changed");
        std::fs::remove_file(folder.join("deleted.txt")).unwrap();
        write("created.txt", "new");
        write("later.txt", "v2");
        write("secret.txt", "s2");
        let undo = Undo { before, after: capture(&config, &folder).await.unwrap() };
        // The user's own edits after the run.
        write("later.txt", "user edit");
        write("mine.txt", "mine after");

        let report = restore(&config, &folder, &undo).await.unwrap();
        assert_eq!(report.skipped, ["later.txt"]);
        assert_eq!(report.restored, ["created.txt", "deleted.txt", "edited.txt"]);
        assert_eq!(read("edited.txt"), "one\r\ntwo\r\n");
        assert_eq!(read("deleted.txt"), "keep me");
        assert!(!folder.join("created.txt").exists());
        assert_eq!((read("later.txt"), read("mine.txt"), read("secret.txt")), ("user edit".into(), "mine after".into(), "s2".into()));
        // Nothing of this reached the project's own repository.
        let objects = git_output(&folder, &["count-objects"]).await.unwrap();
        assert!(String::from_utf8_lossy(&objects.stdout).starts_with("0 objects"));
        // git marks object files read-only, which Windows refuses to delete: leaving the temp folder is fine.
        let _ = std::fs::remove_dir_all(root);
    }
}

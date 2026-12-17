//! Undo of one chat run. The folder is stored before and after the run in a private git repository under the data folder
//! (never the project's own), byte for byte, and only files still as the run left them are put back.
//! A folder that is not a repository itself but holds repositories (its direct subfolders with a `.git`) is handled per
//! repository: each one is stored and restored on its own, and the pair of snapshots is one `name<TAB>tree` line per repository.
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
    /// `None` outside a git work tree: undo is not offered there, so a home or drive folder is never copied
    /// (only repositories directly below it are, see `capture_nested`).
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

/// Most repositories taken from one non-repository folder; the rest are left out of undo.
const MAX_NESTED_REPOS: usize = 24;

/// The folder as it is now, or `None` when undo cannot be offered (no git in it or directly below it, or git failed: logged).
pub async fn capture(config_path: &Path, folder: &Path) -> Option<String> {
    match capture_repo(config_path, folder).await {
        Some(Some(tree)) => Some(tree),
        Some(None) => capture_nested(config_path, folder).await,
        None => None,
    }
}

/// `Some(None)` when the folder is not inside a git work tree, `None` when git failed (logged).
async fn capture_repo(config_path: &Path, folder: &Path) -> Option<Option<String>> {
    let tree = async {
        match Shadow::open(config_path, folder).await? {
            Some(shadow) => shadow.tree().await.map(Some),
            None => Ok(None),
        }
    };
    let tree: Result<Option<String>> = tree.await;
    match tree {
        Ok(tree) => Some(tree),
        Err(error) => {
            eprintln!("Could not capture {} for undo: {error:#}", folder.display());
            None
        }
    }
}

/// A name that is one folder, never a path out of the parent.
pub(super) fn is_plain_name(name: &str) -> bool {
    !name.is_empty() && name != "." && name != ".." && !name.contains(['/', '\\', '\t', '\n', '\r'])
}

/// Direct subfolders of `folder` that contain a `.git` entry, sorted and capped at `MAX_NESTED_REPOS`.
pub(super) fn nested_repo_names(folder: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(folder) else { return Vec::new() };
    let mut names: Vec<String> = entries
        .filter_map(|entry| entry.ok())
        .filter(|entry| entry.path().is_dir() && entry.path().join(".git").exists())
        .filter_map(|entry| entry.file_name().into_string().ok())
        .filter(|name| is_plain_name(name))
        .collect();
    names.sort();
    names.truncate(MAX_NESTED_REPOS);
    names
}

/// One `name<TAB>tree` line per direct subfolder that is a git repository, or `None` when there is none.
async fn capture_nested(config_path: &Path, folder: &Path) -> Option<String> {
    let names = nested_repo_names(folder);
    if names.is_empty() {
        return None;
    }
    let mut lines = Vec::new();
    for name in names {
        if let Some(Some(tree)) = capture_repo(config_path, &folder.join(&name)).await {
            lines.push(format!("{name}\t{tree}"));
        }
    }
    (!lines.is_empty()).then(|| lines.join("\n"))
}

/// The repositories of a snapshot made by `capture_nested`, or `None` when it is a single tree id.
fn parse_nested(snapshot: &str) -> Option<std::collections::BTreeMap<&str, &str>> {
    let mut repos = std::collections::BTreeMap::new();
    for line in snapshot.lines() {
        let (name, tree) = line.split_once('\t')?;
        if !is_plain_name(name) || !is_object_id(tree) {
            return None;
        }
        repos.insert(name, tree);
    }
    (!repos.is_empty()).then_some(repos)
}

fn is_object_id(id: &str) -> bool {
    matches!(id.len(), 40 | 64) && id.bytes().all(|byte| byte.is_ascii_hexdigit())
}

/// Puts back what the run changed. A file that no longer matches what the run left is never touched.
pub async fn restore(config_path: &Path, folder: &Path, undo: &Undo) -> Result<Restored> {
    let (Some(before), Some(after)) = (parse_nested(&undo.before), parse_nested(&undo.after)) else {
        return restore_repo(config_path, folder, undo).await;
    };
    let mut report = Restored::default();
    for (name, before) in before {
        // A repository that is new or gone since the run has no pair to compare.
        let Some(after) = after.get(name).filter(|after| **after != before) else { continue };
        let part = Undo { before: before.to_owned(), after: (*after).to_owned() };
        match restore_repo(config_path, &folder.join(name), &part).await {
            Ok(part) => {
                report.restored.extend(part.restored.into_iter().map(|path| format!("{name}/{path}")));
                report.skipped.extend(part.skipped.into_iter().map(|path| format!("{name}/{path}")));
            }
            Err(error) => {
                eprintln!("Could not undo {name}: {error:#}");
                report.skipped.push(format!("{name}/"));
            }
        }
    }
    Ok(report)
}

async fn restore_repo(config_path: &Path, folder: &Path, undo: &Undo) -> Result<Restored> {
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

    #[tokio::test]
    async fn a_folder_that_is_not_a_repository_is_undone_per_repository_below_it() {
        let root = std::env::temp_dir().join(format!("mutis-undo-{}", uuid::Uuid::new_v4()));
        let folder = root.join("workspace");
        std::fs::create_dir_all(folder.join("plain")).unwrap();
        let folder = crate::core::text::strip_verbatim(folder.canonicalize().unwrap());
        for name in ["api", "web"] {
            std::fs::create_dir_all(folder.join(name)).unwrap();
            assert!(git_output(&folder.join(name), &["init", "-q"]).await.unwrap().status.success());
            std::fs::write(folder.join(name).join("a.txt"), "one").unwrap();
        }
        std::fs::write(folder.join("plain").join("b.txt"), "not in a repository").unwrap();
        let config = root.join("config.json");
        let before = capture(&config, &folder).await.unwrap();
        assert_eq!(before.lines().count(), 2);

        std::fs::write(folder.join("api").join("a.txt"), "two").unwrap();
        std::fs::write(folder.join("web").join("new.txt"), "new").unwrap();
        std::fs::write(folder.join("plain").join("b.txt"), "changed").unwrap();
        let undo = Undo { before, after: capture(&config, &folder).await.unwrap() };
        std::fs::write(folder.join("web").join("a.txt"), "user edit").unwrap();

        let report = restore(&config, &folder, &undo).await.unwrap();
        assert_eq!(report.restored, ["api/a.txt", "web/new.txt"]);
        assert_eq!(std::fs::read_to_string(folder.join("api").join("a.txt")).unwrap(), "one");
        assert!(!folder.join("web").join("new.txt").exists());
        assert_eq!(std::fs::read_to_string(folder.join("plain").join("b.txt")).unwrap(), "changed");
        let _ = std::fs::remove_dir_all(root);
    }
}

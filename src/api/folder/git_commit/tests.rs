use super::diff::{file_diff_in_repo, list_status_files};
use super::history::{commit_file_diff_in_repo, list_commit_files, list_commit_history};
use super::ops::{expand_rename_pathspecs, stage_and_commit};
use super::*;
use std::fs;
use std::process::Command as StdCommand;

struct TempRoot(PathBuf);

impl TempRoot {
    fn new() -> Self {
        let path = std::env::temp_dir()
            .join(format!("mutis-git-commit-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempRoot {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn git(dir: &Path, args: &[&str]) -> String {
    let output = StdCommand::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git");
    assert!(
        output.status.success(),
        "git {:?} failed: {}",
        args,
        String::from_utf8_lossy(&output.stderr)
    );
    String::from_utf8_lossy(&output.stdout).trim().to_owned()
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-b", "main"]);
    git(dir, &["config", "user.email", "test@example.com"]);
    git(dir, &["config", "user.name", "Test"]);
}

#[tokio::test]
async fn status_and_diff_report_modified_and_untracked_files() {
    let root = TempRoot::new();
    let repo = root.0.join("repo");
    init_repo(&repo);
    fs::write(repo.join("tracked.txt"), "line1\n").unwrap();
    git(&repo, &["add", "tracked.txt"]);
    git(&repo, &["commit", "-m", "init"]);

    fs::write(repo.join("tracked.txt"), "line1\nline2\n").unwrap();
    fs::write(repo.join("new.txt"), "hello\nworld\n").unwrap();
    fs::write(repo.join("bin.dat"), [0u8, 1, 2, 3]).unwrap();

    let (files, truncated) = list_status_files(&repo).await;
    assert!(!truncated);
    assert_eq!(files.len(), 3);
    assert!(files.iter().any(|f| f.path == "tracked.txt" && f.status == "modified"));
    assert!(files.iter().any(|f| f.path == "new.txt" && f.status == "untracked"));

    let (tracked_diff, binary, _) = file_diff_in_repo(&repo, "tracked.txt").await.unwrap();
    assert!(!binary);
    assert!(tracked_diff.contains("+line2"));

    let (untracked_diff, binary, _) = file_diff_in_repo(&repo, "new.txt").await.unwrap();
    assert!(!binary);
    assert!(untracked_diff.contains("+++ b/new.txt"));
    assert!(untracked_diff.contains("+hello"));

    let (_, is_binary, _) = file_diff_in_repo(&repo, "bin.dat").await.unwrap();
    assert!(is_binary);
}

#[tokio::test]
async fn selective_commit_only_commits_checked_files_and_preserves_others() {
    let root = TempRoot::new();
    let repo = root.0.join("repo");
    init_repo(&repo);
    fs::write(repo.join("a.txt"), "a0\n").unwrap();
    fs::write(repo.join("b.txt"), "b0\n").unwrap();
    fs::write(repo.join("c.txt"), "c0\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-m", "init"]);

    // Modify a, b, c; pre-stage c; create untracked d; commit only a + d.
    fs::write(repo.join("a.txt"), "a1\n").unwrap();
    fs::write(repo.join("b.txt"), "b1\n").unwrap();
    fs::write(repo.join("c.txt"), "c1\n").unwrap();
    git(&repo, &["add", "c.txt"]);
    fs::write(repo.join("d.txt"), "d1\n").unwrap();

    let pathspecs = expand_rename_pathspecs(&repo, &["a.txt".to_owned(), "d.txt".to_owned()]).await;
    stage_and_commit(&repo, "Commit tiếng Việt\n\nChi tiết", &pathspecs)
        .await
        .unwrap();

    let committed = git(&repo, &["show", "--name-only", "--format=%s", "HEAD"]);
    assert!(committed.contains("Commit tiếng Việt"));
    assert!(committed.contains("a.txt"));
    assert!(committed.contains("d.txt"));
    assert!(!committed.contains("b.txt"));
    assert!(!committed.contains("c.txt"));

    // b.txt stays unstaged modified, c.txt stays staged!
    let (remaining, _) = list_status_files(&repo).await;
    assert_eq!(remaining.len(), 2);
    assert!(remaining.iter().any(|f| f.path == "b.txt" && !f.staged && f.unstaged));
    assert!(remaining.iter().any(|f| f.path == "c.txt" && f.staged));
}

#[tokio::test]
async fn commit_works_on_unborn_repo_before_first_commit() {
    let root = TempRoot::new();
    let repo = root.0.join("unborn");
    init_repo(&repo);
    fs::write(repo.join("first.txt"), "hello\n").unwrap();
    fs::write(repo.join("skip.txt"), "later\n").unwrap();

    stage_and_commit(&repo, "Initial commit", &["first.txt".to_owned()])
        .await
        .unwrap();

    let committed = git(&repo, &["show", "--name-only", "--format=%s", "HEAD"]);
    assert!(committed.contains("Initial commit"));
    assert!(committed.contains("first.txt"));
    assert!(!committed.contains("skip.txt"));
}

#[tokio::test]
async fn commit_and_push_updates_bare_remote_and_sets_upstream() {
    let root = TempRoot::new();
    let remote = root.0.join("remote.git");
    fs::create_dir_all(&remote).unwrap();
    git(&remote, &["init", "--bare"]);

    let repo = root.0.join("local");
    init_repo(&repo);
    git(&repo, &["remote", "add", "origin", remote.to_str().unwrap()]);
    fs::write(repo.join("README.md"), "v1\n").unwrap();

    let Json(resp) = git_commit(Json(CommitGitRequest {
        path: repo.to_string_lossy().into_owned(),
        message: "Add README".to_owned(),
        files: vec!["README.md".to_owned()],
        push: true,
    }))
    .await
    .unwrap();

    assert_eq!(resp["committed"], json!(true));
    assert_eq!(resp["pushed"], json!(true));
    assert_eq!(resp["pushError"], json!(null));
    assert_eq!(resp["branchInfo"]["ahead"], json!(0));
    assert_eq!(resp["branchInfo"]["dirtyCount"], json!(0));
    assert_eq!(resp["branchInfo"]["upstream"], json!("origin/main"));

    // Verify remote actually received the commit.
    let remote_log = git(&remote, &["log", "--format=%s", "refs/heads/main"]);
    assert_eq!(remote_log, "Add README");
}

#[tokio::test]
async fn push_rejects_non_fast_forward_without_force() {
    let root = TempRoot::new();
    let remote = root.0.join("remote.git");
    fs::create_dir_all(&remote).unwrap();
    git(&remote, &["init", "--bare", "-b", "main"]);

    let repo1 = root.0.join("repo1");
    init_repo(&repo1);
    git(&repo1, &["remote", "add", "origin", remote.to_str().unwrap()]);
    fs::write(repo1.join("f.txt"), "base\n").unwrap();
    git(&repo1, &["add", "."]);
    git(&repo1, &["commit", "-m", "base"]);
    git(&repo1, &["push", "-u", "origin", "main"]);

    // Clone repo2 and push a newer commit onto main.
    let repo2 = root.0.join("repo2");
    git(&root.0, &["clone", "-b", "main", remote.to_str().unwrap(), repo2.to_str().unwrap()]);
    git(&repo2, &["config", "user.email", "test@example.com"]);
    git(&repo2, &["config", "user.name", "Test"]);
    fs::write(repo2.join("f.txt"), "remote-change\n").unwrap();
    git(&repo2, &["add", "."]);
    git(&repo2, &["commit", "-m", "remote commit"]);
    git(&repo2, &["push", "origin", "main"]);

    // Local commit in repo1, then Commit & Push: commit succeeds, push fails clearly.
    fs::write(repo1.join("local.txt"), "local\n").unwrap();
    let Json(resp) = git_commit(Json(CommitGitRequest {
        path: repo1.to_string_lossy().into_owned(),
        message: "local commit".to_owned(),
        files: vec!["local.txt".to_owned()],
        push: true,
    }))
    .await
    .unwrap();

    assert_eq!(resp["committed"], json!(true));
    assert_eq!(resp["pushed"], json!(false));
    let err = resp["pushError"].as_str().unwrap_or("");
    assert!(err.contains("Pull"), "unexpected pushError: {err}");
}

#[tokio::test]
async fn history_and_commit_files_handle_unborn_root_and_rename() {
    let root = TempRoot::new();
    let repo = root.0.join("hist");
    init_repo(&repo);

    // Unborn repo returns empty history without error.
    let empty = list_commit_history(&repo, 20).await.unwrap();
    assert!(empty.is_empty());

    fs::write(repo.join("alpha.txt"), "one\ntwo\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-m", "First commit\n\nDetailed body"]);
    let first_hash = git(&repo, &["rev-parse", "HEAD"]);

    git(&repo, &["mv", "alpha.txt", "beta.txt"]);
    fs::write(repo.join("beta.txt"), "one\ntwo\nthree\n").unwrap();
    git(&repo, &["add", "."]);
    git(&repo, &["commit", "-m", "Rename and update"]);
    let second_hash = git(&repo, &["rev-parse", "HEAD"]);

    let commits = list_commit_history(&repo, 20).await.unwrap();
    assert_eq!(commits.len(), 2);
    assert_eq!(commits[0].hash, second_hash);
    assert_eq!(commits[0].subject, "Rename and update");
    assert_eq!(commits[1].hash, first_hash);
    assert_eq!(commits[1].subject, "First commit");
    assert_eq!(commits[1].body, "Detailed body");

    let (root_files, _) = list_commit_files(&repo, &first_hash).await.unwrap();
    assert_eq!(root_files.len(), 1);
    assert_eq!(root_files[0].path, "alpha.txt");
    assert_eq!(root_files[0].status, "added");

    let (rename_files, _) = list_commit_files(&repo, &second_hash).await.unwrap();
    assert_eq!(rename_files.len(), 1);
    assert_eq!(rename_files[0].path, "beta.txt");
    assert_eq!(rename_files[0].old_path.as_deref(), Some("alpha.txt"));
    assert_eq!(rename_files[0].status, "renamed");

    let (diff, binary, _) = commit_file_diff_in_repo(
        &repo,
        &second_hash,
        "beta.txt",
        Some("alpha.txt"),
    )
    .await
    .unwrap();
    assert!(!binary);
    assert!(diff.contains("+three"), "unexpected commit diff: {diff}");
}

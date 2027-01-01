use super::discovery::{discover_repos_in_dir, discover_repos_with_probe, probe_work_tree_with, WorkTreeProbe};
use super::merge::{merge_in_progress, merge_pull_branch_in_worktree};
use super::ops::{fetch_branch_in_worktree, pull_branch_in_worktree, switch_branch_in_worktree};
use super::status::{git_branch_info, parse_porcelain_summary};
use super::*;
use axum::http::StatusCode;
use std::fs;
use std::process::Command;

struct TempRoot(PathBuf);

impl TempRoot {
    fn new() -> Self {
        let path = std::env::temp_dir()
            .join(format!("mutis-git-branch-{}", uuid::Uuid::new_v4()));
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
    let output = Command::new("git")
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

fn git_try(dir: &Path, args: &[&str]) -> std::process::Output {
    Command::new("git")
        .args(args)
        .current_dir(dir)
        .output()
        .expect("git")
}

fn init_repo(dir: &Path) {
    fs::create_dir_all(dir).unwrap();
    git(dir, &["init", "-q", "-b", "main"]);
}

fn commit_file(dir: &Path, file: &str, message: &str) {
    fs::write(dir.join(file), message).unwrap();
    git(dir, &["add", "--", file]);
    git(
        dir,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-q",
            "--no-verify",
            "-m",
            message,
        ],
    );
}

fn commit(dir: &Path, message: &str) {
    commit_file(dir, "file.txt", message);
}

struct RemoteFixture {
    bare: PathBuf,
    seed: PathBuf,
    local: PathBuf,
}

fn init_remote_fixture(root: &Path) -> RemoteFixture {
    let bare = root.join("origin.git");
    fs::create_dir_all(&bare).unwrap();
    git(&bare, &["init", "--bare", "-q", "-b", "main"]);

    let seed = root.join("seed");
    init_repo(&seed);
    commit(&seed, "initial");
    git(&seed, &["remote", "add", "origin", bare.to_str().unwrap()]);
    git(&seed, &["push", "-q", "-u", "origin", "main"]);

    let local = root.join("local");
    git(
        root,
        &["clone", "-q", bare.to_str().unwrap(), local.to_str().unwrap()],
    );
    git(&local, &["config", "user.name", "Test"]);
    git(&local, &["config", "user.email", "test@example.com"]);
    git(&local, &["config", "commit.gpgsign", "false"]);
    RemoteFixture { bare, seed, local }
}

#[tokio::test]
async fn reports_branch_for_subfolder_and_linked_worktree() {
    let root = TempRoot::new();
    let main = root.0.join("main");
    init_repo(&main);
    commit(&main, "first");

    let sub = main.join("nested").join("deeper");
    fs::create_dir_all(&sub).unwrap();
    assert_eq!(
        git_branch_info(&sub.to_string_lossy()).await,
        GitBranchInfo {
            branch: Some("main".into()),
            branches: vec!["main".into()],
            ..GitBranchInfo::default()
        }
    );

    let linked = root.0.join("linked");
    git(
        &main,
        &[
            "worktree",
            "add",
            "-q",
            "-b",
            "feature",
            linked.to_str().unwrap(),
        ],
    );
    let linked_sub = linked.join("nested");
    fs::create_dir_all(&linked_sub).unwrap();
    assert_eq!(
        git_branch_info(&linked_sub.to_string_lossy()).await,
        GitBranchInfo {
            branch: Some("feature".into()),
            branches: vec!["feature".into(), "main".into()],
            ..GitBranchInfo::default()
        }
    );
    assert_eq!(
        git_branch_info(&main.to_string_lossy()).await,
        GitBranchInfo {
            branch: Some("main".into()),
            branches: vec!["main".into(), "feature".into()],
            ..GitBranchInfo::default()
        }
    );
}

#[tokio::test]
async fn reports_branch_before_the_first_commit() {
    let root = TempRoot::new();
    let repo = root.0.join("unborn");
    init_repo(&repo);
    assert_eq!(
        git_branch_info(&repo.to_string_lossy()).await,
        GitBranchInfo {
            branch: Some("main".into()),
            branches: vec!["main".into()],
            ..GitBranchInfo::default()
        }
    );
}

#[tokio::test]
async fn reports_short_commit_when_head_is_detached() {
    let root = TempRoot::new();
    let repo = root.0.join("detached");
    init_repo(&repo);
    commit(&repo, "first");
    git(&repo, &["checkout", "-q", "--detach", "HEAD"]);
    let expected = git(&repo, &["rev-parse", "--short", "HEAD"]);
    assert_eq!(
        git_branch_info(&repo.to_string_lossy()).await,
        GitBranchInfo {
            detached_head: Some(expected),
            branches: vec!["main".into()],
            ..GitBranchInfo::default()
        }
    );
}

#[tokio::test]
async fn reports_branch_when_a_tag_shares_its_name() {
    let root = TempRoot::new();
    let repo = root.0.join("tagged");
    init_repo(&repo);
    commit(&repo, "first");
    git(&repo, &["checkout", "-q", "-b", "mutis-probe"]);
    // `symbolic-ref --short` answers `heads/mutis-probe` once the tag exists.
    git(&repo, &["tag", "mutis-probe"]);
    assert_eq!(
        git_branch_info(&repo.to_string_lossy()).await,
        GitBranchInfo {
            branch: Some("mutis-probe".into()),
            branches: vec!["mutis-probe".into(), "main".into()],
            ..GitBranchInfo::default()
        }
    );
}

#[tokio::test]
async fn reports_nothing_when_head_points_outside_the_branches() {
    let root = TempRoot::new();
    let repo = root.0.join("odd");
    init_repo(&repo);
    commit(&repo, "first");
    git(&repo, &["tag", "mutis-probe"]);
    git(&repo, &["symbolic-ref", "HEAD", "refs/tags/mutis-probe"]);
    // A symbolic HEAD that is not a branch is neither a branch nor a detached commit.
    assert_eq!(
        git_branch_info(&repo.to_string_lossy()).await,
        GitBranchInfo::default()
    );
}

#[tokio::test]
async fn reports_nothing_outside_a_worktree() {
    let root = TempRoot::new();
    let plain = root.0.join("plain");
    fs::create_dir_all(&plain).unwrap();
    assert_eq!(
        git_branch_info(&plain.to_string_lossy()).await,
        GitBranchInfo::default()
    );

    // A folder that contains a repository is not itself inside one.
    let nested_repo = plain.join("child");
    init_repo(&nested_repo);
    assert_eq!(
        git_branch_info(&plain.to_string_lossy()).await,
        GitBranchInfo::default()
    );

    assert_eq!(git_branch_info("").await, GitBranchInfo::default());
    assert_eq!(
        git_branch_info("relative/path").await,
        GitBranchInfo::default()
    );
    assert_eq!(
        git_branch_info(&root.0.join("missing").to_string_lossy()).await,
        GitBranchInfo::default()
    );
}

#[tokio::test]
async fn handler_returns_branch_and_detached_head_fields() {
    let root = TempRoot::new();
    let repo = root.0.join("repo");
    init_repo(&repo);
    let query = axum::extract::Query(std::collections::HashMap::from([(
        "path".to_owned(),
        repo.to_string_lossy().into_owned(),
    )]));
    let expected_path = crate::core::text::strip_verbatim(repo.canonicalize().unwrap())
        .to_string_lossy()
        .into_owned();
    let Json(value) = super::git_branch(query).await.unwrap();
    assert_eq!(
        value,
        json!({
            "branch": "main",
            "detachedHead": null,
            "branches": ["main"],
            "remote": null,
            "upstream": null,
            "ahead": 0,
            "behind": 0,
            "dirtyCount": 0,
            "hasConflicts": false,
            "mergeState": "none",
            "lastFetchedAt": null,
            "fetching": false,
            "ci": null,
            "gitMissing": false,
            "repos": [{
                "name": "repo",
                "path": expected_path,
                "branch": "main",
                "detachedHead": null,
                "branches": ["main"],
                "remote": null,
                "upstream": null,
                "ahead": 0,
                "behind": 0,
                "dirtyCount": 0,
                "hasConflicts": false,
                "mergeState": "none",
                "lastFetchedAt": null,
                "fetching": false,
                "ci": null,
            }],
        })
    );
}

#[tokio::test]
async fn switches_between_local_branches_and_from_detached_head() {
    let root = TempRoot::new();
    let repo = root.0.join("switchable");
    init_repo(&repo);
    commit(&repo, "first");
    git(&repo, &["branch", "feature/ui"]);
    git(&repo, &["branch", "mutis-probe"]);
    git(&repo, &["tag", "mutis-probe"]);

    let switched = switch_branch_in_worktree(&repo.to_string_lossy(), "feature/ui")
        .await
        .unwrap();
    assert_eq!(switched.branch.as_deref(), Some("feature/ui"));
    assert_eq!(switched.detached_head, None);
    assert_eq!(switched.branches.first().map(String::as_str), Some("feature/ui"));

    // Switching to a branch that shares its name with a tag must still check out the branch.
    let tagged = switch_branch_in_worktree(&repo.to_string_lossy(), "mutis-probe")
        .await
        .unwrap();
    assert_eq!(tagged.branch.as_deref(), Some("mutis-probe"));
    assert_eq!(tagged.detached_head, None);

    // Switching from detached HEAD back to an existing local branch works.
    git(&repo, &["checkout", "-q", "--detach", "HEAD"]);
    let back = switch_branch_in_worktree(&repo.to_string_lossy(), "main")
        .await
        .unwrap();
    assert_eq!(back.branch.as_deref(), Some("main"));
    assert_eq!(back.detached_head, None);
}

#[tokio::test]
async fn rejects_invalid_missing_and_conflicting_branch_switches() {
    let root = TempRoot::new();
    let repo = root.0.join("guarded");
    init_repo(&repo);
    commit(&repo, "first");
    git(&repo, &["checkout", "-q", "-b", "other"]);
    commit(&repo, "second");
    git(&repo, &["checkout", "-q", "main"]);

    let bad_flag = switch_branch_in_worktree(&repo.to_string_lossy(), "--force")
        .await
        .unwrap_err();
    assert_eq!(bad_flag.status, StatusCode::BAD_REQUEST);

    let missing = switch_branch_in_worktree(&repo.to_string_lossy(), "does-not-exist")
        .await
        .unwrap_err();
    assert_eq!(missing.status, StatusCode::NOT_FOUND);

    // Dirty file conflicting with `other` must fail with CONFLICT instead of overwriting changes.
    fs::write(repo.join("file.txt"), "dirty local edit").unwrap();
    let conflict = switch_branch_in_worktree(&repo.to_string_lossy(), "other")
        .await
        .unwrap_err();
    assert_eq!(conflict.status, StatusCode::CONFLICT);
    assert!(conflict.message.contains("thay đổi chưa commit"));
}

#[tokio::test]
async fn fetches_tracks_ahead_behind_and_fast_forward_pulls() {
    let root = TempRoot::new();
    let bare = root.0.join("origin.git");
    fs::create_dir_all(&bare).unwrap();
    git(&bare, &["init", "--bare", "-q", "-b", "main"]);

    let seed = root.0.join("seed");
    init_repo(&seed);
    commit(&seed, "initial");
    git(&seed, &["remote", "add", "origin", bare.to_str().unwrap()]);
    git(&seed, &["push", "-q", "-u", "origin", "main"]);

    let local = root.0.join("local");
    git(
        &root.0,
        &["clone", "-q", bare.to_str().unwrap(), local.to_str().unwrap()],
    );

    // Push two commits from seed so local is 2 commits behind after fetch.
    commit(&seed, "remote-1");
    commit(&seed, "remote-2");
    git(&seed, &["push", "-q", "origin", "main"]);

    let fetched = fetch_branch_in_worktree(&local.to_string_lossy())
        .await
        .unwrap();
    assert_eq!(fetched.remote.as_deref(), Some("origin"));
    assert_eq!(fetched.upstream.as_deref(), Some("origin/main"));
    assert_eq!(fetched.ahead, 0);
    assert_eq!(fetched.behind, 2);
    assert!(fetched.last_fetched_at.is_some());

    // Safe fast-forward pull brings local up to date cleanly.
    let pulled = pull_branch_in_worktree(&local.to_string_lossy())
        .await
        .unwrap();
    assert_eq!(pulled.ahead, 0);
    assert_eq!(pulled.behind, 0);
    assert_eq!(fs::read_to_string(local.join("file.txt")).unwrap(), "remote-2");

    // Now diverge: 1 new commit on remote + 1 new local commit.
    commit(&seed, "remote-3");
    git(&seed, &["push", "-q", "origin", "main"]);
    commit(&local, "local-1");

    let diverged = fetch_branch_in_worktree(&local.to_string_lossy())
        .await
        .unwrap();
    assert_eq!(diverged.ahead, 1);
    assert_eq!(diverged.behind, 1);

    // `--ff-only` must refuse diverged branches instead of auto-merging.
    let err = pull_branch_in_worktree(&local.to_string_lossy())
        .await
        .unwrap_err();
    assert_eq!(err.status, StatusCode::CONFLICT);
    assert!(err.message.contains("--ff-only"));
}

#[tokio::test]
async fn discovers_multiple_repos_in_workspace_and_root_with_nested_repo() {
    let root = TempRoot::new();
    let workspace = root.0.join("workspace");
    let backend = workspace.join("backend");
    let frontend = workspace.join("frontend");
    init_repo(&backend);
    commit(&backend, "api");
    git(&backend, &["checkout", "-q", "-b", "dev"]);
    init_repo(&frontend);
    commit(&frontend, "web");

    let (top, repos, git_missing) = discover_repos_in_dir(&workspace, false).await;
    assert!(!git_missing);
    assert_eq!(top, GitBranchInfo::default());
    assert_eq!(repos.len(), 2);
    assert_eq!(repos[0].name, "backend");
    assert_eq!(repos[0].info.branch.as_deref(), Some("dev"));
    assert_eq!(repos[1].name, "frontend");
    assert_eq!(repos[1].info.branch.as_deref(), Some("main"));

    // A root repo that also contains a nested repo reports both, root first.
    let mono = root.0.join("mono");
    init_repo(&mono);
    commit(&mono, "root");
    let mobile = mono.join("mobile");
    init_repo(&mobile);
    commit(&mobile, "app");
    git(&mobile, &["checkout", "-q", "-b", "ios"]);

    let (mono_top, mono_repos, mono_missing) = discover_repos_in_dir(&mono, false).await;
    assert!(!mono_missing);
    assert_eq!(mono_top.branch.as_deref(), Some("main"));
    assert_eq!(mono_repos.len(), 2);
    assert_eq!(mono_repos[0].name, "mono");
    assert_eq!(mono_repos[0].info.branch.as_deref(), Some("main"));
    assert_eq!(mono_repos[1].name, "mobile");
    assert_eq!(mono_repos[1].info.branch.as_deref(), Some("ios"));
}

#[tokio::test]
async fn reports_git_missing_only_when_git_binary_absent_and_git_marker_exists() {
    let root = TempRoot::new();
    let plain = root.0.join("plain");
    fs::create_dir_all(&plain).unwrap();

    assert_eq!(
        probe_work_tree_with(&plain, "mutis-nonexistent-git-binary-for-test").await,
        WorkTreeProbe::GitNotFound
    );

    // Plain folder without `.git`: stay silent even when Git is missing.
    let (_, repos, missing) =
        discover_repos_with_probe(&plain, false, WorkTreeProbe::GitNotFound).await;
    assert!(repos.is_empty());
    assert!(!missing);

    // Ignored nested dir like node_modules/.git does not trigger missing-Git notice.
    let ignored = plain.join("node_modules").join("pkg").join(".git");
    fs::create_dir_all(&ignored).unwrap();
    let (_, _, ignored_missing) =
        discover_repos_with_probe(&plain, false, WorkTreeProbe::GitNotFound).await;
    assert!(!ignored_missing);

    // Root repo with `.git` directory + nested subdirectory both trigger missing-Git notice.
    let repo = root.0.join("repo");
    let nested = repo.join("src").join("components");
    fs::create_dir_all(repo.join(".git")).unwrap();
    fs::create_dir_all(&nested).unwrap();
    let (_, _, repo_missing) =
        discover_repos_with_probe(&repo, false, WorkTreeProbe::GitNotFound).await;
    let (_, _, nested_missing) =
        discover_repos_with_probe(&nested, false, WorkTreeProbe::GitNotFound).await;
    assert!(repo_missing);
    assert!(nested_missing);

    // Linked worktree / submodule with `.git` file triggers missing-Git notice.
    let worktree = root.0.join("worktree");
    fs::create_dir_all(&worktree).unwrap();
    fs::write(worktree.join(".git"), "gitdir: ../repo/.git/worktrees/wt\n").unwrap();
    let (_, _, worktree_missing) =
        discover_repos_with_probe(&worktree, false, WorkTreeProbe::GitNotFound).await;
    assert!(worktree_missing);

    // Multi-repo workspace folder with direct child `.git` triggers missing-Git notice.
    let workspace = root.0.join("workspace");
    fs::create_dir_all(workspace.join("api").join(".git")).unwrap();
    let (_, _, workspace_missing) =
        discover_repos_with_probe(&workspace, false, WorkTreeProbe::GitNotFound).await;
    assert!(workspace_missing);

    let payload = branch_json_with_status(GitBranchInfo::default(), &[], true);
    assert_eq!(payload["gitMissing"], Value::Bool(true));
    assert_eq!(payload["branch"], Value::Null);
}

#[tokio::test]
async fn merge_pull_merges_diverged_branch_and_keeps_remote_unchanged() {
    let root = TempRoot::new();
    let fixture = init_remote_fixture(&root.0);

    commit_file(&fixture.seed, "remote.txt", "remote-change");
    git(&fixture.seed, &["push", "-q", "origin", "main"]);
    commit_file(&fixture.local, "local.txt", "local-change");

    let diverged = fetch_branch_in_worktree(&fixture.local.to_string_lossy())
        .await
        .unwrap();
    assert_eq!(diverged.ahead, 1);
    assert_eq!(diverged.behind, 1);

    let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
    let remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);

    let merged = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
        .await
        .unwrap();
    assert_eq!(merged.branch.as_deref(), Some("main"));
    assert_eq!(merged.ahead, 2);
    assert_eq!(merged.behind, 0);
    assert!(merged.last_fetched_at.is_some());

    // Both original commits stay in history as the two parents of the merge commit.
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD^1"]), local_head);
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD^2"]), remote_head);
    let subjects = git(&fixture.local, &["log", "--format=%s"]);
    assert!(subjects.contains("local-change"));
    assert!(subjects.contains("remote-change"));
    assert_eq!(
        fs::read_to_string(fixture.local.join("local.txt")).unwrap(),
        "local-change"
    );
    assert_eq!(
        fs::read_to_string(fixture.local.join("remote.txt")).unwrap(),
        "remote-change"
    );

    // The remote stays at the old commit until the user pushes.
    assert_eq!(git(&fixture.bare, &["rev-parse", "refs/heads/main"]), remote_head);
}

#[tokio::test]
async fn merge_pull_reports_conflict_and_keeps_merge_state() {
    let root = TempRoot::new();
    let fixture = init_remote_fixture(&root.0);

    commit_file(&fixture.seed, "file.txt", "remote-edit");
    git(&fixture.seed, &["push", "-q", "origin", "main"]);
    commit_file(&fixture.local, "file.txt", "local-edit");

    let diverged = fetch_branch_in_worktree(&fixture.local.to_string_lossy())
        .await
        .unwrap();
    assert_eq!(diverged.ahead, 1);
    assert_eq!(diverged.behind, 1);

    let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
    let remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);

    let err = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
        .await
        .unwrap_err();
    assert_eq!(err.status, StatusCode::CONFLICT);
    assert!(err.message.contains("xung đột"));
    assert!(err.message.contains("git merge --abort"));

    // HEAD and remote are untouched; the merge stays pending for the user.
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);
    assert_eq!(git(&fixture.bare, &["rev-parse", "refs/heads/main"]), remote_head);
    assert_eq!(
        git(&fixture.local, &["rev-parse", "--verify", "MERGE_HEAD"]),
        remote_head
    );
    let status = git(&fixture.local, &["status", "--porcelain"]);
    assert!(status.contains("UU file.txt"), "status: {status}");

    // A second pull while the merge is pending explains how to finish or abort it.
    let pending = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
        .await
        .unwrap_err();
    assert_eq!(pending.status, StatusCode::CONFLICT);
    assert!(pending.message.contains("xung đột"));
    assert!(pending.message.contains("git merge --abort"));

    // The user can abort the pending merge and return to the original HEAD.
    git(&fixture.local, &["merge", "--abort"]);
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);
    assert_eq!(git(&fixture.local, &["status", "--porcelain"]), "");
}

#[tokio::test]
async fn reports_has_conflicts_for_diverged_branch_until_merge_abort() {
    let root = TempRoot::new();
    let fixture = init_remote_fixture(&root.0);

    commit_file(&fixture.seed, "file.txt", "remote-edit");
    git(&fixture.seed, &["push", "-q", "origin", "main"]);
    commit_file(&fixture.local, "file.txt", "local-edit");

    // Diverged branches before merging: no conflict in the worktree yet.
    let before = fetch_branch_in_worktree(&fixture.local.to_string_lossy())
        .await
        .unwrap();
    assert_eq!(before.ahead, 1);
    assert_eq!(before.behind, 1);
    assert_eq!(before.dirty_count, 0);
    assert!(!before.has_conflicts);

    // The merge stops on a UU file; the same status run reports the conflict.
    let err = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
        .await
        .unwrap_err();
    assert_eq!(err.status, StatusCode::CONFLICT);
    let status = git(&fixture.local, &["status", "--porcelain"]);
    assert!(status.contains("UU file.txt"), "status: {status}");

    let conflicted = git_branch_info(&fixture.local.to_string_lossy()).await;
    assert!(conflicted.has_conflicts);
    assert_eq!(conflicted.dirty_count, 1);

    // Root and per-repo responses both expose the flag.
    let (top, repos, _) = discover_repos_in_dir(&fixture.local, false).await;
    assert!(top.has_conflicts);
    assert_eq!(top.dirty_count, 1);
    assert_eq!(repos.len(), 1);
    assert!(repos[0].info.has_conflicts);
    let payload = branch_json(top, &repos);
    assert_eq!(payload["hasConflicts"], Value::Bool(true));
    assert_eq!(payload["dirtyCount"], json!(1));
    assert_eq!(payload["repos"][0]["hasConflicts"], Value::Bool(true));
    assert_eq!(payload["repos"][0]["dirtyCount"], json!(1));

    // Aborting the merge clears the conflict flag again.
    git(&fixture.local, &["merge", "--abort"]);
    let after = git_branch_info(&fixture.local.to_string_lossy()).await;
    assert!(!after.has_conflicts);
    assert_eq!(after.merge_state, GitMergeState::None);
    assert_eq!(after.dirty_count, 0);
}

#[tokio::test]
async fn continues_only_a_resolved_merge_and_leaves_other_files_untouched() {
    let root = TempRoot::new();
    let fixture = init_remote_fixture(&root.0);
    let path = fixture.local.to_string_lossy().into_owned();
    let request = || Json(PathRequest { path: path.clone() });

    commit_file(&fixture.seed, "file.txt", "remote-edit");
    git(&fixture.seed, &["push", "-q", "origin", "main"]);
    commit_file(&fixture.local, "file.txt", "local-edit");
    let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
    let remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);
    merge_pull_branch_in_worktree(&path, "main")
        .await
        .unwrap_err();

    let blocked = git_branch_info(&path).await;
    assert!(blocked.has_conflicts);
    assert_eq!(blocked.merge_state, GitMergeState::Pending);
    let err = continue_git_merge(request()).await.unwrap_err();
    assert_eq!(err.status, StatusCode::CONFLICT);
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);

    std::fs::write(fixture.local.join("file.txt"), "resolved\n").unwrap();
    git(&fixture.local, &["add", "--", "file.txt"]);
    std::fs::write(fixture.local.join("draft.txt"), "keep this untracked\n").unwrap();
    let (top, repos, _) = discover_repos_in_dir(&fixture.local, false).await;
    let ready = branch_json(top, &repos);
    assert_eq!(ready["hasConflicts"], json!(false));
    assert_eq!(ready["mergeState"], json!("ready"));
    assert_eq!(ready["repos"][0]["mergeState"], json!("ready"));

    let Json(completed) = continue_git_merge(request()).await.unwrap();
    assert_eq!(completed["mergeState"], json!("none"));
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD^1"]), local_head);
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD^2"]), remote_head);
    assert_eq!(git(&fixture.local, &["show", "HEAD:file.txt"]), "resolved");
    assert_eq!(git(&fixture.local, &["status", "--porcelain"]), "?? draft.txt");
    assert_eq!(git(&fixture.bare, &["rev-parse", "refs/heads/main"]), remote_head);
    assert_eq!(merge_in_progress(&fixture.local).await, Some(false));

    let merge_head = git(&fixture.local, &["rev-parse", "HEAD"]);
    let err = continue_git_merge(request()).await.unwrap_err();
    assert_eq!(err.status, StatusCode::CONFLICT);
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), merge_head);
}

#[test]
fn porcelain_summary_counts_entries_and_detects_conflicts() {
    assert_eq!(parse_porcelain_summary(b""), (0, false));

    // Rename/copy entries carry the original path in the next NUL field; it is not counted.
    assert_eq!(
        parse_porcelain_summary(b"R  new.txt\0old.txt\0 M dirty.txt\0"),
        (2, false)
    );

    // Conflict codes match classify_status in the Commit box.
    for code in ["UU", "AA", "DD", "AU", "UA", "DU", "UD"] {
        let raw = format!("{code} conflict.txt\0");
        assert_eq!(
            parse_porcelain_summary(raw.as_bytes()),
            (1, true),
            "code {code}"
        );
    }
    assert_eq!(parse_porcelain_summary(b"?? untracked.txt\0"), (1, false));
}

#[tokio::test]
async fn merge_pull_rejects_mismatched_branch_and_dirty_worktree_before_merge() {
    let root = TempRoot::new();
    let fixture = init_remote_fixture(&root.0);

    commit_file(&fixture.seed, "remote.txt", "remote-change");
    git(&fixture.seed, &["push", "-q", "origin", "main"]);
    commit_file(&fixture.local, "local.txt", "local-change");

    let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
    let remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);

    // A branch name that is not the checked-out branch is rejected before any merge.
    let mismatch = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "other")
        .await
        .unwrap_err();
    assert_eq!(mismatch.status, StatusCode::BAD_REQUEST);
    assert!(mismatch.message.contains("không khớp"));
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);
    assert!(!git_try(
        &fixture.local,
        &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]
    )
    .status
    .success());

    // A dirty worktree is rejected before the merge runs.
    fs::write(fixture.local.join("local.txt"), "dirty local edit").unwrap();
    let dirty = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
        .await
        .unwrap_err();
    assert_eq!(dirty.status, StatusCode::CONFLICT);
    assert!(dirty.message.contains("thay đổi chưa commit"));
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);
    assert_eq!(git(&fixture.bare, &["rev-parse", "refs/heads/main"]), remote_head);
    assert!(!git_try(
        &fixture.local,
        &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]
    )
    .status
    .success());
    assert_eq!(
        fs::read_to_string(fixture.local.join("local.txt")).unwrap(),
        "dirty local edit"
    );

    // An untracked file also counts as an uncommitted change.
    git(&fixture.local, &["checkout", "--", "local.txt"]);
    fs::write(fixture.local.join("untracked.txt"), "untracked").unwrap();
    let untracked = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
        .await
        .unwrap_err();
    assert_eq!(untracked.status, StatusCode::CONFLICT);
    assert!(untracked.message.contains("thay đổi chưa commit"));
    fs::remove_file(fixture.local.join("untracked.txt")).unwrap();

    // A branch without an upstream is rejected.
    git(&fixture.local, &["checkout", "-q", "-b", "no-upstream"]);
    let no_upstream =
        merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "no-upstream")
            .await
            .unwrap_err();
    assert_eq!(no_upstream.status, StatusCode::BAD_REQUEST);
    assert!(no_upstream.message.contains("chưa liên kết"));
}

#[tokio::test]
async fn pull_handler_keeps_legacy_path_only_request_and_accepts_merge_branch() {
    let root = TempRoot::new();
    let fixture = init_remote_fixture(&root.0);

    commit_file(&fixture.seed, "remote.txt", "remote-change");
    git(&fixture.seed, &["push", "-q", "origin", "main"]);

    // Legacy request with only `path` still fast-forwards.
    let legacy: PullGitBranchRequest =
        serde_json::from_value(json!({ "path": fixture.local.to_string_lossy() })).unwrap();
    assert!(legacy.merge_branch.is_none());
    let Json(value) = pull_git_branch(Json(legacy)).await.unwrap();
    assert_eq!(value["behind"], 0);
    assert_eq!(value["ahead"], 0);
    assert_eq!(
        fs::read_to_string(fixture.local.join("remote.txt")).unwrap(),
        "remote-change"
    );

    // Diverge again: the legacy request still refuses, `mergeBranch` merges.
    commit_file(&fixture.seed, "remote-2.txt", "remote-change-2");
    git(&fixture.seed, &["push", "-q", "origin", "main"]);
    commit_file(&fixture.local, "local-2.txt", "local-change-2");

    let legacy_diverged: PullGitBranchRequest =
        serde_json::from_value(json!({ "path": fixture.local.to_string_lossy() })).unwrap();
    let err = pull_git_branch(Json(legacy_diverged)).await.unwrap_err();
    assert_eq!(err.status, StatusCode::CONFLICT);
    assert!(err.message.contains("--ff-only"));

    let merge_request: PullGitBranchRequest = serde_json::from_value(json!({
        "path": fixture.local.to_string_lossy(),
        "mergeBranch": "main",
    }))
    .unwrap();
    let Json(merged) = pull_git_branch(Json(merge_request)).await.unwrap();
    assert_eq!(merged["branch"], "main");
    assert_eq!(merged["behind"], 0);
    assert_eq!(merged["ahead"], 2);
}

#[tokio::test]
async fn merge_pull_rejects_deleted_upstream_ref_without_touching_worktree() {
    let root = TempRoot::new();
    let fixture = init_remote_fixture(&root.0);

    commit_file(&fixture.seed, "remote.txt", "remote-change");
    git(&fixture.seed, &["push", "-q", "origin", "main"]);
    commit_file(&fixture.local, "local.txt", "local-change");

    let diverged = fetch_branch_in_worktree(&fixture.local.to_string_lossy())
        .await
        .unwrap();
    assert_eq!(diverged.ahead, 1);
    assert_eq!(diverged.behind, 1);

    // Keep the stale remote-tracking ref: prune is disabled and the upstream branch is deleted directly on the bare remote.
    git(&fixture.local, &["config", "fetch.prune", "false"]);
    git(&fixture.local, &["config", "remote.origin.prune", "false"]);
    let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
    let remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);
    assert_eq!(
        git(&fixture.local, &["rev-parse", "refs/remotes/origin/main"]),
        remote_head
    );
    git(&fixture.bare, &["update-ref", "-d", "refs/heads/main"]);
    assert!(!git_try(
        &fixture.bare,
        &["rev-parse", "--verify", "--quiet", "refs/heads/main"]
    )
    .status
    .success());
    assert_eq!(
        git(&fixture.local, &["rev-parse", "refs/remotes/origin/main"]),
        remote_head
    );

    let err = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
        .await
        .unwrap_err();
    assert_eq!(err.status, StatusCode::CONFLICT);
    assert!(err.message.contains("không còn tồn tại"));
    assert!(err.message.contains("refs/heads/main"));
    assert!(err.message.contains("origin"));

    // The local HEAD, worktree and merge state stay untouched.
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);
    assert_eq!(git(&fixture.local, &["status", "--porcelain"]), "");
    assert_eq!(
        fs::read_to_string(fixture.local.join("local.txt")).unwrap(),
        "local-change"
    );
    assert!(!fixture.local.join("remote.txt").exists());
    assert!(!git_try(
        &fixture.local,
        &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]
    )
    .status
    .success());
    // The stale tracking ref is not advanced and the remote stays without the branch.
    assert_eq!(
        git(&fixture.local, &["rev-parse", "refs/remotes/origin/main"]),
        remote_head
    );
    assert!(!git_try(
        &fixture.bare,
        &["rev-parse", "--verify", "--quiet", "refs/heads/main"]
    )
    .status
    .success());
}

#[tokio::test]
async fn merge_pull_merges_upstream_when_local_branch_name_differs_from_remote() {
    let root = TempRoot::new();
    let fixture = init_remote_fixture(&root.0);

    // Local branch name differs from the remote branch it tracks.
    git(&fixture.local, &["checkout", "-q", "-b", "local-feature"]);
    git(
        &fixture.local,
        &["branch", "--set-upstream-to=origin/main", "local-feature"],
    );
    assert_eq!(
        git(&fixture.local, &["config", "--get", "branch.local-feature.merge"]),
        "refs/heads/main"
    );

    commit_file(&fixture.seed, "remote.txt", "remote-change");
    git(&fixture.seed, &["push", "-q", "origin", "main"]);
    commit_file(&fixture.local, "local.txt", "local-change");

    let diverged = fetch_branch_in_worktree(&fixture.local.to_string_lossy())
        .await
        .unwrap();
    assert_eq!(diverged.branch.as_deref(), Some("local-feature"));
    assert_eq!(diverged.upstream.as_deref(), Some("origin/main"));
    assert_eq!(diverged.ahead, 1);
    assert_eq!(diverged.behind, 1);

    let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
    let remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);

    let merged = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "local-feature")
        .await
        .unwrap();
    assert_eq!(merged.branch.as_deref(), Some("local-feature"));
    assert_eq!(merged.upstream.as_deref(), Some("origin/main"));
    assert_eq!(merged.ahead, 2);
    assert_eq!(merged.behind, 0);

    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD^1"]), local_head);
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD^2"]), remote_head);
    assert_eq!(
        fs::read_to_string(fixture.local.join("local.txt")).unwrap(),
        "local-change"
    );
    assert_eq!(
        fs::read_to_string(fixture.local.join("remote.txt")).unwrap(),
        "remote-change"
    );
    assert_eq!(git(&fixture.bare, &["rev-parse", "refs/heads/main"]), remote_head);
}

#[tokio::test]
async fn merge_pull_rejects_non_fast_forward_fetch_with_custom_refspec_mapping() {
    let root = TempRoot::new();
    let fixture = init_remote_fixture(&root.0);

    // Map origin/main to a local mirror ref and make the current branch track that mapping.
    git(
        &fixture.local,
        &["config", "remote.origin.fetch", "refs/heads/main:refs/heads/mirror"],
    );
    git(&fixture.local, &["fetch", "-q", "origin"]);
    assert_eq!(
        git(&fixture.local, &["rev-parse", "--symbolic-full-name", "@{u}"]),
        "refs/heads/mirror"
    );
    let mirror_head = git(&fixture.local, &["rev-parse", "refs/heads/mirror"]);

    // Local work stays on main; the remote main is rewritten to an unrelated history.
    commit_file(&fixture.local, "local.txt", "local-change");
    let local_head = git(&fixture.local, &["rev-parse", "HEAD"]);
    fs::write(fixture.seed.join("file.txt"), "rewritten-initial").unwrap();
    git(&fixture.seed, &["add", "--", "file.txt"]);
    git(
        &fixture.seed,
        &[
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.com",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-q",
            "--amend",
            "--no-edit",
        ],
    );
    git(&fixture.seed, &["push", "-q", "--force", "origin", "main"]);
    let rewritten_remote_head = git(&fixture.bare, &["rev-parse", "refs/heads/main"]);
    assert_ne!(rewritten_remote_head, mirror_head);

    let err = merge_pull_branch_in_worktree(&fixture.local.to_string_lossy(), "main")
        .await
        .unwrap_err();
    assert_eq!(err.status, StatusCode::CONFLICT);
    assert!(err.message.contains("bị từ chối"));
    assert!(err.message.contains("refs/heads/main"));
    assert!(err.message.contains("remote.origin.fetch"));

    // The mirror ref, HEAD and worktree stay untouched and no merge starts.
    assert_eq!(
        git(&fixture.local, &["rev-parse", "refs/heads/mirror"]),
        mirror_head
    );
    assert_eq!(git(&fixture.local, &["rev-parse", "HEAD"]), local_head);
    assert_eq!(git(&fixture.local, &["status", "--porcelain"]), "");
    assert_eq!(
        fs::read_to_string(fixture.local.join("local.txt")).unwrap(),
        "local-change"
    );
    assert_eq!(
        fs::read_to_string(fixture.local.join("file.txt")).unwrap(),
        "initial"
    );
    assert!(!git_try(
        &fixture.local,
        &["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]
    )
    .status
    .success());
}

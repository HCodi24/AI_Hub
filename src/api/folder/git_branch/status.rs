use super::super::git_ci::ci_status_for;
use super::merge::merge_in_progress;
use super::network::fetch_state_for;
use super::{GitBranchInfo, GitMergeState};
use crate::core::process::git_output;
use std::path::Path;

pub(super) async fn list_local_branches(dir: &Path) -> Vec<String> {
    // Read full refs and strip `refs/heads/` so a tag sharing a branch name never turns into `heads/<name>`.
    let Ok(output) = git_output(
        dir,
        &[
            "for-each-ref",
            "--sort=-committerdate",
            "--format=%(refname)",
            "refs/heads",
        ],
    )
    .await
    else {
        return Vec::new();
    };
    if !output.status.success() {
        return Vec::new();
    }
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.trim().strip_prefix("refs/heads/"))
        .filter(|name| !name.is_empty())
        .map(str::to_owned)
        .collect()
}

async fn upstream_tracking_info(
    dir: &Path,
    branch: &str,
) -> (Option<String>, Option<String>, u32, u32) {
    let Ok(upstream_out) =
        git_output(dir, &["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]).await
    else {
        return (None, None, 0, 0);
    };
    if !upstream_out.status.success() {
        return (None, None, 0, 0);
    }
    let upstream = String::from_utf8_lossy(&upstream_out.stdout)
        .trim()
        .to_owned();
    if upstream.is_empty() {
        return (None, None, 0, 0);
    }

    let remote_key = format!("branch.{branch}.remote");
    let remote = git_output(dir, &["config", "--get", &remote_key])
        .await
        .ok()
        .filter(|output| output.status.success())
        .map(|output| String::from_utf8_lossy(&output.stdout).trim().to_owned())
        .filter(|value| !value.is_empty())
        .or_else(|| {
            upstream
                .split_once('/')
                .map(|(prefix, _)| prefix.to_owned())
                .filter(|value| !value.is_empty())
        });

    let (ahead, behind) = match git_output(
        dir,
        &["rev-list", "--left-right", "--count", "HEAD...@{u}"],
    )
    .await
    {
        Ok(output) if output.status.success() => parse_ahead_behind(&output.stdout),
        _ => (0, 0),
    };

    (remote, Some(upstream), ahead, behind)
}

fn valid_ref_value(value: &str) -> bool {
    !value.is_empty()
        && !value.starts_with('-')
        && !value.contains('\0')
        && !value.contains(':')
        && !value.chars().any(char::is_whitespace)
}

pub(super) async fn upstream_remote_ref(dir: &Path, branch: &str) -> Option<String> {
    let key = format!("branch.{branch}.merge");
    let output = git_output(dir, &["config", "--get", &key]).await.ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    valid_ref_value(&value).then_some(value)
}

pub(super) async fn upstream_tracking_ref(dir: &Path) -> Option<String> {
    let output = git_output(dir, &["rev-parse", "--symbolic-full-name", "@{u}"])
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    let value = String::from_utf8_lossy(&output.stdout).trim().to_owned();
    valid_ref_value(&value).then_some(value)
}

fn parse_ahead_behind(stdout: &[u8]) -> (u32, u32) {
    let text = String::from_utf8_lossy(stdout);
    let mut parts = text.split_whitespace();
    let ahead = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    let behind = parts.next().and_then(|s| s.parse::<u32>().ok()).unwrap_or(0);
    (ahead, behind)
}

#[cfg(test)]
pub(super) async fn git_branch_info(path: &str) -> GitBranchInfo {
    let Some(dir) = super::valid_workdir(path) else {
        return GitBranchInfo::default();
    };
    if !super::discovery::is_inside_work_tree(&dir).await {
        return GitBranchInfo::default();
    }
    git_branch_info_in_dir(&dir).await
}

/// Shared XY conflict detection with the Commit box status classification.
pub(in crate::api::folder) fn is_conflict_status(x: char, y: char) -> bool {
    x == 'U' || y == 'U' || (x == 'A' && y == 'A') || (x == 'D' && y == 'D')
}

pub(super) fn parse_porcelain_summary(stdout: &[u8]) -> (u32, bool) {
    let mut count = 0u32;
    let mut has_conflicts = false;
    let mut parts = stdout.split(|b| *b == 0);
    while let Some(entry) = parts.next() {
        if entry.len() < 3 {
            continue;
        }
        let x = entry[0] as char;
        let y = entry[1] as char;
        if matches!(x, 'R' | 'C') || matches!(y, 'R' | 'C') {
            // Porcelain v1 -z puts the original path in the next NUL-delimited field.
            let _ = parts.next();
        }
        if is_conflict_status(x, y) {
            has_conflicts = true;
        }
        count = count.saturating_add(1);
    }
    (count, has_conflicts)
}

pub(super) async fn worktree_status_summary(dir: &Path) -> Option<(u32, bool)> {
    let output = git_output(dir, &["status", "--porcelain=v1", "-z"])
        .await
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(parse_porcelain_summary(&output.stdout))
}

pub(super) async fn dirty_entry_count(dir: &Path) -> Option<u32> {
    worktree_status_summary(dir).await.map(|(count, _)| count)
}

pub(in crate::api::folder) async fn git_branch_info_in_dir(dir: &Path) -> GitBranchInfo {
    let (mut branches, status, merging) = tokio::join!(
        list_local_branches(dir),
        worktree_status_summary(dir),
        merge_in_progress(dir)
    );
    let merge_state = match (merging, status) {
        (Some(true), Some((_, false))) => GitMergeState::Ready,
        (Some(true), _) => GitMergeState::Pending,
        _ => GitMergeState::None,
    };
    let (dirty_count, has_conflicts) = status.unwrap_or((0, false));
    let (fetching, last_fetched_at) = fetch_state_for(dir);

    // symbolic-ref also works before the first commit, when HEAD points to an unborn branch.
    // The full ref is read because `--short` answers `heads/<name>` when a tag shares the branch name.
    if let Ok(output) = git_output(dir, &["symbolic-ref", "--quiet", "HEAD"]).await {
        if output.status.success() {
            let reference = String::from_utf8_lossy(&output.stdout).trim().to_owned();
            if let Some(branch) = reference.strip_prefix("refs/heads/") {
                if !branch.is_empty() {
                    branches.retain(|item| item != branch);
                    branches.insert(0, branch.to_owned());
                    let (remote, upstream, ahead, behind) =
                        upstream_tracking_info(dir, branch).await;
                    let ci = ci_status_for(dir, Some(branch), remote.as_deref(), false, false);
                    return GitBranchInfo {
                        branch: Some(branch.to_owned()),
                        detached_head: None,
                        branches,
                        remote,
                        upstream,
                        ahead,
                        behind,
                        dirty_count,
                        has_conflicts,
                        merge_state,
                        last_fetched_at,
                        fetching,
                        ci,
                    };
                }
            }
        } else if output.status.code() == Some(1) {
            // Exit code 1 with --quiet means HEAD is not a symbolic ref; other codes are real errors.
            if let Ok(output) = git_output(dir, &["rev-parse", "--short", "HEAD"]).await {
                if output.status.success() {
                    let commit = String::from_utf8_lossy(&output.stdout).trim().to_owned();
                    if !commit.is_empty() {
                        return GitBranchInfo {
                            branch: None,
                            detached_head: Some(commit),
                            branches,
                            remote: None,
                            upstream: None,
                            ahead: 0,
                            behind: 0,
                            dirty_count,
                            has_conflicts,
                            merge_state,
                            last_fetched_at,
                            fetching,
                            ci: None,
                        };
                    }
                }
            }
        }
    }

    GitBranchInfo::default()
}

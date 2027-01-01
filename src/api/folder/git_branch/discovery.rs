use super::super::git_ci::ci_status_for;
use super::network::maybe_spawn_background_fetch;
use super::status::git_branch_info_in_dir;
use super::{GitBranchInfo, RepoBranchEntry};
use crate::core::process::{configure_hidden, run_with_timeout};
use futures_util::future::join_all;
use std::path::{Path, PathBuf};
use std::time::Duration;
use tokio::process::Command;

const MAX_DISCOVERED_REPOS: usize = 12;

fn folder_label(dir: &Path) -> String {
    dir.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| dir.to_string_lossy().into_owned())
}

fn skip_nested_dir(name: &str) -> bool {
    name.starts_with('.')
        || matches!(
            name,
            "node_modules" | "target" | "dist" | "build" | "venv" | "__pycache__"
        )
}

fn direct_nested_repo_dirs(dir: &Path) -> Vec<(String, PathBuf)> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    let mut found: Vec<(String, PathBuf)> = entries
        .filter_map(|entry| entry.ok())
        .filter_map(|entry| {
            let path = entry.path();
            if !path.is_dir() || !path.join(".git").exists() {
                return None;
            }
            let name = entry.file_name().into_string().ok()?;
            if name.is_empty() || skip_nested_dir(&name) {
                return None;
            }
            let canonical = path.canonicalize().ok()?;
            let canonical = crate::core::text::strip_verbatim(canonical);
            Some((name, canonical))
        })
        .collect();
    found.sort_by(|a, b| a.0.to_lowercase().cmp(&b.0.to_lowercase()).then(a.0.cmp(&b.0)));
    found
}

fn has_git_marker(dir: &Path) -> bool {
    dir.ancestors().any(|ancestor| ancestor.join(".git").exists())
        || !direct_nested_repo_dirs(dir).is_empty()
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(super) enum WorkTreeProbe {
    Inside,
    Outside,
    GitNotFound,
}

pub(super) async fn probe_work_tree_with(dir: &Path, program: &str) -> WorkTreeProbe {
    let mut command = Command::new(program);
    command
        .args(["rev-parse", "--is-inside-work-tree"])
        .current_dir(dir);
    configure_hidden(&mut command);
    match run_with_timeout(&mut command, Duration::from_secs(30)).await {
        Ok(output)
            if output.status.success()
                && String::from_utf8_lossy(&output.stdout).trim() == "true" =>
        {
            WorkTreeProbe::Inside
        }
        Ok(_) => WorkTreeProbe::Outside,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => WorkTreeProbe::GitNotFound,
        Err(_) => WorkTreeProbe::Outside,
    }
}

async fn probe_work_tree(dir: &Path) -> WorkTreeProbe {
    probe_work_tree_with(dir, "git").await
}

pub(in crate::api::folder) async fn is_inside_work_tree(dir: &Path) -> bool {
    probe_work_tree(dir).await == WorkTreeProbe::Inside
}

pub(super) async fn discover_repos_in_dir(
    dir: &Path,
    spawn_fetch: bool,
) -> (GitBranchInfo, Vec<RepoBranchEntry>, bool) {
    let probe = probe_work_tree(dir).await;
    discover_repos_with_probe(dir, spawn_fetch, probe).await
}

pub(super) async fn discover_repos_with_probe(
    dir: &Path,
    spawn_fetch: bool,
    probe: WorkTreeProbe,
) -> (GitBranchInfo, Vec<RepoBranchEntry>, bool) {
    if probe == WorkTreeProbe::GitNotFound {
        return (GitBranchInfo::default(), Vec::new(), has_git_marker(dir));
    }
    let root_inside = probe == WorkTreeProbe::Inside;
    let mut targets: Vec<(String, PathBuf, bool)> = Vec::new();
    if root_inside {
        targets.push((folder_label(dir), dir.to_path_buf(), true));
    }
    for (name, child) in direct_nested_repo_dirs(dir) {
        if targets.len() >= MAX_DISCOVERED_REPOS {
            break;
        }
        if targets.iter().any(|(_, existing, _)| existing == &child) {
            continue;
        }
        targets.push((name, child, false));
    }

    if targets.is_empty() {
        return (GitBranchInfo::default(), Vec::new(), false);
    }

    let entries: Vec<(bool, RepoBranchEntry)> = join_all(targets.into_iter().map(
        |(name, repo_dir, is_root)| async move {
            if !is_root && !is_inside_work_tree(&repo_dir).await {
                return None;
            }
            let mut info = git_branch_info_in_dir(&repo_dir).await;
            if info.branch.is_none() && info.detached_head.is_none() {
                return None;
            }
            if spawn_fetch {
                if let Some(remote) = info.remote.clone() {
                    let (fetching, last_fetched_at) =
                        maybe_spawn_background_fetch(&repo_dir, &remote);
                    info.fetching = fetching;
                    info.last_fetched_at = last_fetched_at;
                }
            }
            info.ci = ci_status_for(
                &repo_dir,
                info.branch.as_deref(),
                info.remote.as_deref(),
                spawn_fetch,
                false,
            );
            Some((
                is_root,
                RepoBranchEntry {
                    name,
                    path: repo_dir.to_string_lossy().into_owned(),
                    info,
                },
            ))
        },
    ))
    .await
    .into_iter()
    .flatten()
    .collect();

    let top = entries
        .iter()
        .find(|(is_root, _)| *is_root)
        .map(|(_, entry)| GitBranchInfo {
            branch: entry.info.branch.clone(),
            detached_head: entry.info.detached_head.clone(),
            branches: entry.info.branches.clone(),
            remote: entry.info.remote.clone(),
            upstream: entry.info.upstream.clone(),
            ahead: entry.info.ahead,
            behind: entry.info.behind,
            dirty_count: entry.info.dirty_count,
            has_conflicts: entry.info.has_conflicts,
            merge_state: entry.info.merge_state,
            last_fetched_at: entry.info.last_fetched_at,
            fetching: entry.info.fetching,
            ci: entry.info.ci.clone(),
        })
        .unwrap_or_default();

    let repos = entries.into_iter().map(|(_, entry)| entry).collect();
    (top, repos, false)
}

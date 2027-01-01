import type { GitBranch, GitRepoBranch } from "@/apis/git-branch.api";
import type { TooltipRow, TooltipStat } from "@/components/tooltip/tooltip-layer";
import { chatText } from "@/text/chat";

export const SEARCH_THRESHOLD = 6;
export const SIDE_BY_SIDE_MIN_WIDTH = 604;
export const EMPTY_BRANCHES: string[] = [];

export type RepoSyncAction = "resolve" | "continueMerge" | "pull" | "merge" | "push" | null;

export function getAvailablePopupWidth(anchor: HTMLElement | null) {
  const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
  const columnWidth = anchor?.closest("main")?.getBoundingClientRect().width;
  return Math.min(viewportWidth, columnWidth ?? viewportWidth);
}

export async function copyText(text: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back when the browser denies clipboard access.
  }

  const focused = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.readOnly = true;
  textarea.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  try {
    document.body.append(textarea);
    textarea.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

export function formatFetchedAt(timestamp: number | null) {
  if (!timestamp) return null;
  const elapsedSeconds = Math.max(0, Math.floor(Date.now() / 1000) - timestamp);
  if (elapsedSeconds < 60) return chatText.gitBranch.fetchedJustNow;
  const minutes = Math.floor(elapsedSeconds / 60);
  if (minutes < 60) return chatText.gitBranch.fetchedMinutesAgo(minutes);
  return chatText.gitBranch.fetchedHoursAgo(Math.floor(minutes / 60));
}

export function repoDisplayName(repo: GitRepoBranch) {
  return repo.name.trim() || chatText.gitBranch.unnamedRepo;
}

export function repoBranchLabel(repo: GitRepoBranch) {
  return repo.branch ?? chatText.gitBranch.detachedLabel(repo.detachedHead ?? "");
}

export function isFastForwardable(repo: GitRepoBranch) {
  return Boolean(!repo.hasConflicts && repo.mergeState === "none" && repo.upstream && repo.branch && repo.behind > 0 && repo.ahead === 0);
}

export function repoSyncAction(repo: GitRepoBranch): RepoSyncAction {
  if (repo.hasConflicts) return "resolve";
  if (repo.mergeState === "ready") return "continueMerge";
  if (repo.mergeState === "pending") return null;
  if (isFastForwardable(repo)) return "pull";
  if (!repo.branch || !repo.upstream || repo.ahead <= 0) return null;
  return repo.behind > 0 ? "merge" : "push";
}

export function patchRepoState(current: GitBranch | undefined, repoPath: string, updated: GitBranch): GitBranch {
  if (!current || !current.repos.length) return updated;
  const nextRepos = current.repos.map(entry =>
    entry.path === repoPath
      ? {
          ...entry,
          branch: updated.branch,
          detachedHead: updated.detachedHead,
          branches: updated.branches,
          remote: updated.remote,
          upstream: updated.upstream,
          ahead: updated.ahead,
          behind: updated.behind,
          dirtyCount: updated.dirtyCount,
          hasConflicts: updated.hasConflicts,
          mergeState: updated.mergeState,
          lastFetchedAt: updated.lastFetchedAt,
          fetching: updated.fetching,
          ci: updated.ci,
        }
      : entry,
  );
  const updateTop = current.repos[0]?.path === repoPath && (current.branch !== null || current.detachedHead !== null);
  return {
    ...current,
    ...(updateTop
      ? {
          branch: updated.branch,
          detachedHead: updated.detachedHead,
          branches: updated.branches,
          remote: updated.remote,
          upstream: updated.upstream,
          ahead: updated.ahead,
          behind: updated.behind,
          dirtyCount: updated.dirtyCount,
          hasConflicts: updated.hasConflicts,
          mergeState: updated.mergeState,
          lastFetchedAt: updated.lastFetchedAt,
          fetching: updated.fetching,
          ci: updated.ci,
        }
      : {}),
    repos: nextRepos,
  };
}

export function buildTriggerTooltipRows(
  repos: GitRepoBranch[],
  singleRepo: GitRepoBranch | null,
  triggerCiState: "running" | "failure" | null,
  triggerCiLabel: string | null,
): TooltipRow[] | null {
  if (singleRepo) {
    const rows: TooltipRow[] = [];
    if (triggerCiState && triggerCiLabel) {
      rows.push({
        label: singleRepo.ci?.workflowName || "GitHub Actions",
        stats: [{
          text: triggerCiLabel,
          tone: triggerCiState === "failure" ? "danger" : "warning",
          dot: triggerCiState,
        }],
      });
    }
    const syncStats: TooltipStat[] = [];
    if (singleRepo.behind > 0) syncStats.push({ text: `↓${singleRepo.behind}`, tone: "accent" });
    if (singleRepo.ahead > 0) syncStats.push({ text: `↑${singleRepo.ahead}`, tone: "mono" });
    if (singleRepo.dirtyCount > 0) syncStats.push({ text: chatText.gitBranch.uncommittedCount(singleRepo.dirtyCount), tone: "muted" });
    if (syncStats.length > 0) {
      rows.push({ label: repoDisplayName(singleRepo), stats: syncStats });
    }
    return rows.length > 0 ? rows : null;
  }

  const MAX_TOOLTIP_REPOS = 6;
  const rows: TooltipRow[] = repos.slice(0, MAX_TOOLTIP_REPOS).map(repo => {
    const stats: TooltipStat[] = [];
    if (repo.behind > 0) stats.push({ text: `↓${repo.behind}`, tone: "accent" });
    if (repo.ahead > 0) stats.push({ text: `↑${repo.ahead}`, tone: "mono" });
    if (repo.dirtyCount > 0) stats.push({ text: chatText.gitBranch.uncommittedCount(repo.dirtyCount), tone: "muted" });
    const ciTone = repo.ci?.state === "running" || repo.ci?.state === "failure" ? repo.ci.state : undefined;
    return {
      label: repoDisplayName(repo),
      badge: repoBranchLabel(repo),
      dot: ciTone,
      stats: stats.length > 0 ? stats : undefined,
    };
  });
  if (repos.length > MAX_TOOLTIP_REPOS) {
    rows.push({ label: `+${repos.length - MAX_TOOLTIP_REPOS} repo khác`, muted: true });
  }
  return rows;
}

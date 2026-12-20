import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowDown, ArrowUp, Check, ChevronLeft, ChevronRight, Copy, ExternalLink, GitCommitHorizontal, RefreshCw } from "lucide-react";
import { gitBranchApi, type GitBranch, type GitRepoBranch } from "@/apis/git-branch.api";
import { notify } from "@/components/toast/toast";
import type { TooltipRow, TooltipStat } from "@/components/tooltip/tooltip-layer";
import { usePopupFit } from "@/lib/use-popup-fit";
import { chatText } from "@/text/chat";
import { GitCommitDialog } from "./git-commit-dialog";
import styles from "./git-branch-menu.module.css";

type Props = {
  folder: string;
};

const SEARCH_THRESHOLD = 6;
const SIDE_BY_SIDE_MIN_WIDTH = 604;
const EMPTY_BRANCHES: string[] = [];

function GitBranchIcon({ size = 16 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="6" cy="5.5" r="2.5" />
    <circle cx="6" cy="18.5" r="2.5" />
    <circle cx="18" cy="5.5" r="2.5" />
    <line x1="6" y1="8" x2="6" y2="16" />
    <path d="M18 8v1.5a3 3 0 0 1-3 3H9a3 3 0 0 0-3 3" />
  </svg>;
}

function getAvailablePopupWidth(anchor: HTMLElement | null) {
  const viewportWidth = window.visualViewport?.width ?? window.innerWidth;
  const columnWidth = anchor?.closest("main")?.getBoundingClientRect().width;
  return Math.min(viewportWidth, columnWidth ?? viewportWidth);
}

async function copyText(text: string) {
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

function formatFetchedAt(timestamp: number | null) {
  if (!timestamp) return null;
  const elapsedSeconds = Math.max(0, Math.floor(Date.now() / 1000) - timestamp);
  if (elapsedSeconds < 60) return chatText.gitBranch.fetchedJustNow;
  const minutes = Math.floor(elapsedSeconds / 60);
  if (minutes < 60) return chatText.gitBranch.fetchedMinutesAgo(minutes);
  return chatText.gitBranch.fetchedHoursAgo(Math.floor(minutes / 60));
}

function repoDisplayName(repo: GitRepoBranch) {
  return repo.name.trim() || chatText.gitBranch.unnamedRepo;
}

function repoBranchLabel(repo: GitRepoBranch) {
  return repo.branch ?? chatText.gitBranch.detachedLabel(repo.detachedHead ?? "");
}

function isFastForwardable(repo: GitRepoBranch) {
  return Boolean(repo.upstream && repo.branch && repo.behind > 0 && repo.ahead === 0);
}

function patchRepoState(current: GitBranch | undefined, repoPath: string, updated: GitBranch): GitBranch {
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
          lastFetchedAt: updated.lastFetchedAt,
          fetching: updated.fetching,
          ci: updated.ci,
        }
      : {}),
    repos: nextRepos,
  };
}

export function GitBranchMenu({ folder }: Props) {
  const query = useQuery({
    queryKey: ["git-branch", folder],
    queryFn: ({ signal }) => gitBranchApi.get(folder, signal),
    enabled: Boolean(folder),
    refetchOnWindowFocus: true,
    refetchInterval: state => {
      const current = state.state.data;
      const running = Boolean(
        current?.ci?.state === "running" || current?.repos.some(repo => repo.ci?.state === "running"),
      );
      return running ? 8_000 : 15_000;
    },
    refetchIntervalInBackground: false,
    staleTime: 0,
    retry: false,
  });
  const { refetch } = query;
  const data = query.data;

  const repos: GitRepoBranch[] = useMemo(() => {
    if (!data) return [];
    if (data.repos.length > 0) return data.repos;
    if (data.branch || data.detachedHead) {
      return [{
        name: "",
        path: folder,
        branch: data.branch,
        detachedHead: data.detachedHead,
        branches: data.branches,
        remote: data.remote,
        upstream: data.upstream,
        ahead: data.ahead,
        behind: data.behind,
        dirtyCount: data.dirtyCount,
        lastFetchedAt: data.lastFetchedAt,
        fetching: data.fetching,
        ci: data.ci,
      }];
    }
    return [];
  }, [data, folder]);

  const fetchingInBackground = Boolean(data?.fetching || repos.some(repo => repo.fetching));

  // When the server just spawned a background fetch, poll once shortly after to pick up new counts promptly.
  useEffect(() => {
    if (!folder || !fetchingInBackground) return;
    const timer = window.setTimeout(() => {
      void refetch();
    }, 2500);
    return () => window.clearTimeout(timer);
  }, [folder, fetchingInBackground, refetch]);

  const refresh = useCallback(() => {
    void refetch();
  }, [refetch]);

  const recheckMissingGit = useCallback(async () => {
    const result = await refetch();
    return Boolean(result.data?.gitMissing && result.data.repos.length === 0);
  }, [refetch]);

  if (!folder || query.isPending || query.isError) return null;
  if (repos.length === 0) {
    if (!data?.gitMissing) return null;
    return <GitMissingMenu key={folder} onRecheck={recheckMissingGit} rechecking={query.isFetching} />;
  }

  return <GitBranchMenuContent key={folder} rootFolder={folder} repos={repos} onRefresh={refresh} />;
}

function GitMissingMenu({ onRecheck, rechecking }: {
  onRecheck: () => Promise<boolean>;
  rechecking: boolean;
}) {
  const popup = useRef<HTMLDetailsElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const copy = chatText.gitBranch.missingGit;

  usePopupFit(popup, stage, undefined, "start");

  useEffect(() => {
    function close(event: PointerEvent | KeyboardEvent) {
      const details = popup.current;
      if (!details?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.preventDefault();
        details.open = false;
        details.querySelector("summary")?.focus();
      } else if (event.target instanceof Node && details.contains(event.target)) return;
      else details.open = false;
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  async function handleRecheck() {
    if (rechecking) return;
    const stillMissing = await onRecheck();
    if (stillMissing) notify(copy.stillMissing);
  }

  return <details ref={popup} className={styles.picker}>
    <summary className={styles.missingTrigger} title={copy.triggerTooltip} aria-label={copy.triggerTooltip}>
      <span className={styles.iconWrap} data-missing="true">
        <GitBranchIcon size={16} />
      </span>
      <span className={styles.label}>{copy.triggerLabel}</span>
    </summary>
    <div ref={stage} className={styles.panelStage}>
      <div className={styles.panel} data-glass="overlay" role="dialog" aria-label={copy.title}>
        <div className={styles.missingHeader}>
          <AlertTriangle size={15} className={styles.missingWarnIcon} aria-hidden="true" />
          <strong>{copy.title}</strong>
        </div>
        <p className={styles.missingDesc}>{copy.description}</p>
        <div className={styles.divider} role="separator" />
        <a
          className={styles.item}
          href="https://git-scm.com/downloads"
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink size={14} aria-hidden="true" />
          <span className={styles.itemLabel}>{copy.download}</span>
        </a>
        <button
          type="button"
          className={styles.item}
          disabled={rechecking}
          onClick={() => void handleRecheck()}
        >
          <RefreshCw size={14} className={rechecking ? styles.spin : undefined} aria-hidden="true" />
          <span className={styles.itemLabel}>{rechecking ? copy.rechecking : copy.recheck}</span>
        </button>
      </div>
    </div>
  </details>;
}

function GitBranchMenuContent({ rootFolder, repos, onRefresh }: {
  rootFolder: string;
  repos: GitRepoBranch[];
  onRefresh: () => void;
}) {
  const queryClient = useQueryClient();
  const popup = useRef<HTMLDetailsElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const ciFollowupTimer = useRef<number | null>(null);
  const [open, setOpen] = useState(false);
  const [canSideBySide, setCanSideBySide] = useState(true);
  const [selectedRepoPath, setSelectedRepoPath] = useState<string | null>(null);
  const [commitTarget, setCommitTarget] = useState<{ path: string; name?: string; initialTab: "changes" | "history" } | null>(null);
  const [filter, setFilter] = useState("");
  const [switchingBranch, setSwitchingBranch] = useState<string | null>(null);
  const [pullingRepoPath, setPullingRepoPath] = useState<string | null>(null);
  const [mergingRepoPath, setMergingRepoPath] = useState<string | null>(null);
  const [pushingRepoPath, setPushingRepoPath] = useState<string | null>(null);
  const [pullingAll, setPullingAll] = useState(false);
  const [fetchingRepoPath, setFetchingRepoPath] = useState<string | null>(null);
  const [fetchingAll, setFetchingAll] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const multi = repos.length > 1;
  const sideBySide = multi && canSideBySide;
  const activeRepo = useMemo(() => {
    if (!multi) return repos[0] ?? null;
    if (!selectedRepoPath) return null;
    return repos.find(repo => repo.path === selectedRepoPath) ?? null;
  }, [multi, repos, selectedRepoPath]);

  const totalBehind = useMemo(() => repos.reduce((sum, repo) => sum + repo.behind, 0), [repos]);
  const totalAhead = useMemo(() => repos.reduce((sum, repo) => sum + repo.ahead, 0), [repos]);
  const totalDirty = useMemo(() => repos.reduce((sum, repo) => sum + repo.dirtyCount, 0), [repos]);
  const pullableRepos = useMemo(
    () => repos.filter(isFastForwardable),
    [repos],
  );
  const fetchableRepos = useMemo(() => repos.filter(repo => Boolean(repo.remote)), [repos]);
  const anyBackgroundFetching = repos.some(repo => repo.fetching);

  const busy = switchingBranch !== null
    || pullingRepoPath !== null
    || mergingRepoPath !== null
    || pushingRepoPath !== null
    || pullingAll
    || fetchingRepoPath !== null
    || fetchingAll;

  useEffect(() => () => {
    if (ciFollowupTimer.current !== null) window.clearTimeout(ciFollowupTimer.current);
  }, []);

  const scheduleCiFollowup = useCallback((delayMs = 3500) => {
    if (ciFollowupTimer.current !== null) window.clearTimeout(ciFollowupTimer.current);
    ciFollowupTimer.current = window.setTimeout(() => {
      ciFollowupTimer.current = null;
      onRefresh();
    }, delayMs);
  }, [onRefresh]);

  const wasOpen = useRef(false);
  const handleOpenChange = useCallback((nextOpen: boolean) => {
    const openedNow = nextOpen && !wasOpen.current;
    wasOpen.current = nextOpen;
    setOpen(nextOpen);
    if (openedNow) {
      setCanSideBySide(getAvailablePopupWidth(popup.current) >= SIDE_BY_SIDE_MIN_WIDTH);
      setSelectedRepoPath(null);
      setFilter("");
      setActionError(null);
      onRefresh();
    }
  }, [onRefresh]);

  usePopupFit(popup, stage, handleOpenChange, "start");

  useEffect(() => {
    if (!open || !multi) return;
    const anchor = popup.current;
    const updateWidth = () => {
      setCanSideBySide(getAvailablePopupWidth(anchor) >= SIDE_BY_SIDE_MIN_WIDTH);
    };
    updateWidth();
    const column = anchor?.closest("main");
    const observer = column ? new ResizeObserver(updateWidth) : null;
    if (column && observer) observer.observe(column);
    window.addEventListener("resize", updateWidth);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updateWidth);
    };
  }, [open, multi]);

  useEffect(() => {
    function close(event: PointerEvent | KeyboardEvent) {
      const details = popup.current;
      if (!details?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.preventDefault();
        details.open = false;
        handleOpenChange(false);
        details.querySelector("summary")?.focus();
      } else if (event.target instanceof Node && details.contains(event.target)) return;
      else {
        details.open = false;
        handleOpenChange(false);
      }
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [handleOpenChange]);

  function closeMenu(restoreFocus = true) {
    const details = popup.current;
    if (!details) return;
    details.open = false;
    handleOpenChange(false);
    if (restoreFocus) details.querySelector("summary")?.focus();
  }

  function openCommitDialog(repo: GitRepoBranch, initialTab: "changes" | "history") {
    closeMenu(false);
    setCommitTarget({ path: repo.path, name: multi ? repoDisplayName(repo) : undefined, initialTab });
  }

  function selectRepo(path: string) {
    if (sideBySide && selectedRepoPath === path) {
      setSelectedRepoPath(null);
    } else {
      setSelectedRepoPath(path);
    }
    setFilter("");
    setActionError(null);
  }

  function backToOverview() {
    setSelectedRepoPath(null);
    setFilter("");
    setActionError(null);
  }

  async function copyBranch(name: string) {
    const copied = await copyText(name);
    notify(copied ? chatText.gitBranch.copied : chatText.gitBranch.copyFailed);
  }

  async function switchBranch(repo: GitRepoBranch, target: string) {
    if (busy) return;
    if (target === repo.branch) {
      if (!sideBySide) closeMenu();
      return;
    }
    setSwitchingBranch(target);
    setActionError(null);
    try {
      const updated = await gitBranchApi.switch(repo.path, target);
      queryClient.setQueryData<GitBranch>(["git-branch", rootFolder], current => patchRepoState(current, repo.path, updated));
      if (!sideBySide) closeMenu();
      const targetName = updated.branch ?? target;
      notify(multi ? `${repoDisplayName(repo)}: ${chatText.gitBranch.switched(targetName)}` : chatText.gitBranch.switched(targetName));
    } catch (error: unknown) {
      const message = error instanceof Error && error.message ? error.message : chatText.gitBranch.switchFailed;
      setActionError(message);
      notify(message);
    } finally {
      setSwitchingBranch(null);
    }
  }

  async function pullRepo(repo: GitRepoBranch, closeOnSuccess: boolean) {
    if (busy || !repo.branch) return;
    setPullingRepoPath(repo.path);
    setActionError(null);
    try {
      const updated = await gitBranchApi.pull(repo.path);
      queryClient.setQueryData<GitBranch>(["git-branch", rootFolder], current => patchRepoState(current, repo.path, updated));
      if (closeOnSuccess) closeMenu();
      const targetName = updated.branch ?? repo.branch;
      notify(multi ? `${repoDisplayName(repo)}: ${chatText.gitBranch.pulled(targetName)}` : chatText.gitBranch.pulled(targetName));
    } catch (error: unknown) {
      const message = error instanceof Error && error.message ? error.message : chatText.gitBranch.pullFailed;
      const prefixed = multi ? `${repoDisplayName(repo)}: ${message}` : message;
      setActionError(prefixed);
      notify(prefixed);
      onRefresh();
    } finally {
      setPullingRepoPath(null);
    }
  }

  async function mergePullRepo(repo: GitRepoBranch) {
    const branch = repo.branch;
    if (busy || !branch) return;
    setMergingRepoPath(repo.path);
    setActionError(null);
    try {
      const updated = await gitBranchApi.pull(repo.path, branch);
      queryClient.setQueryData<GitBranch>(["git-branch", rootFolder], current => patchRepoState(current, repo.path, updated));
      const targetName = updated.branch ?? branch;
      notify(multi ? `${repoDisplayName(repo)}: ${chatText.gitBranch.merged(targetName)}` : chatText.gitBranch.merged(targetName));
    } catch (error: unknown) {
      const message = error instanceof Error && error.message ? error.message : chatText.gitBranch.mergeFailed;
      const prefixed = multi ? `${repoDisplayName(repo)}: ${message}` : message;
      setActionError(prefixed);
      notify(prefixed);
      onRefresh();
    } finally {
      setMergingRepoPath(null);
    }
  }

  async function pushRepo(repo: GitRepoBranch, closeOnSuccess: boolean) {
    if (busy || !repo.branch) return;
    setPushingRepoPath(repo.path);
    setActionError(null);
    try {
      const updated = await gitBranchApi.push(repo.path);
      queryClient.setQueryData<GitBranch>(["git-branch", rootFolder], current => patchRepoState(current, repo.path, updated));
      scheduleCiFollowup(4500);
      if (closeOnSuccess) closeMenu();
      const targetName = updated.branch ?? repo.branch;
      notify(multi ? `${repoDisplayName(repo)}: ${chatText.gitBranch.pushed(targetName)}` : chatText.gitBranch.pushed(targetName));
    } catch (error: unknown) {
      const message = error instanceof Error && error.message ? error.message : chatText.gitBranch.pushFailed;
      const prefixed = multi ? `${repoDisplayName(repo)}: ${message}` : message;
      setActionError(prefixed);
      notify(prefixed);
    } finally {
      setPushingRepoPath(null);
    }
  }

  async function pullAllRepos() {
    if (busy || pullableRepos.length === 0) return;
    setPullingAll(true);
    setActionError(null);
    try {
      const results = await Promise.allSettled(
        pullableRepos.map(async repo => {
          const updated = await gitBranchApi.pull(repo.path);
          return { repo, updated };
        }),
      );
      let okCount = 0;
      const failedNames: string[] = [];
      results.forEach((result, index) => {
        const repo = pullableRepos[index];
        if (!repo) return;
        if (result.status === "fulfilled") {
          okCount += 1;
          queryClient.setQueryData<GitBranch>(
            ["git-branch", rootFolder],
            current => patchRepoState(current, repo.path, result.value.updated),
          );
        } else {
          failedNames.push(repoDisplayName(repo));
        }
      });
      if (failedNames.length === 0) {
        if (!sideBySide) closeMenu();
        notify(chatText.gitBranch.pulledAll(okCount));
      } else {
        const summary = `${chatText.gitBranch.pullAllPartial(okCount, pullableRepos.length)} (${failedNames.join(", ")})`;
        setActionError(summary);
        notify(summary);
        onRefresh();
      }
    } finally {
      setPullingAll(false);
    }
  }

  async function fetchSingleRemote(repo: GitRepoBranch) {
    if (busy || !repo.remote) return;
    setFetchingRepoPath(repo.path);
    setActionError(null);
    try {
      const updated = await gitBranchApi.fetch(repo.path);
      queryClient.setQueryData<GitBranch>(["git-branch", rootFolder], current => patchRepoState(current, repo.path, updated));
      scheduleCiFollowup(2500);
    } catch (error: unknown) {
      const message = error instanceof Error && error.message ? error.message : chatText.gitBranch.fetchFailed;
      setActionError(message);
      notify(message);
    } finally {
      setFetchingRepoPath(null);
    }
  }

  async function fetchAllRemotes() {
    if (busy || fetchableRepos.length === 0) return;
    setFetchingAll(true);
    setActionError(null);
    try {
      const results = await Promise.allSettled(
        fetchableRepos.map(async repo => {
          const updated = await gitBranchApi.fetch(repo.path);
          return { repo, updated };
        }),
      );
      let okCount = 0;
      results.forEach((result, index) => {
        const repo = fetchableRepos[index];
        if (!repo) return;
        if (result.status === "fulfilled") {
          okCount += 1;
          queryClient.setQueryData<GitBranch>(
            ["git-branch", rootFolder],
            current => patchRepoState(current, repo.path, result.value.updated),
          );
        }
      });
      if (okCount === 0) {
        setActionError(chatText.gitBranch.fetchFailed);
        notify(chatText.gitBranch.fetchFailed);
      }
    } finally {
      setFetchingAll(false);
    }
  }

  // Trigger button copy & tooltip
  const singleRepo = !multi ? repos[0] : null;
  const runningCiCount = useMemo(
    () => repos.reduce((sum, repo) => sum + (repo.ci?.state === "running" ? Math.max(1, repo.ci.activeCount) : 0), 0),
    [repos],
  );
  const hasFailedCi = useMemo(() => repos.some(repo => repo.ci?.state === "failure"), [repos]);
  const triggerCiState: "running" | "failure" | null = runningCiCount > 0 ? "running" : hasFailedCi ? "failure" : null;
  const triggerCiLabel = runningCiCount > 1
    ? chatText.gitBranch.ci.runningCount(runningCiCount)
    : runningCiCount === 1
      ? chatText.gitBranch.ci.running
      : hasFailedCi
        ? chatText.gitBranch.ci.failure
        : null;
  const triggerLabel = singleRepo ? repoBranchLabel(singleRepo) : chatText.gitBranch.repoCount(repos.length);
  const triggerSyncDetails = [
    triggerCiLabel,
    totalBehind > 0 ? chatText.gitBranch.behindCount(totalBehind) : null,
    totalAhead > 0 ? chatText.gitBranch.aheadCount(totalAhead) : null,
    totalDirty > 0 ? chatText.gitBranch.uncommittedCount(totalDirty) : null,
  ].filter(Boolean).join(" · ");

  const tooltipTitle = chatText.gitBranch.title;
  const tooltipMeta = multi
    ? chatText.gitBranch.repoCount(repos.length)
    : singleRepo
      ? (singleRepo.branch ?? chatText.gitBranch.detachedTooltip(singleRepo.detachedHead ?? ""))
      : undefined;

  const tooltipRows = useMemo<TooltipRow[] | null>(() => {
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
        rows.push({
          label: repoDisplayName(singleRepo),
          stats: syncStats,
        });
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
  }, [repos, singleRepo, triggerCiLabel, triggerCiState]);

  const tooltipRowsJson = useMemo(
    () => (tooltipRows ? JSON.stringify(tooltipRows) : undefined),
    [tooltipRows],
  );

  const tooltipBody = useMemo(() => {
    if (singleRepo) {
      const base = singleRepo.branch ?? chatText.gitBranch.detachedTooltip(singleRepo.detachedHead ?? "");
      return triggerSyncDetails ? `${base} · ${triggerSyncDetails}` : base;
    }
    return repos.map(repo => {
      const counts = [
        repo.behind > 0 ? `↓${repo.behind}` : null,
        repo.ahead > 0 ? `↑${repo.ahead}` : null,
        repo.dirtyCount > 0 ? chatText.gitBranch.uncommittedCount(repo.dirtyCount) : null,
      ].filter(Boolean).join(" · ");
      return `${repoDisplayName(repo)} · ${repoBranchLabel(repo)}${counts ? ` · ${counts}` : ""}`;
    }).join("\n");
  }, [repos, singleRepo, triggerSyncDetails]);

  const ariaLabel = useMemo(() => {
    if (singleRepo) {
      const base = singleRepo.branch
        ? chatText.gitBranch.branchTooltip(singleRepo.branch)
        : chatText.gitBranch.detachedTooltip(singleRepo.detachedHead ?? "");
      return triggerSyncDetails ? `${base} (${triggerSyncDetails})` : base;
    }
    const base = `${chatText.gitBranch.title}: ${chatText.gitBranch.repoCount(repos.length)}`;
    return triggerSyncDetails ? `${base} (${triggerSyncDetails})` : base;
  }, [repos.length, singleRepo, triggerSyncDetails]);

  const detailBranches = activeRepo?.branches.length ? activeRepo.branches : EMPTY_BRANCHES;
  const showSearch = detailBranches.length > SEARCH_THRESHOLD;
  const visibleBranches = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return detailBranches;
    return detailBranches.filter(name => name.toLowerCase().includes(needle));
  }, [detailBranches, filter]);

  const latestMultiFetchedAt = useMemo(() => {
    let latest: number | null = null;
    for (const repo of repos) {
      if (repo.lastFetchedAt && (!latest || repo.lastFetchedAt > latest)) latest = repo.lastFetchedAt;
    }
    return latest;
  }, [repos]);

  const multiFetchedLabel = fetchingAll || anyBackgroundFetching
    ? chatText.gitBranch.checkingRemote
    : formatFetchedAt(latestMultiFetchedAt);

  function renderDetailContent(repo: GitRepoBranch, showBack: boolean) {
    const branch = repo.branch || null;
    const detachedHead = repo.detachedHead || null;
    const remote = repo.remote || null;
    const upstream = repo.upstream || null;
    const ahead = repo.ahead;
    const behind = repo.behind;
    const dirtyCount = repo.dirtyCount;
    const remoteName = remote ?? "origin";
    const isPullingThis = pullingRepoPath === repo.path;
    const isMergingThis = mergingRepoPath === repo.path;
    const isPushingThis = pushingRepoPath === repo.path;
    const isFetchingThis = fetchingRepoPath === repo.path || repo.fetching;
    const fetchedLabel = isFetchingThis ? chatText.gitBranch.checkingRemote : formatFetchedAt(repo.lastFetchedAt);
    const detailTitle = multi ? repoDisplayName(repo) : repoBranchLabel(repo);
    const canFastForward = isFastForwardable(repo);
    const canMergePull = Boolean(branch && upstream && ahead > 0 && behind > 0);
    const syncSummary = canMergePull
      ? `${chatText.gitBranch.behindCount(behind)} · ${chatText.gitBranch.aheadCount(ahead)}`
      : ahead > 0
        ? chatText.gitBranch.aheadCount(ahead)
        : behind > 0
          ? remoteName
          : chatText.gitBranch.synced(remoteName);
    const remoteSummary = fetchedLabel ? `${syncSummary} · ${fetchedLabel}` : syncSummary;

    const ci = repo.ci;
    const failureStep = ci?.state === "failure" ? ci.failureStep : null;
    const ciTitle = ci
      ? ci.state === "running"
        ? (ci.activeCount > 1 ? chatText.gitBranch.ci.runningCount(ci.activeCount) : chatText.gitBranch.ci.running)
        : ci.state === "failure"
          ? (failureStep ? chatText.gitBranch.ci.stepFailed(failureStep.name) : chatText.gitBranch.ci.failure)
          : chatText.gitBranch.ci.success
      : null;
    const ciAction = failureStep ? chatText.gitBranch.ci.openStepLog : chatText.gitBranch.ci.openRun;

    return <>
      {(multi || upstream) && <div
        className={styles.detailHeader}
        data-with-back={showBack ? "true" : undefined}
        data-with-remote={upstream ? "true" : undefined}
      >
        {showBack && <button
          type="button"
          className={styles.backBtn}
          disabled={busy}
          aria-label={chatText.gitBranch.backToRepos}
          title={chatText.gitBranch.backToRepos}
          onClick={backToOverview}
        >
          <ChevronLeft size={15} aria-hidden="true" />
        </button>}
        <strong title={detailTitle}>{detailTitle}</strong>
        {canFastForward && <button
          type="button"
          className={styles.repoPullBtn}
          disabled={busy}
          aria-busy={isPullingThis}
          aria-label={chatText.gitBranch.pullCommitsFrom(behind, remoteName)}
          title={isPullingThis ? chatText.gitBranch.pulling : chatText.gitBranch.pullHint}
          onClick={() => void pullRepo(repo, !sideBySide)}
        >
          {isPullingThis
            ? <RefreshCw size={12} className={styles.spin} aria-hidden="true" />
            : <ArrowDown size={12} aria-hidden="true" />}
          {chatText.gitBranch.pullCommits(behind)}
        </button>}
        {upstream && <button
          type="button"
          className={styles.refreshBtn}
          disabled={busy}
          title={chatText.gitBranch.checkRemote}
          aria-label={chatText.gitBranch.checkRemote}
          onClick={() => void fetchSingleRemote(repo)}
        >
          <RefreshCw size={14} className={isFetchingThis ? styles.spin : undefined} aria-hidden="true" />
        </button>}
        {upstream && <small className={styles.headerSummary} title={remoteSummary}>{remoteSummary}</small>}
      </div>}
      {detachedHead && <div className={styles.detached}>
        <span>{chatText.gitBranch.detached}</span>
        <code>{detachedHead}</code>
      </div>}
      {upstream && <div className={styles.remoteSection}>
        {canMergePull && <button
          type="button"
          className={`${styles.pullButton} ${styles.mergeButton}`}
          disabled={busy}
          aria-busy={isMergingThis}
          aria-label={isMergingThis
            ? chatText.gitBranch.pullingAndMerging
            : chatText.gitBranch.pullAndMergeLabel(behind, ahead, remoteName)}
          title={isMergingThis ? chatText.gitBranch.pullingAndMerging : chatText.gitBranch.pullAndMergeHint}
          onClick={() => void mergePullRepo(repo)}
        >
          {isMergingThis
            ? <RefreshCw size={15} className={`${styles.pullIcon} ${styles.spin}`} aria-hidden="true" />
            : <ArrowDown size={15} className={styles.pullIcon} aria-hidden="true" />}
          <span className={styles.pullText}>
            <strong>{isMergingThis ? chatText.gitBranch.pullingAndMerging : chatText.gitBranch.pullAndMerge}</strong>
            <small>{chatText.gitBranch.pullAndMergeHint}</small>
          </span>
          <span className={`${styles.pullBadge} ${styles.mergeBadge}`}>
            <span>↓{behind}</span>
            <span>↑{ahead}</span>
          </span>
        </button>}
        {ahead > 0 && behind === 0 && branch && <button type="button" className={styles.pushButton} disabled={busy} onClick={() => void pushRepo(repo, !sideBySide)}>
          <ArrowUp size={15} className={styles.pushIcon} aria-hidden="true" />
          <span className={styles.pullText}>
            <strong>{isPushingThis ? chatText.gitBranch.pushing : chatText.gitBranch.pushRemote(remoteName)}</strong>
            <small>{chatText.gitBranch.pushHint(ahead)}</small>
          </span>
          <span className={styles.pushBadge}>{ahead} ↑</span>
        </button>}
        <div className={styles.divider} role="separator" />
      </div>}
      {ci && ciTitle && <>
        <a
          className={styles.ciRow}
          href={failureStep?.logUrl ?? ci.htmlUrl}
          target="_blank"
          rel="noopener noreferrer"
          title={`${ciTitle} · ${ci.workflowName} (${ciAction})`}
          aria-label={`${ciTitle} · ${ci.workflowName} · ${ciAction}`}
        >
          <span className={styles.ciDot} data-state={ci.state} aria-hidden="true" />
          <span className={styles.ciRowText}>
            <strong>{ciTitle}</strong>
            <small>{ci.workflowName}</small>
          </span>
          {failureStep
            ? <span className={styles.ciLogAction} aria-hidden="true">
                {chatText.gitBranch.ci.viewLog}
                <ExternalLink size={13} />
              </span>
            : <ExternalLink size={13} className={styles.ciExternalIcon} aria-hidden="true" />}
        </a>
        <div className={styles.divider} role="separator" />
      </>}
      <button
        type="button"
        className={styles.commitButton}
        disabled={busy}
        onClick={() => openCommitDialog(repo, dirtyCount > 0 ? "changes" : "history")}
      >
        <GitCommitHorizontal size={15} className={styles.commitIcon} aria-hidden="true" />
        <span className={styles.itemLabel}>
          {dirtyCount > 0 ? chatText.gitBranch.openCommit : chatText.gitBranch.openHistory}
        </span>
        {dirtyCount > 0 && <span className={styles.dirtyBadge}>{chatText.gitBranch.dirtyCount(dirtyCount)}</span>}
      </button>
      <div className={styles.divider} role="separator" />
      <div className={styles.heading}>{chatText.gitBranch.localBranches}</div>
      {showSearch && <input
        type="search"
        className={styles.search}
        value={filter}
        onChange={event => setFilter(event.target.value)}
        placeholder={chatText.gitBranch.searchPlaceholder}
        aria-label={chatText.gitBranch.searchPlaceholder}
      />}
      <div className={styles.list}>
        {visibleBranches.length > 0 ? visibleBranches.map(name => {
          const active = name === branch;
          const switchingThis = switchingBranch === name;
          return <button
            key={name}
            type="button"
            className={styles.item}
            data-active={active ? "true" : undefined}
            aria-current={active ? "true" : undefined}
            disabled={busy}
            title={name}
            onClick={() => void switchBranch(repo, name)}
          >
            <span className={styles.itemLabel}>{name}</span>
            {switchingThis
              ? <span className={styles.hint}>{chatText.gitBranch.switching}</span>
              : active && <Check size={15} className={styles.activeIcon} aria-hidden="true" />}
          </button>;
        }) : <div className={styles.empty}>
          {detailBranches.length > 0 ? chatText.gitBranch.noMatchingBranch : chatText.gitBranch.noBranches}
        </div>}
      </div>
      {actionError && <div className={styles.error} role="alert">{actionError}</div>}
      {branch && <>
        <div className={styles.divider} role="separator" />
        <button type="button" className={styles.item} disabled={busy} onClick={() => { closeMenu(); void copyBranch(branch); }}>
          <Copy size={15} aria-hidden="true" />
          <span className={styles.itemLabel}>{chatText.gitBranch.copyBranch}</span>
        </button>
      </>}
    </>;
  }

  const showOverview = multi && (sideBySide || !activeRepo);
  const showSideSubmenu = multi && sideBySide && activeRepo !== null;
  const overviewSummary = triggerSyncDetails || multiFetchedLabel || chatText.gitBranch.syncedAll;

  return <>
    <details ref={popup} className={styles.picker} onToggle={event => {
      if (event.target === event.currentTarget) handleOpenChange(event.currentTarget.open);
    }} onKeyDown={event => {
      if (!event.currentTarget.open || event.target !== event.currentTarget.querySelector("summary")) return;
      if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
      const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
      if (!buttons.length) return;
      event.preventDefault();
      buttons[event.key === "ArrowDown" ? 0 : buttons.length - 1]?.focus();
    }}>
      <summary
        aria-label={ariaLabel}
        title={open ? undefined : tooltipBody}
        data-tooltip-title={open ? undefined : tooltipTitle}
        data-tooltip-meta={open ? undefined : tooltipMeta}
        data-tooltip-meta-mono={!open && !multi ? "true" : undefined}
        data-tooltip-rows={open ? undefined : tooltipRowsJson}
      >
        <span
          className={styles.iconWrap}
          data-ci={triggerCiState ?? undefined}
          data-has-pull={totalBehind > 0 ? "true" : undefined}
          data-has-push={totalBehind === 0 && totalAhead > 0 ? "true" : undefined}
          data-dirty={totalDirty > 0 ? "true" : undefined}
        >
          <GitBranchIcon />
        </span>
        <span className={styles.label}>{triggerLabel}</span>
        {totalDirty > 0 && <span className={styles.dirtyBadge} aria-hidden="true">{totalDirty}</span>}
        {triggerCiState && <span className={`${styles.ciDot} ${styles.triggerCiDot}`} data-state={triggerCiState} aria-hidden="true" />}
        {(totalBehind > 0 || totalAhead > 0) && <span className={styles.syncCounts} aria-hidden="true">
          {totalBehind > 0 && <span className={styles.behindCount}>↓{totalBehind}</span>}
          {totalAhead > 0 && <span className={styles.aheadCount}>↑{totalAhead}</span>}
        </span>}
      </summary>
      <div ref={stage} className={styles.panelStage} role="group" aria-label={tooltipTitle}
        onKeyDown={event => {
          if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
          const inInput = document.activeElement instanceof HTMLInputElement;
          if (inInput && (event.key === "Home" || event.key === "End")) return;
          const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
          if (!buttons.length) return;
          event.preventDefault();
          const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
          const next = event.key === "Home" ? 0 : event.key === "End" ? buttons.length - 1
            : index < 0 ? (event.key === "ArrowDown" ? 0 : buttons.length - 1)
            : (index + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length;
          buttons[next]?.focus();
        }}>
        <div data-glass="overlay" className={styles.panel} data-multi={multi ? "true" : undefined}>
          {showOverview ? <>
            <div className={styles.multiHeader}>
              <span className={styles.multiHeaderMeta}>
                <strong>{chatText.gitBranch.repoCount(repos.length)}</strong>
              </span>
              {pullableRepos.length > 0 && <button
                type="button"
                className={styles.repoPullBtn}
                disabled={busy}
                aria-busy={pullingAll}
                title={pullingAll ? chatText.gitBranch.pullingAll : chatText.gitBranch.pullHint}
                onClick={() => void pullAllRepos()}
              >
                {pullingAll
                  ? <RefreshCw size={12} className={styles.spin} aria-hidden="true" />
                  : <ArrowDown size={12} aria-hidden="true" />}
                {chatText.gitBranch.pullRepos(pullableRepos.length)}
              </button>}
              {fetchableRepos.length > 0 && <button
                type="button"
                className={styles.refreshBtn}
                disabled={busy}
                title={chatText.gitBranch.checkAllRemotes}
                aria-label={chatText.gitBranch.checkAllRemotes}
                onClick={() => void fetchAllRemotes()}
              >
                <RefreshCw size={14} className={fetchingAll || anyBackgroundFetching ? styles.spin : undefined} aria-hidden="true" />
              </button>}
              <small className={styles.headerSummary} title={overviewSummary}>{overviewSummary}</small>
            </div>
            <div className={styles.divider} role="separator" />
            <div className={styles.repoList}>
              {repos.map(repo => {
                const name = repoDisplayName(repo);
                const branchText = repoBranchLabel(repo);
                const canQuickPull = isFastForwardable(repo);
                const isPullingThis = pullingRepoPath === repo.path || (pullingAll && canQuickPull);
                const isSelected = showSideSubmenu && activeRepo?.path === repo.path;
                return <div key={repo.path} className={styles.repoRow} data-selected={isSelected ? "true" : undefined}>
                  <button
                    type="button"
                    className={styles.repoMain}
                    disabled={busy}
                    aria-label={chatText.gitBranch.openRepo(name)}
                    aria-expanded={sideBySide ? isSelected : undefined}
                    title={`${name} · ${branchText}`}
                    onClick={() => selectRepo(repo.path)}
                  >
                    <span className={styles.repoInfo}>
                      <span className={styles.repoTitle}>{name}</span>
                      <span className={styles.repoSub}>
                        <GitBranchIcon size={12} />
                        <span className={styles.repoBranchText}>{branchText}</span>
                        {(repo.ci?.state === "running" || repo.ci?.state === "failure") && (
                          <span
                            className={styles.ciDotSmall}
                            data-state={repo.ci.state}
                            aria-hidden="true"
                          />
                        )}
                        {!canQuickPull && repo.behind > 0 && <span className={styles.behindCount}>↓{repo.behind}</span>}
                        {repo.ahead > 0 && <span className={styles.aheadCount}>↑{repo.ahead}</span>}
                        {repo.dirtyCount > 0 && <span className={styles.dirtyTag}>• {repo.dirtyCount}</span>}
                      </span>
                    </span>
                  </button>
                  {canQuickPull && <button
                    type="button"
                    className={styles.repoPullBtn}
                    disabled={busy}
                    title={chatText.gitBranch.pullRepo(name)}
                    aria-label={`${chatText.gitBranch.pullRepo(name)} (${chatText.gitBranch.behindCount(repo.behind)})`}
                    onClick={() => void pullRepo(repo, false)}
                  >
                    {isPullingThis
                      ? <RefreshCw size={12} className={styles.spin} aria-hidden="true" />
                      : <ArrowDown size={12} aria-hidden="true" />}
                    <span>{repo.behind}</span>
                  </button>}
                  <span className={styles.repoChevronWrap} aria-hidden="true">
                    <ChevronRight size={14} className={styles.repoChevron} />
                  </span>
                </div>;
              })}
            </div>
            {!showSideSubmenu && actionError && <div className={styles.error} role="alert">{actionError}</div>}
          </> : activeRepo ? renderDetailContent(activeRepo, multi) : null}
        </div>
        {showSideSubmenu && activeRepo && <div
          key={activeRepo.path}
          data-glass="overlay"
          className={styles.subPanel}
          role="region"
          aria-label={repoDisplayName(activeRepo)}
        >
          {renderDetailContent(activeRepo, false)}
        </div>}
      </div>
    </details>
    {commitTarget && <GitCommitDialog
      repoPath={commitTarget.path}
      repoName={commitTarget.name}
      initialTab={commitTarget.initialTab}
      onClose={() => setCommitTarget(null)}
      onBranchUpdated={updated => {
        queryClient.setQueryData<GitBranch>(
          ["git-branch", rootFolder],
          current => patchRepoState(current, commitTarget.path, updated),
        );
        scheduleCiFollowup(4500);
      }}
    />}
  </>;
}

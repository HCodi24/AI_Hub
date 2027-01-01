import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { gitBranchApi, type GitBranch, type GitRepoBranch } from "@/apis/git-branch.api";
import { notify } from "@/components/toast/toast";
import { usePopupFit } from "@/lib/use-popup-fit";
import { chatText } from "@/text/chat";
import { GitBranchDetail } from "./git-branch-detail";
import {
  buildTriggerTooltipRows,
  copyText,
  formatFetchedAt,
  getAvailablePopupWidth,
  isFastForwardable,
  patchRepoState,
  repoBranchLabel,
  repoDisplayName,
  SIDE_BY_SIDE_MIN_WIDTH,
} from "./git-branch-utils";
import { GitCommitDialog } from "./git-commit-dialog";
import { GitBranchIcon } from "./git-icons";
import { GitMissingMenu } from "./git-missing-menu";
import { GitRepoList } from "./git-repo-list";
import type { RepoSyncButtonHandlers } from "./git-sync-button";
import styles from "./git-branch-menu.module.css";

type Props = {
  folder: string;
  chatBusy: boolean;
  onResolveConflicts: (text: string) => Promise<boolean> | undefined;
};

export function GitBranchMenu({ folder, chatBusy, onResolveConflicts }: Props) {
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
        hasConflicts: data.hasConflicts,
        mergeState: data.mergeState,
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

  return <GitBranchMenuContent key={folder} rootFolder={folder} repos={repos} onRefresh={refresh}
    chatBusy={chatBusy} onResolveConflicts={onResolveConflicts} />;
}

function GitBranchMenuContent({ rootFolder, repos, onRefresh, chatBusy, onResolveConflicts }: {
  rootFolder: string;
  repos: GitRepoBranch[];
  onRefresh: () => void;
} & Pick<Props, "chatBusy" | "onResolveConflicts">) {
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
  const [resolvingRepoPath, setResolvingRepoPath] = useState<string | null>(null);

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
  const pullableRepos = useMemo(() => repos.filter(isFastForwardable), [repos]);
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
    if (sideBySide && selectedRepoPath === path) setSelectedRepoPath(null);
    else setSelectedRepoPath(path);
    setFilter("");
    setActionError(null);
  }

  function backToOverview() {
    setSelectedRepoPath(null);
    setFilter("");
    setActionError(null);
  }

  async function copyBranch(name: string) {
    closeMenu();
    const copied = await copyText(name);
    notify(copied ? chatText.gitBranch.copied : chatText.gitBranch.copyFailed);
  }

  async function resolveConflicts(repo: GitRepoBranch) {
    if (busy || chatBusy || resolvingRepoPath) return;
    setResolvingRepoPath(repo.path);
    setActionError(null);
    try {
      const { files, truncated } = await gitBranchApi.status(repo.path);
      const conflictingPaths = files.filter(file => file.status === "conflict").map(file => file.path);
      if (!conflictingPaths.length && !truncated) {
        notify(chatText.gitBranch.noConflicts);
        return;
      }
      const request = onResolveConflicts(chatText.gitBranch.resolveConflictRequest(repo.path, conflictingPaths, truncated));
      if (!request) {
        notify(chatText.gitBranch.resolveConflictUnavailable);
        return;
      }
      closeMenu();
      if (!await request) notify(chatText.gitBranch.resolveConflictUnavailable);
    } catch (error: unknown) {
      const message = error instanceof Error && error.message ? error.message : chatText.gitBranch.resolveConflictFailed;
      setActionError(message);
      notify(message);
    } finally {
      setResolvingRepoPath(null);
      onRefresh();
    }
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

  async function mergeRepo(repo: GitRepoBranch, action: "merge" | "continueMerge") {
    const continuing = action === "continueMerge";
    const branch = repo.branch;
    if (busy || (continuing ? chatBusy || resolvingRepoPath !== null : !branch)) return;
    setMergingRepoPath(repo.path);
    setActionError(null);
    try {
      const updated = continuing
        ? await gitBranchApi.continueMerge(repo.path)
        : await gitBranchApi.pull(repo.path, branch ?? undefined);
      queryClient.setQueryData<GitBranch>(["git-branch", rootFolder], current => patchRepoState(current, repo.path, updated));
      const message = continuing
        ? chatText.gitBranch.mergeCompleted
        : chatText.gitBranch.merged(updated.branch ?? branch ?? repoBranchLabel(repo));
      notify(multi ? `${repoDisplayName(repo)}: ${message}` : message);
    } catch (error: unknown) {
      const fallback = continuing ? chatText.gitBranch.continueMergeFailed : chatText.gitBranch.mergeFailed;
      const message = error instanceof Error && error.message ? error.message : fallback;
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
        pullableRepos.map(async repo => ({ repo, updated: await gitBranchApi.pull(repo.path) })),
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
        fetchableRepos.map(async repo => ({ repo, updated: await gitBranchApi.fetch(repo.path) })),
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

  const tooltipRowsJson = useMemo(() => {
    const rows = buildTriggerTooltipRows(repos, singleRepo, triggerCiState, triggerCiLabel);
    return rows ? JSON.stringify(rows) : undefined;
  }, [repos, singleRepo, triggerCiLabel, triggerCiState]);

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

  const syncHandlers: RepoSyncButtonHandlers = {
    busy,
    chatBusy,
    sideBySide,
    pullingRepoPath,
    pullingAll,
    mergingRepoPath,
    pushingRepoPath,
    resolvingRepoPath,
    onResolveConflicts: resolveConflicts,
    onPullRepo: pullRepo,
    onMergeRepo: mergeRepo,
    onPushRepo: pushRepo,
  };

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
          {showOverview ? <GitRepoList
            repos={repos}
            activeRepoPath={activeRepo?.path ?? null}
            sideBySide={sideBySide}
            showSideSubmenu={showSideSubmenu}
            busy={busy}
            pullableCount={pullableRepos.length}
            fetchableCount={fetchableRepos.length}
            pullingAll={pullingAll}
            fetchingAll={fetchingAll}
            anyBackgroundFetching={anyBackgroundFetching}
            overviewSummary={overviewSummary}
            actionError={actionError}
            syncHandlers={syncHandlers}
            onSelectRepo={selectRepo}
            onOpenCommit={openCommitDialog}
            onPullAll={pullAllRepos}
            onFetchAll={fetchAllRemotes}
          /> : activeRepo ? <GitBranchDetail
            repo={activeRepo}
            multi={multi}
            showBack={multi}
            busy={busy}
            filter={filter}
            switchingBranch={switchingBranch}
            fetchingRepoPath={fetchingRepoPath}
            actionError={actionError}
            syncHandlers={syncHandlers}
            onFilterChange={setFilter}
            onBack={backToOverview}
            onFetchSingle={fetchSingleRemote}
            onOpenCommit={openCommitDialog}
            onSwitchBranch={switchBranch}
            onCopyBranch={name => void copyBranch(name)}
          /> : null}
        </div>
        {showSideSubmenu && activeRepo && <div
          key={activeRepo.path}
          data-glass="overlay"
          className={styles.subPanel}
          role="region"
          aria-label={repoDisplayName(activeRepo)}
        >
          <GitBranchDetail
            repo={activeRepo}
            multi={multi}
            showBack={false}
            busy={busy}
            filter={filter}
            switchingBranch={switchingBranch}
            fetchingRepoPath={fetchingRepoPath}
            actionError={actionError}
            syncHandlers={syncHandlers}
            onFilterChange={setFilter}
            onBack={backToOverview}
            onFetchSingle={fetchSingleRemote}
            onOpenCommit={openCommitDialog}
            onSwitchBranch={switchBranch}
            onCopyBranch={name => void copyBranch(name)}
          />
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

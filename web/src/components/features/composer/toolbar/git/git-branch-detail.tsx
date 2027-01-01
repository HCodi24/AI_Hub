import { useMemo } from "react";
import { Check, ChevronLeft, Copy, ExternalLink, GitCommitHorizontal, RefreshCw } from "lucide-react";
import type { GitRepoBranch } from "@/apis/git-branch.api";
import { Button } from "@/components/button/button";
import { IconButton } from "@/components/icon-button/icon-button";
import { Input } from "@/components/input/input";
import { chatText } from "@/text/chat";
import {
  EMPTY_BRANCHES,
  formatFetchedAt,
  repoBranchLabel,
  repoDisplayName,
  repoSyncAction,
  SEARCH_THRESHOLD,
} from "./git-branch-utils";
import { GitRepoSyncButton, type RepoSyncButtonHandlers } from "./git-sync-button";
import styles from "./git-branch-menu.module.css";
import viewStyles from "./git-branch-views.module.css";

type Props = {
  repo: GitRepoBranch;
  multi: boolean;
  showBack: boolean;
  busy: boolean;
  filter: string;
  switchingBranch: string | null;
  fetchingRepoPath: string | null;
  actionError: string | null;
  syncHandlers: RepoSyncButtonHandlers;
  onFilterChange: (value: string) => void;
  onBack: () => void;
  onFetchSingle: (repo: GitRepoBranch) => Promise<void>;
  onOpenCommit: (repo: GitRepoBranch, tab: "changes" | "history") => void;
  onSwitchBranch: (repo: GitRepoBranch, target: string) => Promise<void>;
  onCopyBranch: (branch: string) => void;
};

export function GitBranchDetail({
  repo,
  multi,
  showBack,
  busy,
  filter,
  switchingBranch,
  fetchingRepoPath,
  actionError,
  syncHandlers,
  onFilterChange,
  onBack,
  onFetchSingle,
  onOpenCommit,
  onSwitchBranch,
  onCopyBranch,
}: Props) {
  const detailBranches = repo.branches.length ? repo.branches : EMPTY_BRANCHES;
  const showSearch = detailBranches.length > SEARCH_THRESHOLD;
  const visibleBranches = useMemo(() => {
    const needle = filter.trim().toLowerCase();
    if (!needle) return detailBranches;
    return detailBranches.filter(name => name.toLowerCase().includes(needle));
  }, [detailBranches, filter]);

  const branch = repo.branch || null;
  const detachedHead = repo.detachedHead || null;
  const remote = repo.remote || null;
  const upstream = repo.upstream || null;
  const ahead = repo.ahead;
  const behind = repo.behind;
  const dirtyCount = repo.dirtyCount;
  const remoteName = remote ?? "origin";
  const isFetchingThis = fetchingRepoPath === repo.path || repo.fetching;
  const fetchedLabel = isFetchingThis ? chatText.gitBranch.checkingRemote : formatFetchedAt(repo.lastFetchedAt);
  const detailTitle = multi ? repoDisplayName(repo) : repoBranchLabel(repo);
  const syncAction = repoSyncAction(repo);
  const syncSummary = syncAction === "merge"
    ? `${chatText.gitBranch.behindCount(behind)} · ${chatText.gitBranch.aheadCount(ahead)}`
    : ahead > 0
      ? chatText.gitBranch.aheadCount(ahead)
      : behind > 0
        ? remoteName
        : chatText.gitBranch.synced(remoteName);
  const remoteSummary = repo.hasConflicts
    ? chatText.gitBranch.unresolvedConflicts
    : repo.mergeState !== "none" ? chatText.gitBranch.mergePending
      : fetchedLabel ? `${syncSummary} · ${fetchedLabel}` : syncSummary;
  const showSummary = Boolean(upstream || repo.hasConflicts || repo.mergeState !== "none");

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
    {(multi || showSummary) && <div
      className={viewStyles.detailHeader}
      data-with-back={showBack ? "true" : undefined}
      data-with-remote={showSummary ? "true" : undefined}
    >
      {showBack && <IconButton
        type="button"
        className={viewStyles.backBtn}
        disabled={busy}
        aria-label={chatText.gitBranch.backToRepos}
        onClick={onBack}
      >
        <ChevronLeft size={15} />
      </IconButton>}
      <strong title={detailTitle}>{detailTitle}</strong>
      <GitRepoSyncButton repo={repo} action={syncAction} inList={false} handlers={syncHandlers} />
      {upstream && <IconButton
        type="button"
        className={viewStyles.refreshBtn}
        disabled={busy}
        aria-label={chatText.gitBranch.checkRemote}
        onClick={() => void onFetchSingle(repo)}
      >
        <RefreshCw size={14} className={isFetchingThis ? styles.spin : undefined} />
      </IconButton>}
      {showSummary && <small className={viewStyles.headerSummary} title={remoteSummary}>{remoteSummary}</small>}
    </div>}
    {detachedHead && <div className={viewStyles.detached}>
      <span>{chatText.gitBranch.detached}</span>
      <code>{detachedHead}</code>
    </div>}
    {showSummary && <div className={styles.divider} role="separator" />}
    {ci && ciTitle && <>
      <a
        className={viewStyles.ciRow}
        href={failureStep?.logUrl ?? ci.htmlUrl}
        target="_blank"
        rel="noopener noreferrer"
        title={`${ciTitle} · ${ci.workflowName} (${ciAction})`}
        aria-label={`${ciTitle} · ${ci.workflowName} · ${ciAction}`}
      >
        <span className={styles.ciDot} data-state={ci.state} aria-hidden="true" />
        <span className={viewStyles.ciRowText}>
          <strong>{ciTitle}</strong>
          <small>{ci.workflowName}</small>
        </span>
        {failureStep
          ? <span className={viewStyles.ciLogAction} aria-hidden="true">
              {chatText.gitBranch.ci.viewLog}
              <ExternalLink size={13} />
            </span>
          : <ExternalLink size={13} className={viewStyles.ciExternalIcon} aria-hidden="true" />}
      </a>
      <div className={styles.divider} role="separator" />
    </>}
    <Button variant="plain"
      type="button"
      className={viewStyles.commitButton}
      disabled={busy}
      onClick={() => onOpenCommit(repo, dirtyCount > 0 ? "changes" : "history")}
    >
      <GitCommitHorizontal size={15} className={viewStyles.commitIcon} aria-hidden="true" />
      <span className={viewStyles.itemLabel}>
        {dirtyCount > 0 ? chatText.gitBranch.openCommit : chatText.gitBranch.openHistory}
      </span>
      {dirtyCount > 0 && <span className={styles.dirtyBadge}>{chatText.gitBranch.dirtyCount(dirtyCount)}</span>}
    </Button>
    <div className={styles.divider} role="separator" />
    <div className={viewStyles.heading}>{chatText.gitBranch.localBranches}</div>
    {showSearch && <Input
      type="search"
      className={viewStyles.search}
      value={filter}
      onChange={event => onFilterChange(event.target.value)}
      placeholder={chatText.gitBranch.searchPlaceholder}
      aria-label={chatText.gitBranch.searchPlaceholder}
    />}
    <div className={viewStyles.list}>
      {visibleBranches.length > 0 ? visibleBranches.map(name => {
        const active = name === branch;
        const switchingThis = switchingBranch === name;
        return <Button variant="plain"
          key={name}
          type="button"
          className={viewStyles.item}
          data-active={active ? "true" : undefined}
          aria-current={active ? "true" : undefined}
          disabled={busy}
          title={name}
          onClick={() => void onSwitchBranch(repo, name)}
        >
          <span className={viewStyles.itemLabel}>{name}</span>
          {switchingThis
            ? <span className={viewStyles.hint}>{chatText.gitBranch.switching}</span>
            : active && <Check size={15} className={viewStyles.activeIcon} aria-hidden="true" />}
        </Button>;
      }) : <div className={viewStyles.empty}>
        {detailBranches.length > 0 ? chatText.gitBranch.noMatchingBranch : chatText.gitBranch.noBranches}
      </div>}
    </div>
    {actionError && <div className={styles.error} role="alert">{actionError}</div>}
    {branch && <>
      <div className={styles.divider} role="separator" />
      <Button variant="plain" type="button" className={viewStyles.item} disabled={busy} onClick={() => onCopyBranch(branch)}>
        <Copy size={15} aria-hidden="true" />
        <span className={viewStyles.itemLabel}>{chatText.gitBranch.copyBranch}</span>
      </Button>
    </>}
  </>;
}

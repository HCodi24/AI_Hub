import { ArrowDown, ChevronRight, GitCommitHorizontal, RefreshCw } from "lucide-react";
import type { GitRepoBranch } from "@/apis/git-branch.api";
import { Button } from "@/components/button/button";
import { IconButton } from "@/components/icon-button/icon-button";
import { chatText } from "@/text/chat";
import { repoBranchLabel, repoDisplayName, repoSyncAction } from "./git-branch-utils";
import { GitBranchIcon } from "./git-icons";
import { GitRepoSyncButton, type RepoSyncButtonHandlers } from "./git-sync-button";
import styles from "./git-branch-menu.module.css";
import viewStyles from "./git-branch-views.module.css";

type Props = {
  repos: GitRepoBranch[];
  activeRepoPath: string | null;
  sideBySide: boolean;
  showSideSubmenu: boolean;
  busy: boolean;
  pullableCount: number;
  fetchableCount: number;
  pullingAll: boolean;
  fetchingAll: boolean;
  anyBackgroundFetching: boolean;
  overviewSummary: string;
  actionError: string | null;
  syncHandlers: RepoSyncButtonHandlers;
  onSelectRepo: (path: string) => void;
  onOpenCommit: (repo: GitRepoBranch, tab: "changes" | "history") => void;
  onPullAll: () => Promise<void>;
  onFetchAll: () => Promise<void>;
};

export function GitRepoList({
  repos,
  activeRepoPath,
  sideBySide,
  showSideSubmenu,
  busy,
  pullableCount,
  fetchableCount,
  pullingAll,
  fetchingAll,
  anyBackgroundFetching,
  overviewSummary,
  actionError,
  syncHandlers,
  onSelectRepo,
  onOpenCommit,
  onPullAll,
  onFetchAll,
}: Props) {
  return <>
    <div className={viewStyles.multiHeader}>
      <span className={viewStyles.multiHeaderMeta}>
        <strong>{chatText.gitBranch.repoCount(repos.length)}</strong>
      </span>
      {pullableCount > 0 && <Button variant="plain"
        type="button"
        className={viewStyles.repoPullBtn}
        disabled={busy}
        aria-busy={pullingAll}
        title={pullingAll ? chatText.gitBranch.pullingAll : chatText.gitBranch.pullHint}
        onClick={() => void onPullAll()}
      >
        {pullingAll
          ? <RefreshCw size={12} className={styles.spin} aria-hidden="true" />
          : <ArrowDown size={12} aria-hidden="true" />}
        {chatText.gitBranch.pullRepos(pullableCount)}
      </Button>}
      {fetchableCount > 0 && <IconButton
        type="button"
        className={viewStyles.refreshBtn}
        disabled={busy}
        aria-label={chatText.gitBranch.checkAllRemotes}
        onClick={() => void onFetchAll()}
      >
        <RefreshCw size={14} className={fetchingAll || anyBackgroundFetching ? styles.spin : undefined} />
      </IconButton>}
      <small className={viewStyles.headerSummary} title={overviewSummary}>{overviewSummary}</small>
    </div>
    <div className={styles.divider} role="separator" />
    <div className={viewStyles.repoList}>
      {repos.map(repo => {
        const name = repoDisplayName(repo);
        const branchText = repoBranchLabel(repo);
        const syncAction = repoSyncAction(repo);
        const isSelected = showSideSubmenu && activeRepoPath === repo.path;
        return <div key={repo.path} className={viewStyles.repoRow} data-selected={isSelected ? "true" : undefined}>
          <Button variant="plain"
            type="button"
            className={viewStyles.repoMain}
            disabled={busy}
            aria-label={chatText.gitBranch.openRepo(name)}
            aria-expanded={sideBySide ? isSelected : undefined}
            title={`${name} · ${branchText}`}
            onClick={() => onSelectRepo(repo.path)}
          >
            <span className={viewStyles.repoInfo}>
              <span className={viewStyles.repoTitle}>{name}</span>
              <span className={viewStyles.repoSub}>
                <GitBranchIcon size={12} />
                <span className={viewStyles.repoBranchText}>{branchText}</span>
                {(repo.ci?.state === "running" || repo.ci?.state === "failure") && (
                  <span
                    className={styles.ciDotSmall}
                    data-state={repo.ci.state}
                    aria-hidden="true"
                  />
                )}
                {syncAction !== "pull" && repo.behind > 0 && <span className={styles.behindCount}>↓{repo.behind}</span>}
                {syncAction !== "push" && repo.ahead > 0 && <span className={styles.aheadCount}>↑{repo.ahead}</span>}
                {repo.dirtyCount > 0 && <span className={styles.dirtyTag}>• {repo.dirtyCount}</span>}
              </span>
            </span>
          </Button>
          {repo.dirtyCount > 0 && <Button variant="plain"
            type="button"
            className={viewStyles.repoPullBtn}
            disabled={busy}
            aria-label={chatText.gitBranch.commitRepo(name)}
            title={chatText.gitBranch.commitRepo(name)}
            onClick={() => onOpenCommit(repo, "changes")}
          >
            {!syncAction && <GitCommitHorizontal size={12} aria-hidden="true" />}
            {chatText.gitBranch.openCommit}
          </Button>}
          <GitRepoSyncButton repo={repo} action={syncAction} inList handlers={syncHandlers} />
          <span className={viewStyles.repoChevronWrap} aria-hidden="true">
            <ChevronRight size={14} className={viewStyles.repoChevron} />
          </span>
        </div>;
      })}
    </div>
    {!showSideSubmenu && actionError && <div className={styles.error} role="alert">{actionError}</div>}
  </>;
}

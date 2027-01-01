import { AlertTriangle, ArrowDown, ArrowUp, GitMerge, RefreshCw } from "lucide-react";
import type { GitRepoBranch } from "@/apis/git-branch.api";
import { Button } from "@/components/button/button";
import { chatText } from "@/text/chat";
import { repoDisplayName, type RepoSyncAction } from "./git-branch-utils";
import styles from "./git-branch-menu.module.css";
import viewStyles from "./git-branch-views.module.css";

export type RepoSyncButtonHandlers = {
  busy: boolean;
  chatBusy: boolean;
  sideBySide: boolean;
  pullingRepoPath: string | null;
  pullingAll: boolean;
  mergingRepoPath: string | null;
  pushingRepoPath: string | null;
  resolvingRepoPath: string | null;
  onResolveConflicts: (repo: GitRepoBranch) => Promise<void>;
  onPullRepo: (repo: GitRepoBranch, closeOnSuccess: boolean) => Promise<void>;
  onMergeRepo: (repo: GitRepoBranch, action: "merge" | "continueMerge") => Promise<void>;
  onPushRepo: (repo: GitRepoBranch, closeOnSuccess: boolean) => Promise<void>;
};

export function GitRepoSyncButton({
  repo,
  action,
  inList,
  handlers,
}: {
  repo: GitRepoBranch;
  action: RepoSyncAction;
  inList: boolean;
  handlers: RepoSyncButtonHandlers;
}) {
  if (!action) return null;
  const remote = repo.remote ?? "origin";
  const closeOnSuccess = !inList && !handlers.sideBySide;
  const resolving = handlers.resolvingRepoPath === repo.path;
  const sync = {
    resolve: {
      busy: resolving,
      busyLabel: chatText.gitBranch.resolvingConflicts,
      label: chatText.gitBranch.resolveConflictLabel(repoDisplayName(repo)),
      text: resolving ? chatText.gitBranch.resolvingConflicts : chatText.gitBranch.resolveConflicts,
      run: () => handlers.onResolveConflicts(repo),
    },
    pull: {
      busy: handlers.pullingRepoPath === repo.path || handlers.pullingAll,
      busyLabel: chatText.gitBranch.pulling,
      label: chatText.gitBranch.pullCommitsFrom(repo.behind, remote),
      text: inList ? repo.behind : chatText.gitBranch.pullCommits(repo.behind),
      run: () => handlers.onPullRepo(repo, closeOnSuccess),
    },
    merge: {
      busy: handlers.mergingRepoPath === repo.path,
      busyLabel: chatText.gitBranch.pullingAndMerging,
      label: chatText.gitBranch.pullAndMergeLabel(repo.behind, repo.ahead, remote),
      text: chatText.gitBranch.pullAndMerge,
      run: () => handlers.onMergeRepo(repo, "merge"),
    },
    continueMerge: {
      busy: handlers.mergingRepoPath === repo.path,
      busyLabel: chatText.gitBranch.continuingMerge,
      label: chatText.gitBranch.continueMerge,
      text: chatText.gitBranch.continueMerge,
      run: () => handlers.onMergeRepo(repo, "continueMerge"),
    },
    push: {
      busy: handlers.pushingRepoPath === repo.path,
      busyLabel: chatText.gitBranch.pushing,
      label: `${chatText.gitBranch.pushRemote(remote)} · ${chatText.gitBranch.pushHint(repo.ahead)}`,
      text: inList ? repo.ahead : chatText.gitBranch.pushRemote(remote),
      run: () => handlers.onPushRepo(repo, closeOnSuccess),
    },
  }[action];

  const actionLabel = sync.busy ? sync.busyLabel : sync.label;
  const resolvingAction = action === "resolve";
  const label = inList && !resolvingAction ? `${repoDisplayName(repo)}: ${actionLabel}` : actionLabel;
  const waitsForChat = resolvingAction || action === "continueMerge";
  const Icon = resolvingAction ? AlertTriangle : action === "continueMerge" ? GitMerge : action === "push" ? ArrowUp : ArrowDown;

  return <Button variant="plain"
    type="button"
    className={viewStyles.repoPullBtn}
    data-conflict={resolvingAction ? "true" : undefined}
    disabled={handlers.busy || (waitsForChat && (handlers.chatBusy || handlers.resolvingRepoPath !== null))}
    aria-busy={sync.busy}
    aria-label={label}
    title={label}
    onClick={() => void sync.run()}
  >
    {sync.busy
      ? <RefreshCw size={12} className={styles.spin} aria-hidden="true" />
      : <Icon size={12} aria-hidden="true" />}
    {sync.text}
  </Button>;
}

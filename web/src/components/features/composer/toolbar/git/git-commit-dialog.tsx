import { useMemo, useState, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, GitCommitHorizontal, RefreshCw } from "lucide-react";
import { gitBranchApi, type GitBranch } from "@/apis/git-branch.api";
import { Button } from "@/components/button/button";
import { Dialog } from "@/components/dialog/dialog";
import { parseDiff } from "@/components/features/chat/file_changes/diff-panel";
import { IconButton } from "@/components/icon-button/icon-button";
import { Textarea } from "@/components/input/input";
import { PillTabs, type PillTab } from "@/components/pill-tabs/pill-tabs";
import { Spinner } from "@/components/spinner/spinner";
import { notify } from "@/components/toast/toast";
import { chatText } from "@/text/chat";
import { GitCommitChangesPane } from "./git-commit-changes-pane";
import { GitCommitHistoryDetailPane, GitCommitHistoryListPane } from "./git-commit-history-pane";
import { EMPTY_COMMIT_FILES, EMPTY_COMMITS, EMPTY_FILES } from "./git-commit-utils";
import { GitDiffView } from "./git-diff-view";
import { GitBranchIcon } from "./git-icons";
import styles from "./git-commit-dialog.module.css";
import diffStyles from "./git-diff-view.module.css";

type TabMode = "changes" | "history";

type Props = {
  repoPath: string;
  repoName?: string;
  initialTab?: TabMode;
  onClose: () => void;
  onBranchUpdated: (updated: GitBranch) => void;
};

export function GitCommitDialog({ repoPath, repoName, initialTab = "changes", onClose, onBranchUpdated }: Props) {
  const queryClient = useQueryClient();
  const [tab, setTab] = useState<TabMode>(initialTab);
  const [deselected, setDeselected] = useState<Set<string>>(() => new Set());
  const [inspectedPath, setInspectedPath] = useState<string | null>(null);
  const [selectedCommitHash, setSelectedCommitHash] = useState<string | null>(null);
  const [inspectedHistoryFile, setInspectedHistoryFile] = useState<string | null>(null);
  const [message, setMessage] = useState("");
  const [submitting, setSubmitting] = useState<"commit" | "push" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const statusQuery = useQuery({
    queryKey: ["git-commit-status", repoPath],
    queryFn: ({ signal }) => gitBranchApi.status(repoPath, signal),
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const historyQuery = useQuery({
    queryKey: ["git-commit-history", repoPath],
    queryFn: ({ signal }) => gitBranchApi.history(repoPath, 50, signal),
    enabled: tab === "history",
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const statusData = statusQuery.data;
  const files = statusData?.files ?? EMPTY_FILES;
  const commits = historyQuery.data?.commits ?? EMPTY_COMMITS;

  const selectedFiles = useMemo(
    () => files.filter(file => file.status !== "conflict" && !deselected.has(file.path)),
    [files, deselected],
  );
  const selectableCount = useMemo(
    () => files.filter(file => file.status !== "conflict").length,
    [files],
  );
  const allSelected = selectableCount > 0 && selectedFiles.length === selectableCount;
  const someSelected = selectedFiles.length > 0 && !allSelected;

  const activeFile = useMemo(() => {
    if (!files.length) return null;
    if (inspectedPath && files.some(file => file.path === inspectedPath)) return inspectedPath;
    return files[0]?.path ?? null;
  }, [files, inspectedPath]);

  const activeFileEntry = useMemo(
    () => files.find(file => file.path === activeFile) ?? null,
    [files, activeFile],
  );

  const activeCommit = useMemo(() => {
    if (!commits.length) return null;
    if (selectedCommitHash) {
      const found = commits.find(item => item.hash === selectedCommitHash);
      if (found) return found;
    }
    return commits[0] ?? null;
  }, [commits, selectedCommitHash]);

  const commitFilesQuery = useQuery({
    queryKey: ["git-commit-files", repoPath, activeCommit?.hash ?? null],
    queryFn: ({ signal }) => gitBranchApi.commitFiles(repoPath, activeCommit!.hash, signal),
    enabled: tab === "history" && Boolean(activeCommit?.hash),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const commitFiles = commitFilesQuery.data?.files ?? EMPTY_COMMIT_FILES;

  const activeHistoryFile = useMemo(() => {
    if (!commitFiles.length) return null;
    if (inspectedHistoryFile && commitFiles.some(file => file.path === inspectedHistoryFile)) {
      return inspectedHistoryFile;
    }
    return commitFiles[0]?.path ?? null;
  }, [commitFiles, inspectedHistoryFile]);

  const activeHistoryFileEntry = useMemo(
    () => commitFiles.find(file => file.path === activeHistoryFile) ?? null,
    [commitFiles, activeHistoryFile],
  );

  const changesDiffQuery = useQuery({
    queryKey: ["git-commit-diff", repoPath, activeFile],
    queryFn: ({ signal }) => gitBranchApi.diff(repoPath, activeFile!, signal),
    enabled: tab === "changes" && Boolean(activeFile),
    staleTime: 0,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const historyDiffQuery = useQuery({
    queryKey: [
      "git-commit-history-diff",
      repoPath,
      activeCommit?.hash ?? null,
      activeHistoryFile,
      activeHistoryFileEntry?.oldPath ?? null,
    ],
    queryFn: ({ signal }) => gitBranchApi.diff(repoPath, activeHistoryFile!, signal, {
      commit: activeCommit!.hash,
      oldFile: activeHistoryFileEntry?.oldPath ?? null,
    }),
    enabled: tab === "history" && Boolean(activeCommit?.hash && activeHistoryFile),
    staleTime: 60_000,
    refetchOnWindowFocus: false,
    retry: false,
  });

  const activeDiffQuery = tab === "changes" ? changesDiffQuery : historyDiffQuery;
  const diffSections = useMemo(
    () => (activeDiffQuery.data?.diff ? parseDiff(activeDiffQuery.data.diff) : []),
    [activeDiffQuery.data?.diff],
  );

  function toggleFile(path: string) {
    setDeselected(prev => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }

  function toggleAll() {
    if (allSelected) setDeselected(new Set(files.map(file => file.path)));
    else setDeselected(new Set());
  }

  async function refreshCurrentTab() {
    setActionError(null);
    if (tab === "changes") {
      await statusQuery.refetch();
      if (activeFile) await changesDiffQuery.refetch();
    } else {
      await historyQuery.refetch();
      if (activeCommit) await commitFilesQuery.refetch();
      if (activeCommit && activeHistoryFile) await historyDiffQuery.refetch();
    }
  }

  async function copyCommitHash(hash: string, shortHash: string) {
    try {
      await navigator.clipboard.writeText(hash);
      notify(chatText.gitBranch.commitDialog.copiedHash(shortHash));
    } catch {
      notify(chatText.copyError);
    }
  }

  const trimmedMessage = message.trim();
  const canSubmit = submitting === null && selectedFiles.length > 0 && trimmedMessage.length > 0;
  const canPush = Boolean(statusData?.canPush);
  const pushDisabledReason = statusData?.detachedHead
    ? chatText.gitBranch.commitDialog.detachedPushDisabled
    : !canPush
      ? chatText.gitBranch.commitDialog.noRemotePushDisabled
      : undefined;

  async function submitCommit(push: boolean) {
    if (!canSubmit || (push && !canPush)) return;
    setSubmitting(push ? "push" : "commit");
    setActionError(null);
    try {
      const result = await gitBranchApi.commit({
        path: repoPath,
        message: trimmedMessage,
        files: selectedFiles.map(file => file.path),
        push,
      });
      onBranchUpdated(result.branchInfo);
      void queryClient.invalidateQueries({ queryKey: ["git-commit-history", repoPath] });
      setMessage("");
      if (push && result.pushError) {
        const msg = chatText.gitBranch.commitDialog.committedPushFailed(result.commitHash, result.pushError);
        setActionError(msg);
        notify(msg);
        await statusQuery.refetch();
        return;
      }
      if (push && result.pushed) {
        notify(chatText.gitBranch.commitDialog.committedAndPushed(result.commitHash));
      } else {
        notify(chatText.gitBranch.commitDialog.committed(result.commitHash));
      }
      if (result.branchInfo.dirtyCount === 0) {
        onClose();
      } else {
        setDeselected(new Set());
        await statusQuery.refetch();
      }
    } catch (error: unknown) {
      const msg = error instanceof Error && error.message ? error.message : chatText.gitBranch.commitDialog.commitFailed;
      setActionError(msg);
      notify(msg);
    } finally {
      setSubmitting(null);
    }
  }

  function onMessageKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      if (canSubmit) void submitCommit(false);
    }
  }

  const branchLabel = statusData?.branch
    ?? (statusData?.detachedHead ? chatText.gitBranch.detachedLabel(statusData.detachedHead) : null);

  const isRefreshing = tab === "changes"
    ? statusQuery.isFetching
    : (historyQuery.isFetching || commitFilesQuery.isFetching);

  const modeTabs: PillTab<TabMode>[] = [
    { id: "changes", label: chatText.gitBranch.commitDialog.changesTab, count: statusQuery.isPending ? undefined : files.length },
    { id: "history", label: chatText.gitBranch.commitDialog.historyTab },
  ];

  const refreshButton = (
    <IconButton
      type="button"
      className={styles.refreshBtn}
      disabled={submitting !== null || isRefreshing}
      aria-label={chatText.gitBranch.commitDialog.refresh}
      onClick={() => void refreshCurrentTab()}
    >
      <RefreshCw size={13} className={isRefreshing ? styles.spin : undefined} />
    </IconButton>
  );

  return <Dialog
    wide
    iconClose
    title={chatText.gitBranch.commitTitle(repoName)}
    close={() => { if (!submitting) onClose(); }}
    className={styles.dialog}
  >
    <div className={styles.metaBar}>
      <div className={styles.metaLeft}>
        {branchLabel && <span className={styles.branchTag}>
          <GitBranchIcon size={14} />
          <span>{branchLabel}</span>
        </span>}
        {statusData && (statusData.behind > 0 || statusData.ahead > 0) && <span className={styles.syncTag}>
          {statusData.behind > 0 && <span className={styles.behind}>↓{statusData.behind}</span>}
          {statusData.ahead > 0 && <span className={styles.ahead}>↑{statusData.ahead}</span>}
        </span>}
      </div>
    </div>

    <div className={styles.workspace}>
      <section
        id={`git-commit-panel-${tab}`}
        role="tabpanel"
        aria-labelledby={`git-commit-tab-${tab}`}
        className={styles.filesPane}
        aria-label={tab === "changes"
          ? chatText.gitBranch.commitDialog.filesHeading(selectedFiles.length, files.length)
          : chatText.gitBranch.commitDialog.historyHeading(commits.length)}
      >
        <PillTabs
          tabs={modeTabs}
          value={tab}
          onChange={setTab}
          idPrefix="git-commit"
          label={chatText.gitBranch.commitTitle(repoName)}
          className={styles.modeTabs}
        />

        {tab === "changes" ? (
          <GitCommitChangesPane
            files={files}
            selectedCount={selectedFiles.length}
            selectableCount={selectableCount}
            allSelected={allSelected}
            someSelected={someSelected}
            deselected={deselected}
            activeFile={activeFile}
            submitting={submitting !== null}
            truncated={statusData?.truncated}
            isPending={statusQuery.isPending}
            isError={statusQuery.isError}
            error={statusQuery.error}
            refreshButton={refreshButton}
            onToggleAll={toggleAll}
            onToggleFile={toggleFile}
            onInspectFile={setInspectedPath}
          />
        ) : (
          <GitCommitHistoryListPane
            commits={commits}
            activeCommitHash={activeCommit?.hash ?? null}
            dataUpdatedAt={historyQuery.dataUpdatedAt}
            isPending={historyQuery.isPending}
            isError={historyQuery.isError}
            error={historyQuery.error}
            refreshButton={refreshButton}
            onSelectCommit={hash => {
              setSelectedCommitHash(hash);
              setInspectedHistoryFile(null);
            }}
          />
        )}
      </section>

      <section
        className={styles.diffPane}
        aria-label={(tab === "changes" ? activeFile : activeHistoryFile) ?? chatText.rawDiff}
      >
        {tab === "changes" ? (
          !activeFile ? (
            <div className={diffStyles.diffEmpty}>
              {files.length === 0
                ? chatText.gitBranch.commitDialog.empty
                : chatText.gitBranch.commitDialog.diffPlaceholder}
            </div>
          ) : (
            <GitDiffView
              filePath={activeFile}
              oldPath={activeFileEntry?.oldPath}
              status={activeFileEntry?.status}
              isPending={changesDiffQuery.isPending}
              isError={changesDiffQuery.isError}
              error={changesDiffQuery.error}
              binary={changesDiffQuery.data?.binary}
              truncated={changesDiffQuery.data?.truncated}
              sections={diffSections}
            />
          )
        ) : (
          <GitCommitHistoryDetailPane
            commitsCount={commits.length}
            activeCommit={activeCommit}
            commitFiles={commitFiles}
            commitFilesPending={commitFilesQuery.isPending}
            commitFilesError={commitFilesQuery.isError}
            commitFilesErrorObj={commitFilesQuery.error}
            commitFilesTruncated={commitFilesQuery.data?.truncated}
            activeHistoryFile={activeHistoryFile}
            activeHistoryFileEntry={activeHistoryFileEntry}
            diffPending={historyDiffQuery.isPending}
            diffError={historyDiffQuery.isError}
            diffErrorObj={historyDiffQuery.error}
            diffBinary={historyDiffQuery.data?.binary}
            diffTruncated={historyDiffQuery.data?.truncated}
            diffSections={diffSections}
            onCopyHash={(hash, shortHash) => void copyCommitHash(hash, shortHash)}
            onSelectFile={setInspectedHistoryFile}
          />
        )}
      </section>
    </div>

    {tab === "changes" && <div className={styles.footer}>
      {actionError && <div className={styles.error} role="alert">{actionError}</div>}
      <Textarea
        className={styles.messageInput}
        value={message}
        disabled={submitting !== null || files.length === 0}
        rows={3}
        placeholder={chatText.gitBranch.commitDialog.messagePlaceholder}
        aria-label={chatText.gitBranch.commitDialog.messageLabel}
        onChange={event => setMessage(event.target.value)}
        onKeyDown={onMessageKeyDown}
      />
      <div className={styles.actions}>
        <span className={styles.footerHint}>
          {pushDisabledReason ?? (statusData?.pushRemote ? `Remote: ${statusData.pushRemote}` : "")}
        </span>
        <div className={styles.actionButtons}>
          <Button
            size="sm"
            variant="secondary"
            disabled={!canSubmit}
            aria-busy={submitting === "commit"}
            onClick={() => void submitCommit(false)}
          >
            {submitting === "commit" ? <Spinner inline /> : <GitCommitHorizontal size={15} aria-hidden="true" />}
            <span>
              {submitting === "commit"
                ? chatText.gitBranch.commitDialog.committing
                : chatText.gitBranch.commitDialog.commitBtn(selectedFiles.length)}
            </span>
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={!canSubmit || !canPush}
            aria-busy={submitting === "push"}
            title={pushDisabledReason}
            onClick={() => void submitCommit(true)}
          >
            {submitting === "push" ? <Spinner inline /> : <ArrowUp size={15} aria-hidden="true" />}
            <span>
              {submitting === "push"
                ? chatText.gitBranch.commitDialog.committingAndPushing
                : chatText.gitBranch.commitDialog.commitAndPushBtn(selectedFiles.length)}
            </span>
          </Button>
        </div>
      </div>
    </div>}
  </Dialog>;
}

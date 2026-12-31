import { Input, Textarea } from "@/components/input/input";
import { useMemo, useState, type KeyboardEvent } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Copy, GitCommitHorizontal, RefreshCw } from "lucide-react";
import {
  gitBranchApi,
  type GitBranch,
  type GitCommitFileEntry,
  type GitCommitHistoryEntry,
  type GitStatusFile,
} from "@/apis/git-branch.api";
import { Button } from "@/components/button/button";
import { Dialog } from "@/components/dialog/dialog";
import { parseDiff } from "@/components/features/chat/file_changes/diff-panel";
import { Spinner } from "@/components/spinner/spinner";
import { notify } from "@/components/toast/toast";
import { chatText } from "@/text/chat";
import styles from "./git-commit-dialog.module.css";

type TabMode = "changes" | "history";

type Props = {
  repoPath: string;
  repoName?: string;
  initialTab?: TabMode;
  onClose: () => void;
  onBranchUpdated: (updated: GitBranch) => void;
};

const EMPTY_FILES: GitStatusFile[] = [];
const EMPTY_COMMITS: GitCommitHistoryEntry[] = [];
const EMPTY_COMMIT_FILES: GitCommitFileEntry[] = [];

function StatusSquare({ status, title }: { status: GitStatusFile["status"]; title: string }) {
  return <span className={styles.statusIcon} data-status={status} role="img" aria-label={title} title={title}>
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <rect x="1.25" y="1.25" width="13.5" height="13.5" rx="2.75" stroke="currentColor" strokeWidth="1.5" />
      {status === "modified" && <circle cx="8" cy="8" r="2.25" fill="currentColor" />}
      {(status === "added" || status === "untracked") && <>
        <line x1="8" y1="4.75" x2="8" y2="11.25" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <line x1="4.75" y1="8" x2="11.25" y2="8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </>}
      {status === "deleted" && (
        <line x1="4.75" y1="8" x2="11.25" y2="8" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      )}
      {status === "renamed" && <>
        <line x1="4.5" y1="8" x2="11" y2="8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        <path d="M8.75 5.5 11.25 8l-2.5 2.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
      </>}
      {status === "conflict" && <>
        <line x1="8" y1="4.5" x2="8" y2="8.75" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        <circle cx="8" cy="11.25" r="0.95" fill="currentColor" />
      </>}
    </svg>
  </span>;
}

function splitFilePath(filePath: string) {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  if (idx < 0) return { name: normalized, dir: "" };
  return { name: normalized.slice(idx + 1), dir: normalized.slice(0, idx) };
}

function formatCommitRelative(timestampSec: number, nowMs: number) {
  if (!timestampSec) return "";
  const diffSec = Math.max(0, Math.floor(nowMs / 1000) - timestampSec);
  if (diffSec < 60) return "vừa xong";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} phút trước`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} giờ trước`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} ngày trước`;
  return new Date(timestampSec * 1000).toLocaleDateString("vi-VN");
}

function formatCommitDateTime(timestampSec: number) {
  if (!timestampSec) return "";
  return new Date(timestampSec * 1000).toLocaleString("vi-VN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function GitBranchMiniIcon() {
  return <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <circle cx="6" cy="5.5" r="2.5" />
    <circle cx="6" cy="18.5" r="2.5" />
    <circle cx="18" cy="5.5" r="2.5" />
    <line x1="6" y1="8" x2="6" y2="16" />
    <path d="M18 8v1.5a3 3 0 0 1-3 3H9a3 3 0 0 0-3 3" />
  </svg>;
}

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
    if (allSelected) {
      setDeselected(new Set(files.map(file => file.path)));
    } else {
      setDeselected(new Set());
    }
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

  const refreshButton = (
    <Button variant="plain"
      type="button"
      className={styles.refreshBtn}
      disabled={submitting !== null || isRefreshing}
      title={chatText.gitBranch.commitDialog.refresh}
      aria-label={chatText.gitBranch.commitDialog.refresh}
      onClick={() => void refreshCurrentTab()}
    >
      <RefreshCw size={13} className={isRefreshing ? styles.spin : undefined} aria-hidden="true" />
    </Button>
  );

  function renderDiffBody() {
    if (activeDiffQuery.isPending) {
      return <div className={styles.diffEmpty}>{chatText.gitBranch.commitDialog.diffLoading}</div>;
    }
    if (activeDiffQuery.isError) {
      return <div className={styles.error} role="alert">
        {activeDiffQuery.error instanceof Error ? activeDiffQuery.error.message : chatText.requestError}
      </div>;
    }
    if (activeDiffQuery.data?.binary) {
      return <div className={styles.diffEmpty}>{chatText.gitBranch.commitDialog.diffBinary}</div>;
    }
    if (diffSections.length === 0) {
      return <div className={styles.diffEmpty}>{chatText.gitBranch.commitDialog.diffEmpty}</div>;
    }
    return diffSections.map((section, sectionIndex) => (
      <div key={`${section.path}:${sectionIndex}`} className={styles.diffSection}>
        {section.lines.length > 0 ? <div className={styles.hunk}>
          {section.lines.map((line, lineIndex) => line.kind === "hunk"
            ? <div key={lineIndex} className={styles.hunkHeader}>{line.text}</div>
            : <div key={lineIndex} className={styles.diffRow} data-kind={line.kind}>
              <span className={styles.gutter} aria-hidden="true">{line.oldLine ?? ""}</span>
              <span className={styles.gutter} aria-hidden="true">{line.newLine ?? ""}</span>
              <span className={styles.code}>{line.text || " "}</span>
            </div>)}
        </div> : <pre className={styles.diffMeta}>{section.header.join("\n")}</pre>}
      </div>
    ));
  }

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
          <GitBranchMiniIcon />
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
        className={styles.filesPane}
        aria-label={tab === "changes"
          ? chatText.gitBranch.commitDialog.filesHeading(selectedFiles.length, files.length)
          : chatText.gitBranch.commitDialog.historyHeading(commits.length)}
      >
        <div className={styles.modeTabs} role="tablist">
          <Button variant="plain"
            type="button"
            role="tab"
            className={styles.modeTab}
            aria-selected={tab === "changes"}
            data-active={tab === "changes" ? "true" : undefined}
            onClick={() => setTab("changes")}
          >
            <span>{chatText.gitBranch.commitDialog.changesTab}</span>
            {!statusQuery.isPending && <span className={styles.tabCount}>{files.length}</span>}
          </Button>
          <Button variant="plain"
            type="button"
            role="tab"
            className={styles.modeTab}
            aria-selected={tab === "history"}
            data-active={tab === "history" ? "true" : undefined}
            onClick={() => setTab("history")}
          >
            <span>{chatText.gitBranch.commitDialog.historyTab}</span>
          </Button>
        </div>

        {tab === "changes" ? <>
          <div className={styles.paneHeader}>
            <label
              className={styles.selectAllLabel}
              title={allSelected ? chatText.gitBranch.commitDialog.clearAll : chatText.gitBranch.commitDialog.selectAll}
            >
              <Input
                type="checkbox"
                className={styles.checkbox}
                checked={allSelected}
                disabled={submitting !== null || selectableCount === 0}
                aria-label={allSelected ? chatText.gitBranch.commitDialog.clearAll : chatText.gitBranch.commitDialog.selectAll}
                ref={input => {
                  if (input) input.indeterminate = someSelected;
                }}
                onChange={toggleAll}
              />
              <span className={styles.paneTitle}>
                {chatText.gitBranch.commitDialog.filesHeading(selectedFiles.length, files.length)}
              </span>
            </label>
            <div className={styles.paneHeaderActions}>
              {refreshButton}
            </div>
          </div>
          {statusData?.truncated && <div className={styles.notice}>{chatText.gitBranch.commitDialog.truncatedFiles}</div>}
          {statusQuery.isPending ? (
            <div className={styles.paneState}>{chatText.gitBranch.commitDialog.loading}</div>
          ) : statusQuery.isError ? (
            <div className={styles.paneState}>
              <div className={styles.error} role="alert">
                {statusQuery.error instanceof Error ? statusQuery.error.message : chatText.requestError}
              </div>
            </div>
          ) : files.length === 0 ? (
            <div className={styles.paneState}>{chatText.gitBranch.commitDialog.empty}</div>
          ) : (
            <ul className={styles.fileList}>
              {files.map(file => {
                const { name, dir } = splitFilePath(file.path);
                const checked = file.status !== "conflict" && !deselected.has(file.path);
                const active = file.path === activeFile;
                const statusTitle = chatText.gitBranch.commitDialog.statusLabels[file.status];
                return <li key={file.path} className={styles.fileRow} data-active={active ? "true" : undefined}>
                  <Input
                    type="checkbox"
                    className={styles.checkbox}
                    checked={checked}
                    disabled={submitting !== null || file.status === "conflict"}
                    aria-label={file.path}
                    onChange={() => toggleFile(file.path)}
                  />
                  <Button variant="plain"
                    type="button"
                    className={styles.fileBtn}
                    title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                    onClick={() => setInspectedPath(file.path)}
                  >
                    <span className={styles.filePath}>
                      {dir && <>
                        <span className={styles.fileDir}>{dir}</span>
                        <span className={styles.fileSep}>/</span>
                      </>}
                      <span className={styles.fileName}>{name}</span>
                    </span>
                    <StatusSquare status={file.status} title={statusTitle} />
                  </Button>
                </li>;
              })}
            </ul>
          )}
        </> : <>
          <div className={styles.paneHeader}>
            <span className={styles.paneTitle}>
              {chatText.gitBranch.commitDialog.historyHeading(commits.length)}
            </span>
            <div className={styles.paneHeaderActions}>
              {refreshButton}
            </div>
          </div>
          {historyQuery.isPending ? (
            <div className={styles.paneState}>{chatText.gitBranch.commitDialog.historyLoading}</div>
          ) : historyQuery.isError ? (
            <div className={styles.paneState}>
              <div className={styles.error} role="alert">
                {historyQuery.error instanceof Error ? historyQuery.error.message : chatText.requestError}
              </div>
            </div>
          ) : commits.length === 0 ? (
            <div className={styles.paneState}>{chatText.gitBranch.commitDialog.historyEmpty}</div>
          ) : (
            <ul className={styles.historyList}>
              {commits.map(commit => {
                const active = commit.hash === activeCommit?.hash;
                const relTime = formatCommitRelative(commit.timestamp, historyQuery.dataUpdatedAt);
                return <li key={commit.hash} className={styles.historyItem}>
                  <Button variant="plain"
                    type="button"
                    className={styles.historyBtn}
                    data-active={active ? "true" : undefined}
                    title={`${commit.subject}\n${commit.shortHash} · ${commit.author}`}
                    onClick={() => {
                      setSelectedCommitHash(commit.hash);
                      setInspectedHistoryFile(null);
                    }}
                  >
                    <span className={styles.historySubject}>{commit.subject || commit.shortHash}</span>
                    <span className={styles.historyMeta}>
                      <span className={styles.historyAuthor}>
                        {relTime ? `${commit.author} · ${relTime}` : commit.author}
                      </span>
                      <code className={styles.historyHash}>{commit.shortHash}</code>
                    </span>
                  </Button>
                </li>;
              })}
            </ul>
          )}
        </>}
      </section>

      <section
        className={styles.diffPane}
        aria-label={(tab === "changes" ? activeFile : activeHistoryFile) ?? chatText.rawDiff}
      >
        {tab === "changes" ? (
          !activeFile ? (
            <div className={styles.diffEmpty}>
              {files.length === 0
                ? chatText.gitBranch.commitDialog.empty
                : chatText.gitBranch.commitDialog.diffPlaceholder}
            </div>
          ) : <>
            <div className={styles.paneHeader}>
              <span className={styles.diffPath} title={activeFile}>
                {activeFileEntry?.oldPath ? `${activeFileEntry.oldPath} → ${activeFile}` : activeFile}
              </span>
              {activeFileEntry && <span className={styles.statusPill} data-status={activeFileEntry.status}>
                {chatText.gitBranch.commitDialog.statusLabels[activeFileEntry.status]}
              </span>}
            </div>
            {changesDiffQuery.data?.truncated && <div className={styles.notice}>{chatText.gitBranch.commitDialog.diffTruncated}</div>}
            <div className={styles.diffBody}>{renderDiffBody()}</div>
          </>
        ) : (
          !activeCommit ? (
            <div className={styles.diffEmpty}>
              {commits.length === 0
                ? chatText.gitBranch.commitDialog.historyEmpty
                : chatText.gitBranch.commitDialog.historySelectCommit}
            </div>
          ) : <>
            <div className={styles.commitMeta}>
              <div className={styles.commitMetaTop}>
                <strong className={styles.commitSubject}>{activeCommit.subject || activeCommit.shortHash}</strong>
                <Button variant="plain"
                  type="button"
                  className={styles.hashCopyBtn}
                  title={chatText.gitBranch.commitDialog.copyHash}
                  onClick={() => void copyCommitHash(activeCommit.hash, activeCommit.shortHash)}
                >
                  <code>{activeCommit.shortHash}</code>
                  <Copy size={12} aria-hidden="true" />
                </Button>
              </div>
              <div className={styles.commitMetaSub}>
                <span>{activeCommit.author}</span>
                {activeCommit.timestamp > 0 && <>
                  <span aria-hidden="true">·</span>
                  <span>{formatCommitDateTime(activeCommit.timestamp)}</span>
                </>}
                {!commitFilesQuery.isPending && <>
                  <span aria-hidden="true">·</span>
                  <span>{chatText.gitBranch.commitDialog.historyFilesHeading(commitFiles.length)}</span>
                </>}
              </div>
              {activeCommit.body && <pre className={styles.commitBody}>{activeCommit.body}</pre>}
            </div>

            {commitFilesQuery.isPending ? (
              <div className={styles.diffEmpty}>{chatText.gitBranch.commitDialog.historyFilesLoading}</div>
            ) : commitFilesQuery.isError ? (
              <div className={styles.paneState}>
                <div className={styles.error} role="alert">
                  {commitFilesQuery.error instanceof Error ? commitFilesQuery.error.message : chatText.requestError}
                </div>
              </div>
            ) : commitFiles.length === 0 ? (
              <div className={styles.diffEmpty}>{chatText.gitBranch.commitDialog.historyFilesEmpty}</div>
            ) : <>
              {commitFilesQuery.data?.truncated && <div className={styles.notice}>{chatText.gitBranch.commitDialog.truncatedFiles}</div>}
              <ul className={styles.historyFileList}>
                {commitFiles.map(file => {
                  const { name, dir } = splitFilePath(file.path);
                  const active = file.path === activeHistoryFile;
                  const statusTitle = chatText.gitBranch.commitDialog.statusLabels[file.status];
                  return <li key={file.path} className={styles.fileRow} data-active={active ? "true" : undefined}>
                    <Button variant="plain"
                      type="button"
                      className={styles.fileBtn}
                      title={file.oldPath ? `${file.oldPath} → ${file.path}` : file.path}
                      onClick={() => setInspectedHistoryFile(file.path)}
                    >
                      <span className={styles.filePath}>
                        {dir && <>
                          <span className={styles.fileDir}>{dir}</span>
                          <span className={styles.fileSep}>/</span>
                        </>}
                        <span className={styles.fileName}>{name}</span>
                      </span>
                      <StatusSquare status={file.status} title={statusTitle} />
                    </Button>
                  </li>;
                })}
              </ul>
              {activeHistoryFile && <>
                <div className={styles.paneHeader}>
                  <span className={styles.diffPath} title={activeHistoryFile}>
                    {activeHistoryFileEntry?.oldPath
                      ? `${activeHistoryFileEntry.oldPath} → ${activeHistoryFile}`
                      : activeHistoryFile}
                  </span>
                  {activeHistoryFileEntry && <span className={styles.statusPill} data-status={activeHistoryFileEntry.status}>
                    {chatText.gitBranch.commitDialog.statusLabels[activeHistoryFileEntry.status]}
                  </span>}
                </div>
                {historyDiffQuery.data?.truncated && <div className={styles.notice}>{chatText.gitBranch.commitDialog.diffTruncated}</div>}
                <div className={styles.diffBody}>{renderDiffBody()}</div>
              </>}
            </>}
          </>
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

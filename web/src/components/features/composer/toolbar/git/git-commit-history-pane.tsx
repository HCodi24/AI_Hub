import type { ReactNode } from "react";
import { Copy } from "lucide-react";
import type { GitCommitFileEntry, GitCommitHistoryEntry } from "@/apis/git-branch.api";
import { Button } from "@/components/button/button";
import { parseDiff } from "@/components/features/chat/file_changes/diff-panel";
import { chatText } from "@/text/chat";
import { GitCommitFileRow } from "./git-commit-file-row";
import { formatCommitDateTime, formatCommitRelative } from "./git-commit-utils";
import { GitDiffView } from "./git-diff-view";
import styles from "./git-commit-dialog.module.css";
import diffStyles from "./git-diff-view.module.css";

export function GitCommitHistoryListPane({
  commits,
  activeCommitHash,
  dataUpdatedAt,
  isPending,
  isError,
  error,
  refreshButton,
  onSelectCommit,
}: {
  commits: GitCommitHistoryEntry[];
  activeCommitHash: string | null;
  dataUpdatedAt: number;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refreshButton: ReactNode;
  onSelectCommit: (hash: string) => void;
}) {
  return <>
    <div className={styles.paneHeader}>
      <span className={styles.paneTitle}>
        {chatText.gitBranch.commitDialog.historyHeading(commits.length)}
      </span>
      <div className={styles.paneHeaderActions}>
        {refreshButton}
      </div>
    </div>
    {isPending ? (
      <div className={styles.paneState}>{chatText.gitBranch.commitDialog.historyLoading}</div>
    ) : isError ? (
      <div className={styles.paneState}>
        <div className={styles.error} role="alert">
          {error instanceof Error ? error.message : chatText.requestError}
        </div>
      </div>
    ) : commits.length === 0 ? (
      <div className={styles.paneState}>{chatText.gitBranch.commitDialog.historyEmpty}</div>
    ) : (
      <ul className={styles.historyList}>
        {commits.map(commit => {
          const active = commit.hash === activeCommitHash;
          const relTime = formatCommitRelative(commit.timestamp, dataUpdatedAt);
          return <li key={commit.hash} className={styles.historyItem}>
            <Button variant="plain"
              type="button"
              className={styles.historyBtn}
              data-active={active ? "true" : undefined}
              title={`${commit.subject}\n${commit.shortHash} · ${commit.author}`}
              onClick={() => onSelectCommit(commit.hash)}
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
  </>;
}

export function GitCommitHistoryDetailPane({
  commitsCount,
  activeCommit,
  commitFiles,
  commitFilesPending,
  commitFilesError,
  commitFilesErrorObj,
  commitFilesTruncated,
  activeHistoryFile,
  activeHistoryFileEntry,
  diffPending,
  diffError,
  diffErrorObj,
  diffBinary,
  diffTruncated,
  diffSections,
  onCopyHash,
  onSelectFile,
}: {
  commitsCount: number;
  activeCommit: GitCommitHistoryEntry | null;
  commitFiles: GitCommitFileEntry[];
  commitFilesPending: boolean;
  commitFilesError: boolean;
  commitFilesErrorObj: unknown;
  commitFilesTruncated?: boolean;
  activeHistoryFile: string | null;
  activeHistoryFileEntry: GitCommitFileEntry | null;
  diffPending: boolean;
  diffError: boolean;
  diffErrorObj: unknown;
  diffBinary?: boolean;
  diffTruncated?: boolean;
  diffSections: ReturnType<typeof parseDiff>;
  onCopyHash: (hash: string, shortHash: string) => void;
  onSelectFile: (path: string) => void;
}) {
  if (!activeCommit) {
    return <div className={diffStyles.diffEmpty}>
      {commitsCount === 0
        ? chatText.gitBranch.commitDialog.historyEmpty
        : chatText.gitBranch.commitDialog.historySelectCommit}
    </div>;
  }

  return <>
    <div className={styles.commitMeta}>
      <div className={styles.commitMetaTop}>
        <strong className={styles.commitSubject}>{activeCommit.subject || activeCommit.shortHash}</strong>
        <Button variant="plain"
          type="button"
          className={styles.hashCopyBtn}
          title={chatText.gitBranch.commitDialog.copyHash}
          onClick={() => onCopyHash(activeCommit.hash, activeCommit.shortHash)}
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
        {!commitFilesPending && <>
          <span aria-hidden="true">·</span>
          <span>{chatText.gitBranch.commitDialog.historyFilesHeading(commitFiles.length)}</span>
        </>}
      </div>
      {activeCommit.body && <pre className={styles.commitBody}>{activeCommit.body}</pre>}
    </div>

    {commitFilesPending ? (
      <div className={diffStyles.diffEmpty}>{chatText.gitBranch.commitDialog.historyFilesLoading}</div>
    ) : commitFilesError ? (
      <div className={styles.paneState}>
        <div className={styles.error} role="alert">
          {commitFilesErrorObj instanceof Error ? commitFilesErrorObj.message : chatText.requestError}
        </div>
      </div>
    ) : commitFiles.length === 0 ? (
      <div className={diffStyles.diffEmpty}>{chatText.gitBranch.commitDialog.historyFilesEmpty}</div>
    ) : <>
      {commitFilesTruncated && <div className={styles.notice}>{chatText.gitBranch.commitDialog.truncatedFiles}</div>}
      <ul className={styles.historyFileList}>
        {commitFiles.map(file => (
          <GitCommitFileRow
            key={file.path}
            path={file.path}
            oldPath={file.oldPath}
            status={file.status}
            active={file.path === activeHistoryFile}
            onSelect={() => onSelectFile(file.path)}
          />
        ))}
      </ul>
      {activeHistoryFile && <GitDiffView
        filePath={activeHistoryFile}
        oldPath={activeHistoryFileEntry?.oldPath}
        status={activeHistoryFileEntry?.status}
        isPending={diffPending}
        isError={diffError}
        error={diffErrorObj}
        binary={diffBinary}
        truncated={diffTruncated}
        sections={diffSections}
      />}
    </>}
  </>;
}

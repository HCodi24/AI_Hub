import type { ReactNode } from "react";
import type { GitStatusFile } from "@/apis/git-branch.api";
import { Input } from "@/components/input/input";
import { chatText } from "@/text/chat";
import { GitCommitFileRow } from "./git-commit-file-row";
import styles from "./git-commit-dialog.module.css";

type Props = {
  files: GitStatusFile[];
  selectedCount: number;
  selectableCount: number;
  allSelected: boolean;
  someSelected: boolean;
  deselected: Set<string>;
  activeFile: string | null;
  submitting: boolean;
  truncated?: boolean;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  refreshButton: ReactNode;
  onToggleAll: () => void;
  onToggleFile: (path: string) => void;
  onInspectFile: (path: string) => void;
};

export function GitCommitChangesPane({
  files,
  selectedCount,
  selectableCount,
  allSelected,
  someSelected,
  deselected,
  activeFile,
  submitting,
  truncated,
  isPending,
  isError,
  error,
  refreshButton,
  onToggleAll,
  onToggleFile,
  onInspectFile,
}: Props) {
  return <>
    <div className={styles.paneHeader}>
      <label
        className={styles.selectAllLabel}
        title={allSelected ? chatText.gitBranch.commitDialog.clearAll : chatText.gitBranch.commitDialog.selectAll}
      >
        <Input
          type="checkbox"
          className={styles.checkbox}
          checked={allSelected}
          disabled={submitting || selectableCount === 0}
          aria-label={allSelected ? chatText.gitBranch.commitDialog.clearAll : chatText.gitBranch.commitDialog.selectAll}
          ref={input => {
            if (input) input.indeterminate = someSelected;
          }}
          onChange={onToggleAll}
        />
        <span className={styles.paneTitle}>
          {chatText.gitBranch.commitDialog.filesHeading(selectedCount, files.length)}
        </span>
      </label>
      <div className={styles.paneHeaderActions}>
        {refreshButton}
      </div>
    </div>
    {truncated && <div className={styles.notice}>{chatText.gitBranch.commitDialog.truncatedFiles}</div>}
    {isPending ? (
      <div className={styles.paneState}>{chatText.gitBranch.commitDialog.loading}</div>
    ) : isError ? (
      <div className={styles.paneState}>
        <div className={styles.error} role="alert">
          {error instanceof Error ? error.message : chatText.requestError}
        </div>
      </div>
    ) : files.length === 0 ? (
      <div className={styles.paneState}>{chatText.gitBranch.commitDialog.empty}</div>
    ) : (
      <ul className={styles.fileList}>
        {files.map(file => (
          <GitCommitFileRow
            key={file.path}
            path={file.path}
            oldPath={file.oldPath}
            status={file.status}
            active={file.path === activeFile}
            selectable
            checked={file.status !== "conflict" && !deselected.has(file.path)}
            disabled={submitting}
            onToggle={() => onToggleFile(file.path)}
            onSelect={() => onInspectFile(file.path)}
          />
        ))}
      </ul>
    )}
  </>;
}

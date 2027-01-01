import type { GitStatusFile } from "@/apis/git-branch.api";
import { parseDiff } from "@/components/features/chat/file_changes/diff-panel";
import { chatText } from "@/text/chat";
import dialogStyles from "./git-commit-dialog.module.css";
import styles from "./git-diff-view.module.css";

type DiffSections = ReturnType<typeof parseDiff>;

export function GitDiffView({
  filePath,
  oldPath,
  status,
  isPending,
  isError,
  error,
  binary,
  truncated,
  sections,
}: {
  filePath: string;
  oldPath?: string | null;
  status?: GitStatusFile["status"] | null;
  isPending: boolean;
  isError: boolean;
  error: unknown;
  binary?: boolean;
  truncated?: boolean;
  sections: DiffSections;
}) {
  function renderBody() {
    if (isPending) {
      return <div className={styles.diffEmpty}>{chatText.gitBranch.commitDialog.diffLoading}</div>;
    }
    if (isError) {
      return <div className={dialogStyles.error} role="alert">
        {error instanceof Error ? error.message : chatText.requestError}
      </div>;
    }
    if (binary) {
      return <div className={styles.diffEmpty}>{chatText.gitBranch.commitDialog.diffBinary}</div>;
    }
    if (sections.length === 0) {
      return <div className={styles.diffEmpty}>{chatText.gitBranch.commitDialog.diffEmpty}</div>;
    }
    return sections.map((section, sectionIndex) => (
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

  return <>
    <div className={dialogStyles.paneHeader}>
      <span className={styles.diffPath} title={filePath}>
        {oldPath ? `${oldPath} → ${filePath}` : filePath}
      </span>
      {status && <span className={styles.statusPill} data-status={status}>
        {chatText.gitBranch.commitDialog.statusLabels[status]}
      </span>}
    </div>
    {truncated && <div className={dialogStyles.notice}>{chatText.gitBranch.commitDialog.diffTruncated}</div>}
    <div className={styles.diffBody}>{renderBody()}</div>
  </>;
}

import type { GitStatusFile } from "@/apis/git-branch.api";
import { Button } from "@/components/button/button";
import { Input } from "@/components/input/input";
import { chatText } from "@/text/chat";
import { splitFilePath } from "./git-commit-utils";
import { GitFileStatusSquare } from "./git-icons";
import styles from "./git-commit-dialog.module.css";

export function GitCommitFileRow({
  path,
  oldPath,
  status,
  active,
  selectable,
  checked,
  disabled,
  onToggle,
  onSelect,
}: {
  path: string;
  oldPath?: string | null;
  status: GitStatusFile["status"];
  active: boolean;
  selectable?: boolean;
  checked?: boolean;
  disabled?: boolean;
  onToggle?: () => void;
  onSelect: () => void;
}) {
  const { name, dir } = splitFilePath(path);
  const statusTitle = chatText.gitBranch.commitDialog.statusLabels[status];
  return <li className={styles.fileRow} data-active={active ? "true" : undefined}>
    {selectable && <Input
      type="checkbox"
      className={styles.checkbox}
      checked={Boolean(checked)}
      disabled={disabled || status === "conflict"}
      aria-label={path}
      onChange={onToggle}
    />}
    <Button variant="plain"
      type="button"
      className={styles.fileBtn}
      title={oldPath ? `${oldPath} → ${path}` : path}
      onClick={onSelect}
    >
      <span className={styles.filePath}>
        {dir && <>
          <span className={styles.fileDir}>{dir}</span>
          <span className={styles.fileSep}>/</span>
        </>}
        <span className={styles.fileName}>{name}</span>
      </span>
      <GitFileStatusSquare status={status} title={statusTitle} className={styles.statusIcon} />
    </Button>
  </li>;
}

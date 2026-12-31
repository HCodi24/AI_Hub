import { Card } from "@/components/surface/surface";
import { useCallback, useEffect, useMemo, useState, type MouseEvent as ReactMouseEvent } from "react";
import { ChevronRight, Undo2 } from "lucide-react";
import { Button } from "@/components/button/button";
import { Dialog } from "@/components/dialog/dialog";
import type { ChatMessage } from "@/schema/chat.schema";
import { chatText } from "@/text/chat";
import { DiffPanel, parseDiff, registerDiffPanel, type DiffSection } from "./diff-panel";
import styles from "./file-changes.module.css";

type FileEntry = ChatMessage["files"][number];

const STATUS_GLYPH: Record<NonNullable<FileEntry["status"]>, string> = { added: "+", modified: "•", deleted: "−" };

/** Small outlined marker; the glyph is decorative, the label carries the meaning. */
function StatusMarker({ status }: { status: FileEntry["status"] }) {
  const value = status || "modified";
  return <span className={styles.marker} data-status={value} role="img" aria-label={chatText.fileStatus[value]} title={chatText.fileStatus[value]}>{STATUS_GLYPH[value]}</span>;
}

function SummaryCounts({ added, removed, className }: Pick<FileEntry, "added" | "removed"> & { className: string }) {
  if (added === 0 && removed === 0) return null;
  return <span className={className}>
    {added !== 0 && <span className={styles.added}>+{added}</span>}
    {removed !== 0 && <span className={styles.removed}>−{removed}</span>}
  </span>;
}

/** Files listed from the diff itself, for runs with no recorded file list (the folder is not a git repo, so only the source's own diff exists). */
function filesFromDiff(sections: DiffSection[]): FileEntry[] {
  const seen = new Set<string>();
  const list: FileEntry[] = [];
  for (const section of sections) {
    if (!section.path || seen.has(section.path)) continue;
    seen.add(section.path);
    const status = section.header.some(line => /^new file mode/.test(line) || line === "--- /dev/null") ? "added"
      : section.header.some(line => /^deleted file mode/.test(line) || line === "+++ /dev/null") ? "deleted" : "modified";
    list.push({
      path: section.path, status,
      added: section.lines.filter(line => line.kind === "add").length,
      removed: section.lines.filter(line => line.kind === "del").length,
    });
  }
  return list;
}

export function FileChanges({ files: recorded, diff, onUndo }: { files: FileEntry[]; diff: string; onUndo?: () => Promise<void> }) {
  const [confirming, setConfirming] = useState(false);
  const [undoing, setUndoing] = useState(false);
  async function undo() {
    if (!onUndo) return;
    setUndoing(true);
    try { await onUndo(); setConfirming(false); }
    finally { setUndoing(false); }
  }
  const [panel, setPanel] = useState<{ origin: HTMLButtonElement; path?: string } | null>(null);
  const open = panel !== null;
  const close = useCallback(() => setPanel(null), []);
  const sections = useMemo(() => parseDiff(diff), [diff]);
  const files = useMemo(() => recorded.length ? recorded : filesFromDiff(sections), [recorded, sections]);
  const fileGroups = useMemo(() => {
    const groups = new Map<string, { file: FileEntry; name: string }[]>();
    for (const file of files) {
      const segments = file.path.split(/[\\/]/);
      const name = segments.pop() || file.path;
      const folder = segments.join("/");
      const group = groups.get(folder);
      if (group) group.push({ file, name });
      else groups.set(folder, [{ file, name }]);
    }
    return Array.from(groups);
  }, [files]);
  const totals = useMemo(() => {
    if (files.length) return files.reduce((sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }), { added: 0, removed: 0 });
    return sections.reduce((sum, section) => section.lines.reduce((inner, line) => ({
      added: inner.added + (line.kind === "add" ? 1 : 0),
      removed: inner.removed + (line.kind === "del" ? 1 : 0),
    }), sum), { added: 0, removed: 0 });
  }, [files, sections]);

  useEffect(() => {
    if (open) return registerDiffPanel(close);
  }, [open, close]);

  if (!files.length && !diff.trim() && !onUndo) return null;
  /** Remembers which button opened the panel so focus can return to it. */
  const openFrom = (event: ReactMouseEvent<HTMLButtonElement>, path?: string) => {
    setPanel({ origin: event.currentTarget, path });
  };
  return <>
    {onUndo && <Button size="sm" className={styles.undo} onClick={() => setConfirming(true)}><Undo2 size={14} aria-hidden="true" />{chatText.undoChanges}</Button>}
    {confirming && <Dialog title={chatText.undoChanges} iconClose close={() => { if (!undoing) setConfirming(false); }}>
      <p>{chatText.undoConfirm}</p>
      <div className={styles.undoActions}>
        <Button size="sm" disabled={undoing} onClick={() => setConfirming(false)}>{chatText.cancelDelete}</Button>
        <Button size="sm" variant="danger" disabled={undoing} onClick={() => void undo()}>{chatText.undoChanges}</Button>
      </div>
    </Dialog>}
    {files.length > 0
      ? <Card className={styles.card}>
        <Button variant="plain" type="button" className={styles.cardHeader} aria-haspopup="dialog" aria-expanded={open} title={chatText.openChanges} onClick={openFrom}>
          <span className={styles.cardTitle}>{chatText.edited(files.length)}</span>
          <SummaryCounts {...totals} className={styles.cardTotals} />
          <ChevronRight size={16} aria-hidden="true" className={styles.chevron} />
        </Button>
        <ul className={styles.fileList}>
          {fileGroups.map(([folder, group]) => <li key={folder} className={styles.group}>
            <div className={styles.groupFolder} title={folder}>
              <bdi dir="ltr">{folder || chatText.rootFolder}</bdi>
            </div>
            <ul className={styles.fileList}>
              {group.map(({ file, name }, index) => <li key={`${index}:${file.path}`} className={styles.fileItem}>
                <Button variant="plain" type="button" className={styles.fileRow} aria-haspopup="dialog" aria-expanded={open} title={file.path} onClick={event => openFrom(event, file.path)}>
                  <StatusMarker status={file.status} />
                  <span className={styles.fileRowPath}>
                    <span className={styles.fileRowName}>{name}</span>
                  </span>
                  <SummaryCounts added={file.added} removed={file.removed} className={styles.fileRowCounts} />
                </Button>
              </li>)}
            </ul>
          </li>)}
        </ul>
      </Card>
      : diff.trim() !== "" && <Button variant="plain" type="button" className={styles.summary} aria-haspopup="dialog" aria-expanded={open} title={chatText.openChanges} onClick={openFrom}>
        <span className={styles.summaryLabel}>{chatText.diff}</span>
        <SummaryCounts {...totals} className={styles.cardTotals} />
        <ChevronRight size={16} aria-hidden="true" className={styles.chevron} />
      </Button>}
    {panel && <DiffPanel files={files} diff={diff} sections={sections} onClose={close} returnFocus={panel.origin} targetPath={panel.path} />}
  </>;
}

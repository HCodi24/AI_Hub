import { useMemo } from "react";
import { FileEdit, MousePointerClick, X } from "lucide-react";
import { Button } from "@/components/button/button";
import { AttachmentCard } from "@/components/features/chat/attachment-card";
import { previewStoreFor } from "@/components/features/preview/preview-file-store";
import { CAD_FILE_META, parseCadSelectionLabel } from "@/components/icons/cad-file-icon";
import { markdownHtml } from "@/lib/markdown";
import { cardText as t } from "@/text/cards";
import { chatText } from "@/text/chat";
import { previewText } from "@/text/preview";
import styles from "./composer.module.css";
import {
  extractModelPath,
  type Attachment,
  type PreviewSelectionItem,
  type RecalledMemoryItem,
} from "./composer-utils";

type Props = {
  chatId: string | null;
  queue: { text: string }[];
  recalled: RecalledMemoryItem[];
  previewSelections: PreviewSelectionItem[];
  cadSelection: { label: string; text: string } | null;
  attachments: Attachment[];
  uploading: boolean;
  onUnqueue: (index: number) => void;
  onRemoveRecalled: (index: number) => void;
  onRemovePreviewSelection: (id: string) => void;
  onDismissCadSelection: (text: string) => void;
  onPreviewAttachment: (id: string) => void;
  onRemoveAttachment: (id: string) => void;
};

export function ComposerAttachments({
  chatId,
  queue,
  recalled,
  previewSelections,
  cadSelection,
  attachments,
  uploading,
  onUnqueue,
  onRemoveRecalled,
  onRemovePreviewSelection,
  onDismissCadSelection,
  onPreviewAttachment,
  onRemoveAttachment,
}: Props) {
  const cadPreviewSelections = useMemo(() => previewSelections.flatMap(item => {
    const parsed = parseCadSelectionLabel(item.label);
    return parsed ? [{ item, parsed }] : [];
  }), [previewSelections]);
  const webPreviewSelections = useMemo(
    () => previewSelections.filter(item => !parseCadSelectionLabel(item.label)),
    [previewSelections],
  );

  return <>
    {queue.length > 0 && <div className={styles.queue} aria-label={t.queued}>{queue.map((item, index) => <span key={`${index}-${item.text}`}>
      <span title={item.text}>{item.text}</span>
      <Button variant="plain" type="button" aria-label={`${t.removeQueued}: ${item.text}`} onClick={() => onUnqueue(index)}><X size={12} aria-hidden="true" /></Button></span>)}</div>}
    {recalled.length > 0 && <div className={styles.recalled} aria-label={t.recalled}>{recalled.map((item, index) => <span key={item.label}>
      <FileEdit size={14} aria-hidden="true" /><span title={item.label}>{item.label}</span>
      <Button variant="plain" type="button" aria-label={`${t.removeMemory}: ${item.label}`} onClick={() => onRemoveRecalled(index)}><X size={12} aria-hidden="true" /></Button></span>)}</div>}
    {webPreviewSelections.length > 0 && <div className={styles.recalled} aria-label={previewText.selectedElements}>{webPreviewSelections.map(item => <span key={item.id}>
      <MousePointerClick size={14} aria-hidden="true" /><span className={styles.previewSelector} title={item.label}>{item.label.split(" > ").pop()}</span>
      <Button variant="plain" type="button" aria-label={`${previewText.removeElement}: ${item.label}`} onClick={() => onRemovePreviewSelection(item.id)}><X size={12} aria-hidden="true" /></Button></span>)}</div>}
    {(attachments.length > 0 || cadSelection || cadPreviewSelections.length > 0) && <div className={styles.tray} aria-label={chatText.attachedFiles}>
      {cadSelection && <AttachmentCard
        name={cadSelection.label}
        kind="solidcraft"
        dodgeOnly
        removeLabel={`${previewText.removeElement}: ${cadSelection.label}`}
        remove={() => onDismissCadSelection(cadSelection.text)}
      />}
      {cadPreviewSelections.map(({ item, parsed }) => {
        const modelPath = extractModelPath(item.text);
        const cardKind = parsed.selectionKind === "measure"
          ? "cad-measure"
          : parsed.selectionKind === "face"
            ? "cad-face"
            : parsed.kind;
        const subtitle = parsed.detail || CAD_FILE_META[parsed.kind].label;
        return <AttachmentCard
          key={item.id}
          name={parsed.fileName}
          kind={cardKind}
          subtitle={subtitle}
          onOpen={modelPath ? () => previewStoreFor(chatId).getState().openFile({ path: modelPath, name: parsed.fileName }) : undefined}
          dodgeOnly
          removeLabel={`${previewText.removeElement}: ${item.label}`}
          remove={() => onRemovePreviewSelection(item.id)}
        />;
      })}
      {attachments.map(file => file.kind === "model"
        ? <AttachmentCard
            key={file.id}
            name={file.name}
            kind={file.cadKind}
            subtitle={`${CAD_FILE_META[file.cadKind].label} · ${previewText.model.clickToView}`}
            onOpen={() => previewStoreFor(chatId).getState().openFile({ path: file.path, name: file.name })}
            disabled={uploading}
            remove={() => onRemoveAttachment(file.id)}
          />
        : file.kind === "text" || file.kind === "pdf" || file.kind === "docx"
        ? <AttachmentCard key={file.id} name={file.name} kind={file.kind === "text" ? undefined : file.kind} disabled={uploading} remove={() => onRemoveAttachment(file.id)} />
        : file.kind === "svg"
        ? <span key={file.id} className={styles.svgPreview} title="SVG" data-companion-dodge-only="true">
          <Button variant="plain" type="button" className={styles.thumbButton} aria-label={chatText.imagePreview.open("SVG")} onClick={() => onPreviewAttachment(file.id)}>
            <span className={styles.svgArt} dangerouslySetInnerHTML={{ __html: markdownHtml(file.content) }} />
          </Button>
          <Button variant="plain" type="button" className={styles.removeAttachment} disabled={uploading} aria-label={chatText.removeFile + ": SVG"} onClick={() => onRemoveAttachment(file.id)}><X size={12} aria-hidden="true" /></Button>
        </span>
        : <span key={file.id} className={styles.imagePreview} title={file.name} data-companion-dodge-only="true">
          <Button variant="plain" type="button" className={styles.thumbButton} aria-label={chatText.imagePreview.open(file.name || chatText.attachments)} onClick={() => onPreviewAttachment(file.id)}>
            {/* eslint-disable-next-line @next/next/no-img-element -- local data URL thumbnail preview */}
            <img src={file.url} alt={file.name || chatText.attachments} />
          </Button>
          <Button variant="plain" type="button" className={styles.removeAttachment} disabled={uploading} aria-label={`${chatText.removeFile}: ${file.name}`} onClick={() => onRemoveAttachment(file.id)}><X size={12} aria-hidden="true" /></Button>
        </span>)}
    </div>}
  </>;
}

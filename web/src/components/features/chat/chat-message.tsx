import { Button } from "@/components/button/button";
import { Fragment, memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { Check, ChevronRight, Copy, MousePointerClick, RotateCcw, X } from "lucide-react";
import type { ChatMessage as Message, StreamData } from "@/schema/chat.schema";
import { MarkdownView } from "@/components/markdown-view/markdown-view";
import { IconButton } from "@/components/icon-button/icon-button";
import { copyWithImages } from "@/lib/message-clipboard";
import { chatText } from "@/text/chat";
import { previewText } from "@/text/preview";
import { DebateCard } from "@/components/features/debate/debate-card";
import { DOCX_MIME, PDF_MIME, splitImportedFileText } from "@/lib/import-file";
import { MODEL_FILE } from "@/lib/cad/load-model";
import { previewStoreFor } from "@/components/features/preview/preview-file-store";
import { useChatStore } from "./chat-store";
import { splitPreviewSelectionText } from "@/lib/preview-selection";
import { stripDevChatPreamble } from "@/lib/dev-chat-preamble";
import { useKnownSkills } from "@/lib/skill-tokens";
import { AttachmentCard } from "./attachment-card";
import { CadFaceIcon, CadFileIcon, CadMeasureIcon, parseCadSelectionLabel } from "@/components/icons/cad-file-icon";
import { SolidcraftIcon } from "@/components/icons/solidcraft-icon";
import { ImageLightbox, type LightboxItem } from "@/components/image-lightbox/image-lightbox";
import { activityTimeline, ChatActivity, type CadActivity } from "./activity/chat-activity";
import { FileChanges } from "./file_changes/file-changes";
import { TaskBoardView } from "./task_board/task-board";
import { splitTaskBlock } from "@/lib/task-block";
import { CheckBoard } from "./check_board/check-board";
import { chatPetState } from "@/lib/chat-pet-state";
import { modelDisplayLabel, providerDisplayLabel } from "@/lib/model-display-label";
import { MessageIdentity } from "./message_ai/message-identity";
import { AiMessageText } from "./message_ai/message-text";
import { formatElapsed, StreamStatus } from "./stream_status/stream-status";
import styles from "./chat-message.module.css";
const mutisRoleLabels = new Map([
  ["lead", "Lead"],
  ["worker", "Worker"],
  ["checker", "Checker"],
]);

async function copyMessageText(text: string) {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fall back when the browser denies clipboard access.
  }

  const focused = document.activeElement;
  const textarea = document.createElement("textarea");
  textarea.value = text;
  textarea.readOnly = true;
  textarea.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  try {
    document.body.append(textarea);
    textarea.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    textarea.remove();
    if (focused instanceof HTMLElement) focused.focus({ preventScroll: true });
  }
}

async function imagePng(url: string): Promise<Blob> {
  const image = new Image();
  image.src = url;
  await image.decode();
  const canvas = document.createElement("canvas");
  canvas.width = image.naturalWidth;
  canvas.height = image.naturalHeight;
  const context = canvas.getContext("2d");
  if (!context) throw new Error("Canvas unavailable");
  context.drawImage(image, 0, 0);
  return new Promise((resolve, reject) =>
    canvas.toBlob(blob => blob ? resolve(blob) : reject(), "image/png"));
}

function CopyMessageButton(props: { text: string; images: { src: string; name: string }[] } | { image: string; name: string }) {
  const [open, setOpen] = useState(false);
  const mixed = "images" in props && props.images.length > 0 && !!props.text.trim();
  const [failed, setFailed] = useState(false);
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  useEffect(() => {
    if (copiedAt === null) return;
    const timeout = window.setTimeout(() => setCopiedAt(null), 1800);
    return () => window.clearTimeout(timeout);
  }, [copiedAt]);

  const copied = copiedAt !== null;
  const label = copied ? (failed ? chatText.copyError : chatText.copiedMessage) : "image" in props
    ? `${chatText.copyImage} · ${props.name}` : mixed ? chatText.copyMessage : props.images.length ? chatText.copyImages : chatText.copyText;
  const Icon = copied ? (failed ? X : Check) : Copy;
  async function copy(all: boolean) {
    setOpen(false);
    try {
      if ("image" in props) {
        await navigator.clipboard.write([new ClipboardItem({ "image/png": imagePng(props.image) })]);
      } else if (all) {
        await copyWithImages(props.text, props.images);
      } else if (!await copyMessageText(props.text)) {
        throw new Error("Copy failed");
      }
      setFailed(false);
    } catch {
      setFailed(true);
    }
    setCopiedAt(performance.now());
  }
  const button = <IconButton variant="ghost" size="sm" aria-label={label} title={label}
    aria-expanded={mixed ? open : undefined}
    onClick={() => mixed ? setOpen(!open) : void copy("images" in props && !!props.images.length)}>
    <Icon size={16} aria-hidden="true" />
  </IconButton>;
  if (!mixed) return button;
  return <div className={styles.copyGroup}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false); }}
    onKeyDown={event => {
      if (event.key === "Escape" && open) {
        event.stopPropagation();
        event.currentTarget.querySelector("button")?.focus();
        setOpen(false);
      }
    }}>
    {button}
    {open && <div className={styles.copyOptions}>
      <Button variant="plain" type="button" onClick={() => void copy(true)}>{chatText.copyAll(props.images.length)}</Button>
      <Button variant="plain" type="button" onClick={() => void copy(false)}>{chatText.copyText}</Button>
    </div>}
  </div>;
}

export const ChatMessage = memo(function ChatMessage({ message, chatId, streaming = false, latest = false, status, cadAction, cadActivity, replies, taskBoardEnabled = true, hideQuestion, onUndo, onFix, onRetry, retryDisabled }: { message: Message; chatId: string; streaming?: boolean; latest?: boolean; status?: StreamData; cadAction?: ReactNode; cadActivity?: CadActivity; replies?: ReactNode; taskBoardEnabled?: boolean; hideQuestion?: boolean; onUndo?: () => Promise<void>; onFix?: (text: string) => void; onRetry?: () => void; retryDisabled?: boolean }) {
  const user = message.role === "user";
  const folder = useChatStore((state) => state.settings.folder);
  const [previewImageId, setPreviewImageId] = useState<string | null>(null);
  const openLocalFile = (path: string) => {
    const full = /^([a-z]:|[\\/])/i.test(path) || !folder ? path : `${folder.replace(/[\\/]+$/, "")}/${path.replace(/^\.[\\/]/, "")}`;
    previewStoreFor(chatId).getState().openFile({ path: full, name: full.split(/[\\/]/).pop() || full });
  };
  const extractModelPath = (text: string): string | null => {
    const match = /^Mô hình 3D:\s*(.+)$/m.exec(text);
    const candidate = match?.[1]?.trim();
    return candidate && /^([a-z]:[\\/]|[\\/])/i.test(candidate) && MODEL_FILE.test(candidate) ? candidate : null;
  };
  const knownSkills = useKnownSkills();
  /** Model identity comes only from this message: one chat can mix worker turns with different models. */
  const model = message.model.trim();
  const petState = useMemo(() => chatPetState(message, streaming, latest), [message, streaming, latest]);
  const imported = useMemo(() => {
    if (!user) return null;
    const split = splitImportedFileText(message.content);
    return { ...split, ...splitPreviewSelectionText(stripDevChatPreamble(split.text)) };
  }, [user, message.content]);
  const imageItems = useMemo<Extract<LightboxItem, { kind: "image" }>[]>(() => message.attachments.flatMap(attachment => {
    if (attachment.mime === PDF_MIME || attachment.mime === DOCX_MIME) return [];
    const ext = attachment.mime === "image/jpeg" ? "jpg" : attachment.mime.split("/")[1];
    const url = `/api/attachments/${encodeURIComponent(chatId)}/${encodeURIComponent(`${attachment.id}.${ext}`)}`;
    return [{ id: attachment.id, kind: "image", src: url, name: attachment.name || chatText.attachments, externalUrl: url }];
  }), [chatId, message.attachments]);
  const timeline = useMemo(() => user ? [] : activityTimeline(message, folder), [user, message, folder]);
  const previews = useMemo(() => new Map(timeline.flatMap(group => group.paths).map(path => {
    const src = "/api/folder-image?" + new URLSearchParams({ folder, chat: chatId, path });
    return [path, { id: src, kind: "image" as const, name: path.split("/").pop() || path, src, externalUrl: src }] as const;
  })), [timeline, folder, chatId]);
  const gallery = previews.size ? [...imageItems, ...previews.values()] : imageItems;
  const previewImageIndex = previewImageId ? gallery.findIndex(item => item.id === previewImageId) : -1;
  /** Single-model chats: the board comes from the task list the model wrote itself (MutiS replies carry their own). */
  const own = useMemo(() => user ? null : splitTaskBlock(message.content, !streaming), [user, message.content, streaming]);
  /** DeepSeek token logs already live inside the collapsed activity disclosure, so they are not repeated here. */
  const tokenLine = message.provider === "deepseek" ? undefined : message.logs.filter((line) => /token|usage|chi phí/i.test(line)).at(-1);
  return <article className={styles.message} data-user={user} data-streaming={streaming}>
    <MessageIdentity
      user={user}
      provider={message.provider}
      model={model}
      petState={petState}
    />
    {message.debate_id ? <DebateCard id={message.debate_id} /> : imported ? <>
      {imported.text && <MarkdownView source={imported.text} skills={knownSkills} onOpenFile={openLocalFile} imageBase={`folder=${encodeURIComponent(folder)}&chat=${encodeURIComponent(chatId)}`} />}
      {imported.selections.length > 0 && <section className={styles.selections} aria-label="Phần tử đã chọn">
        {imported.selections.map((item, index) => {
          const cadItem = !/^SolidCraft:/i.test(item.label) ? parseCadSelectionLabel(item.label) : null;
          const modelPath = cadItem ? extractModelPath(item.text) : null;
          return <details key={index} className={styles.selection}>
            <summary title={item.label}>
              {/^SolidCraft:/i.test(item.label)
                ? <SolidcraftIcon size={16} style={{ color: "#0284c7" }} aria-hidden="true" />
                : cadItem
                  ? cadItem.selectionKind === "measure"
                    ? <CadMeasureIcon size={18} aria-hidden="true" />
                    : cadItem.selectionKind === "face"
                      ? <CadFaceIcon size={18} aria-hidden="true" />
                      : <CadFileIcon kind={cadItem.kind} size={18} aria-hidden="true" />
                  : <MousePointerClick size={16} aria-hidden="true" />}
              <span>{item.label.split(" > ").pop()}</span>
              {modelPath && <Button variant="plain"
                type="button"
                className={styles.selectionOpenBtn}
                onClick={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  openLocalFile(modelPath);
                }}
              >{previewText.model.openInPreview}</Button>}
              <ChevronRight className={styles.selectionArrow} size={16} aria-hidden="true" />
            </summary>
            <div className={styles.selectionContent}><p>{item.label}</p><MarkdownView source={item.text} onOpenFile={openLocalFile} imageBase={`folder=${encodeURIComponent(folder)}&chat=${encodeURIComponent(chatId)}`} /></div>
          </details>;
        })}
      </section>}
      {imported.files.length > 0 && <section className={styles.attachments} aria-label={chatText.attachedFiles}>
        {imported.files.map((file, index) => <AttachmentCard key={`${index}:${file.name}`} name={file.name} />)}
      </section>}
    </> : timeline.map(({text, logs, paths}, index) => {
      const active = streaming && index === timeline.length - 1;
      return <Fragment key={index}>
        {text && <AiMessageText chatId={chatId} content={splitTaskBlock(text, !active).text} streaming={active} hideQuestion={hideQuestion} />}
        {(logs.length > 0 || paths.length > 0) && <div className={styles.activityRow}>
          {logs.length > 0 && <ChatActivity logs={logs} running={active} inline={!!message.log_offsets?.length} groupCommands />}
          {paths.length > 0 && <div className={styles.activityImages}>
            {paths.slice(-3).map(path => {
              const image = previews.get(path)!;
              return <Button key={image.id} variant="plain" className={styles.thumbButton}
                title={image.name} aria-label={chatText.imagePreview.open(image.name)} onClick={() => setPreviewImageId(image.id)}>
                <img src={image.src} alt="" loading="lazy" onError={event => { event.currentTarget.parentElement!.hidden = true; }} />
              </Button>;
            })}
          </div>}
        </div>}
      </Fragment>;
    })}
    {cadAction}
    {message.attachments.length > 0 && <section className={styles.attachments} aria-label={chatText.attachedFiles}>
      {message.attachments.map((attachment, index) => {
        const docKind = attachment.mime === PDF_MIME ? "pdf" : attachment.mime === DOCX_MIME ? "docx" : null;
        const ext = docKind ?? (attachment.mime === "image/jpeg" ? "jpg" : attachment.mime.split("/")[1]);
        const url = `/api/attachments/${encodeURIComponent(chatId)}/${encodeURIComponent(`${attachment.id}.${ext}`)}`;
        const name = attachment.name || (docKind === "docx" ? chatText.docxAttachment : chatText.pdfAttachment);
        return docKind
          ? <a key={attachment.id} href={url} download={name}><AttachmentCard name={name} kind={docKind} /></a>
          : <div key={attachment.id} className={styles.imageCard}>
            <Button variant="plain" type="button" className={styles.thumbButton} aria-label={chatText.imagePreview.open(attachment.name || chatText.attachments)} onClick={() => setPreviewImageId(attachment.id)}><img className={styles.thumb} alt={attachment.name || chatText.attachments} src={url} /></Button>
            <div className={styles.imageCopy}><CopyMessageButton image={url} name={attachment.name || String(index + 1)} /></div>
          </div>;
      })}
    </section>}
    {imported && (imported.text.trim() || imageItems.length > 0 || onRetry) && <div className={styles.messageActions}>
      {(imported.text.trim() || imageItems.length > 0) && <CopyMessageButton text={imported.text} images={imageItems} />}
      {onRetry && <IconButton className={styles.retryButton} variant="ghost" size="sm" disabled={retryDisabled}
        aria-label={chatText.resendMessage} title={chatText.resendMessage} onClick={onRetry}>
        <RotateCcw size={16} aria-hidden="true" />
      </IconButton>}
    </div>}
    {message.reasoning && <details><summary>{chatText.reasoning}</summary><MarkdownView source={message.reasoning} /></details>}
    {!user && streaming && <StreamStatus>
      {chatText.streaming} {status?.model ? modelDisplayLabel(status.model, message.provider) : status?.provider_name && providerDisplayLabel(status.provider_name)}
      {status?.role && mutisRoleLabels.has(status.role) && ` · ${mutisRoleLabels.get(status.role)}`}
      {status?.elapsed_s !== undefined && ` · ${formatElapsed(status.elapsed_s)}`}
      {status?.idle_s !== undefined && ` · ${chatText.idle}: ${formatElapsed(status.idle_s)}`}
    </StreamStatus>}
    {!user && cadActivity && <ChatActivity logs={[]} cad={cadActivity} />}
    {tokenLine && <div className={styles.tokens}>{tokenLine}</div>}
    {!streaming && <div className={styles.fileResults}><FileChanges files={message.files} diff={message.diff} onUndo={message.undo ? onUndo : undefined} /></div>}
    {message.checks && <CheckBoard result={message.checks} onFix={onFix} />}
    {own && !message.tasks?.length && own.tasks.length > 0 && <div className={styles.archivedTaskBoard}><TaskBoardView tasks={own.tasks} /></div>}
    {taskBoardEnabled && !(streaming && latest) && message.tasks && <div className={styles.archivedTaskBoard}><TaskBoardView tasks={message.tasks} /></div>}
    {message.error && <div className={styles.error} role="alert">{message.error}</div>}
    {replies}
    {previewImageIndex >= 0 && <ImageLightbox items={gallery} initialIndex={previewImageIndex} onClose={() => setPreviewImageId(null)} />}
  </article>;
});

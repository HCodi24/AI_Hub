import { Button } from "@/components/button/button";
import { Textarea } from "@/components/input/input";
import { Toolbar } from "@/components/surface/surface";
import { useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { z } from "zod";
import { X, FileEdit, MousePointerClick, Folder, MessageSquare, Minus } from "lucide-react";
import { IconButton } from "@/components/icon-button/icon-button";
import { ModelWorkspace } from "@/components/features/preview/cad/model-workspace";
import { DOCX_MIME, droppedFiles, fileReadError, importDirectory, importTextFile, importedFileText, isDocxFile, isLongPaste, isPdfFile, isSvgMarkup, PDF_MIME, MAX_IMPORT_BYTES, type DroppedFile, type ImportedFile } from "@/lib/import-file";
import type { ChatAttachmentInput, ChatSummary } from "@/schema/chat.schema";
import { useQuery } from "@tanstack/react-query";
import { configApi } from "@/apis/config.api";
import { systemApi } from "@/apis/system.api";
import { ApiError, http } from "@/lib/http";
import { MODEL_FILE } from "@/lib/cad/load-model";
import { isLocalModelPath, registerLocalModel } from "@/lib/cad/local-model-cache";
import { previewStoreFor } from "@/components/features/preview/preview-file-store";
import { markdownHtml } from "@/lib/markdown";
import { skillHighlightParts, UNICODE_WHITESPACE, useKnownSkills } from "@/lib/skill-tokens";
import { chatText } from "@/text/chat";
import { previewText } from "@/text/preview";
import { cardText as t } from "@/text/cards";
import { notify } from "@/components/toast/toast";
import { useCardStore } from "@/components/features/chat/card-store";
import { canChangeDraftFolder, useChatStore } from "@/components/features/chat/chat-store";
import { ChatToolbar } from "./toolbar/chat-toolbar";
import { ComposerFolderMenu } from "./toolbar/composer-folder-menu";
import { GitBranchMenu } from "./toolbar/git-branch-menu";
import { pastedImages } from "@/lib/message-clipboard";
import { AttachmentMenu } from "./box/attachment-menu";
import { SendButton } from "./box/send-button";
import { SkillSuggestions } from "./skill-suggestions";
import { AttachmentCard } from "@/components/features/chat/attachment-card";
import { CAD_FILE_META, cadFileKind, parseCadSelectionLabel, type CadFileKind } from "@/components/icons/cad-file-icon";
import { ImageLightbox, type LightboxItem } from "@/components/image-lightbox/image-lightbox";
import { previewSelectionText } from "@/lib/preview-selection";
import { replaceComposerDraft } from "@/lib/composer-draft";
import { folderName } from "@/lib/utils";
import { MemoryPanel } from "@/components/features/memory/memory-panel";
import { companionReact, setCompanionMode } from "@/components/features/settings/pet/companion/companion-store";
import type { Config } from "@/schema/config.schema";
import styles from "./composer.module.css";
const MAX_FILES = 5;
// Match the whitespace used by Rust's trim_start and char::is_whitespace.
const FIRST_SLASH_TOKEN = new RegExp("^(\\p{White_Space}*)/([^\\p{White_Space}]*)", "u");
type SuggestionToken = { start: number; end: number; prefix: string };
function suggestionTokenAt(value: string, caret: number): SuggestionToken | null {
  let start = caret;
  while (start > 0 && !UNICODE_WHITESPACE.test(value[start - 1])) start--;
  if (value[start] !== "/" || caret <= start || caret > value.length) return null;
  let end = start + 1;
  while (end < value.length && !UNICODE_WHITESPACE.test(value[end])) end++;
  const token = value.slice(start + 1, end);
  // A second separator indicates a URL or path rather than a skill command.
  if (token.includes("/") || token.includes("\\")) return null;
  return { start, end, prefix: value.slice(start + 1, caret).toLowerCase() };
}
function syncHighlight(textarea: HTMLTextAreaElement | null, highlight: HTMLDivElement | null) {
  if (!textarea || !highlight) return;
  highlight.style.right = `${textarea.offsetWidth - textarea.clientWidth}px`;
  highlight.scrollTop = textarea.scrollTop;
  highlight.scrollLeft = textarea.scrollLeft;
}
const UploadSchema = z.object({ id: z.string(), mime: z.string(), url: z.string() });
type Upload = z.infer<typeof UploadSchema>;
const PickedSchema = z.object({ id: z.string().nullable(), mime: z.string().optional(), name: z.string().optional() });
type Attachment = (Upload & { kind: "image" | "pdf" | "docx"; name: string })
  | (ImportedFile & { kind: "text"; id: string })
  | { kind: "model"; id: string; path: string; name: string; cadKind: CadFileKind }
  | { kind: "svg"; id: string; content: string };

const extractModelPath = (text: string): string | null => {
  const match = /^Mô hình 3D:\s*(.+)$/m.exec(text);
  const candidate = match?.[1]?.trim();
  if (!candidate) return null;
  return (/^([a-z]:[\\/]|[\\/])/i.test(candidate) || isLocalModelPath(candidate)) && MODEL_FILE.test(candidate)
    ? candidate
    : null;
};
const readBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onerror = () => reject(reader.error);
  reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
  reader.readAsDataURL(file);
});
export function Composer({ dropTarget, config, chats, streaming, send, stop }: { dropTarget: RefObject<HTMLElement | null>; config?: Config; chats?: ChatSummary[]; streaming: boolean; send: (text: string, direct?: boolean, attachments?: ChatAttachmentInput[]) => Promise<boolean>; stop: () => Promise<void> }) {
  const workspace = useContext(ModelWorkspace);
  const setWorkspaceMode = workspace?.setMode;
  const [debate, setDebate] = useState(false);
  const running = useCardStore(s => s.running);
  const chatId = useChatStore(s => s.id);
  const chatSelection = useChatStore(s => s.selection);
  const folder = useChatStore(s => s.settings.folder);
  const folderEditable = useChatStore(canChangeDraftFolder);
  const queue = useChatStore(s => s.queue);
  const unqueue = useChatStore(s => s.unqueue);
  const cadLinked = useChatStore(s => s.cadLinked);
  const linkSolidcraft = useChatStore(s => s.linkSolidcraft);
  const [memory, setMemory] = useState(false);
  const folderLabel = folder ? folderName(folder) : chatText.chooseFolder;
  const folderTitle = folder ? chatText.workingFolder(folder) : chatText.chooseFolder;
  useEffect(() => { try { setDebate(["1", "true"].includes(localStorage.getItem("debateMode") || "")); } catch { /* Storage unavailable. */ } }, []);
  const value = useChatStore(s => s.draftText);
  const setValue = useChatStore(s => s.setDraftText);
  const [previewSelections, setPreviewSelections] = useState<{ id: string; label: string; text: string }[]>([]);
  useEffect(() => {
    const attach = (event: Event) => {
      if (!(event instanceof CustomEvent)) return;
      const { label, text } = event.detail ?? {};
      if (typeof label !== "string" || typeof text !== "string" || !text) return;
      const item = { id: crypto.randomUUID(), label: label || previewText.selectedElements, text };
      setPreviewSelections(current => [...current, item]);
      companionReact("attached");
      setWorkspaceMode?.(mode => mode === "collapsed" ? "model" : mode);
      requestAnimationFrame(() => input.current?.focus());
    };
    window.addEventListener("mutis-preview-selection", attach);
    return () => window.removeEventListener("mutis-preview-selection", attach);
  }, [setWorkspaceMode]);
  const [focused, setFocused] = useState(false);
  const [composing, setComposing] = useState(false);
  const [selection, setSelection] = useState({ start: 0, end: 0 });
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [activeSkill, setActiveSkill] = useState<string | null>(null);
  const skillListId = useId();
  const knownSkills = useKnownSkills();
  const highlightParts = useMemo(() => skillHighlightParts(value, knownSkills), [value, knownSkills]);
  const firstSlashToken = FIRST_SLASH_TOKEN.exec(value);
  const suggestionToken = selection.start === selection.end ? suggestionTokenAt(value, selection.start) : null;
  const prefix = focused && !streaming && !composing && !suggestionsDismissed && suggestionToken
    ? suggestionToken.prefix
    : null;
  const suggestions = useMemo(() => {
    if (prefix === null) return [];
    return [...knownSkills].filter(name => name.toLowerCase().startsWith(prefix));
  }, [prefix, knownSkills]);
  const menuOpen = suggestions.length > 0;
  const activeIndex = Math.max(0, suggestions.indexOf(activeSkill ?? ""));
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const attached = useRef<Attachment[]>([]);
  const importing = useRef(false);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const updateAttachments = useCallback((next: Attachment[]) => { attached.current = next; setAttachments(next); }, []);
  const previewItems = useMemo<LightboxItem[]>(() => attachments.flatMap<LightboxItem>(file => {
    if (file.kind === "image") return [{ id: file.id, kind: "image", src: file.url, name: file.name || chatText.imagePreview.fallbackTitle }];
    if (file.kind === "svg") return [{ id: file.id, kind: "svg", content: file.content, name: "SVG" }];
    return [];
  }), [attachments]);
  const previewIndex = previewId ? previewItems.findIndex(item => item.id === previewId) : -1;
  const [recalled, setRecalled] = useState<{ label: string; text: string }[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  const highlight = useRef<HTMLDivElement>(null);
  const nextCaret = useRef<number | null>(null);
  const pending = useRef(false);
  // Uploads are stored per chat id, so images picked for another chat no longer apply.
  const owner = useRef(chatId);
  useEffect(() => { if (owner.current !== chatId) { owner.current = chatId; attached.current = []; setAttachments([]); setPreviewId(null); setPreviewSelections([]); setDragging(false); } }, [chatId]);
  useEffect(() => {
    if (input.current) {
      input.current.style.height = "auto";
      input.current.style.height = `${Math.min(input.current.scrollHeight, 180)}px`;
      syncHighlight(input.current, highlight.current);
    }
  }, [value]);
  useEffect(() => {
    const textarea = input.current;
    if (!textarea) return;
    const sync = () => syncHighlight(textarea, highlight.current);
    sync();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", sync);
      return () => window.removeEventListener("resize", sync);
    }
    const observer = new ResizeObserver(sync);
    observer.observe(textarea);
    return () => observer.disconnect();
  }, []);
  useLayoutEffect(() => {
    const caret = nextCaret.current;
    if (caret === null) return;
    input.current?.setSelectionRange(caret, caret);
    nextCaret.current = null;
  }, [value, selection]);

  function trackSelection(textarea: HTMLTextAreaElement) {
    const { selectionStart: start, selectionEnd: end } = textarea;
    setSelection(current => current.start === start && current.end === end ? current : { start, end });
  }

  function selectSkill(name: string) {
    if (!suggestionToken) return;
    const before = `${value.slice(0, suggestionToken.start)}/${name}`;
    const appendSpace = suggestionToken.end === value.length;
    const after = value.slice(suggestionToken.end) + (appendSpace ? " " : "");
    const caret = before.length + (appendSpace ? 1 : 0);
    nextCaret.current = caret;
    setValue(before + after);
    setSelection({ start: caret, end: caret });
    setSuggestionsDismissed(true);
  }

  function handleInputKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.shiftKey || composing || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    if (event.key === "Enter" && event.repeat) {
      event.preventDefault();
      return;
    }
    if (menuOpen) {
      switch (event.key) {
        case "ArrowDown":
        case "ArrowUp": {
          event.preventDefault();
          const step = event.key === "ArrowDown" ? 1 : -1;
          setActiveSkill(suggestions[(activeIndex + step + suggestions.length) % suggestions.length]);
          return;
        }
        case "Enter":
          event.preventDefault();
          selectSkill(suggestions[activeIndex]);
          return;
        case "Escape":
          event.preventDefault();
          setSuggestionsDismissed(true);
          return;
      }
    }
    if (event.key === "Enter") {
      event.preventDefault();
      void submit();
    }
  }
  const addFiles = useCallback(async (files: DroppedFile[]) => {
    if (importing.current || pending.current || useChatStore.getState().streaming || useCardStore.getState().running || !files.length) return;
    importing.current = true; setUploading(true);
    let id = useChatStore.getState().id;
    if (!id) { id = crypto.randomUUID(); owner.current = id; useChatStore.setState({ id }); }
    let added = false;
    try {
      for (const file of files) {
        if (useChatStore.getState().id !== id) break;
        if (attached.current.length >= MAX_FILES) { notify(chatText.maxFiles); break; }
        try {
          let attachment: Attachment;
          if ("isDirectory" in file) {
            const imported = await importDirectory(file, () => useChatStore.getState().id !== id);
            if (!imported) break;
            attachment = { ...imported, id: crypto.randomUUID(), kind: "text" };
          } else if (MODEL_FILE.test(file.name)) {
            const registered = await registerLocalModel(file);
            previewStoreFor(useChatStore.getState().id).getState().openFile(registered);
            attachment = {
              kind: "model",
              id: crypto.randomUUID(),
              path: registered.path,
              name: registered.name,
              cadKind: cadFileKind(registered.name) ?? "step",
            };
          } else if (isPdfFile(file) || isDocxFile(file) || file.type.startsWith("image/") || /\.(png|jpe?g|webp|gif)$/i.test(file.name)) {
            const docKind = isPdfFile(file) ? "pdf" : isDocxFile(file) ? "docx" : null;
            if (!docKind && file.size > 10 * 1024 * 1024) throw new Error(chatText.imageTooLarge);
            // A PDF or Word (.docx) goes as the raw file, which the browser streams from disk: no size limit.
            const data = docKind ? "" : await readBase64(file);
            const response = docKind
              ? await http.request(`/doc-upload?chat_id=${id}&name=${encodeURIComponent(file.name)}`, {
                method: "POST",
                body: file,
                headers: { "Content-Type": docKind === "pdf" ? PDF_MIME : DOCX_MIME },
              })
              : await http.request("/attachments", { method: "POST", body: JSON.stringify({ chat_id: id, data }) });
            const upload = UploadSchema.parse(await response.json());
            attachment = { ...upload, kind: docKind ?? "image", name: file.name };
            if (!docKind) attachment.url = `data:${upload.mime};base64,${data}`;
          } else {
            attachment = { ...await importTextFile(file), id: crypto.randomUUID(), kind: "text" };
          }
          if (useChatStore.getState().id === id) { updateAttachments([...attached.current, attachment]); added = true; }
        } catch (error) { notify(`${file.name}: ${fileReadError(error)}`); }
      }
      if (added) companionReact("attached");
    } finally {
      importing.current = false; setUploading(false);
    }
  }, [updateAttachments]);
  // The server opens the dialog and keeps the path: nothing is uploaded, so the file can be any size.
  async function pickDocument() {
    if (importing.current || pending.current || useChatStore.getState().streaming || useCardStore.getState().running) return;
    if (attached.current.length >= MAX_FILES) { notify(chatText.maxFiles); return; }
    importing.current = true; setUploading(true);
    let id = useChatStore.getState().id;
    if (!id) { id = crypto.randomUUID(); owner.current = id; useChatStore.setState({ id }); }
    try {
      const response = await http.request("/pick-doc", { method: "POST", body: JSON.stringify({ chat_id: id }) });
      const picked = PickedSchema.parse(await response.json());
      if (picked.id && picked.mime && picked.name && useChatStore.getState().id === id) {
        const kind = picked.mime === DOCX_MIME ? "docx" : "pdf";
        updateAttachments([...attached.current, { id: picked.id, mime: picked.mime, name: picked.name, url: "", kind }]);
        companionReact("attached");
      }
    } catch (error) { notify(fileReadError(error)); }
    finally { importing.current = false; setUploading(false); }
  }
  async function pickModel() {
    if (importing.current || pending.current || useChatStore.getState().streaming || useCardStore.getState().running) return;
    importing.current = true; setUploading(true);
    let id = useChatStore.getState().id;
    if (!id) { id = crypto.randomUUID(); owner.current = id; useChatStore.setState({ id }); }
    try {
      const picked = await configApi.pickModel();
      if (!picked || useChatStore.getState().id !== id) return;
      previewStoreFor(id).getState().openFile(picked);
      if (attached.current.length < MAX_FILES && !attached.current.some(item => item.kind === "model" && item.path === picked.path)) {
        updateAttachments([...attached.current, {
          kind: "model",
          id: crypto.randomUUID(),
          path: picked.path,
          name: picked.name,
          cadKind: cadFileKind(picked.name) ?? "step",
        }]);
        companionReact("attached");
      }
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) notify(previewText.model.backendOutdated);
      else notify(error instanceof Error ? error.message : previewText.model.openModelFailed);
    } finally { importing.current = false; setUploading(false); }
  }
  useEffect(() => {
    const target = dropTarget.current;
    if (!target) return;
    const busy = () => importing.current || pending.current || useChatStore.getState().streaming || Boolean(useCardStore.getState().running);
    const over = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = busy() ? "none" : "copy";
      setDragging(!busy());
    };
    const leave = (event: DragEvent) => {
      if (!(event.relatedTarget instanceof Node) || !target.contains(event.relatedTarget)) setDragging(false);
    };
    const drop = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes("Files")) return;
      event.preventDefault(); setDragging(false);
      if (busy()) return;
      void addFiles(droppedFiles(event.dataTransfer));
    };
    target.addEventListener("dragover", over);
    target.addEventListener("dragleave", leave);
    target.addEventListener("drop", drop);
    return () => {
      target.removeEventListener("dragover", over);
      target.removeEventListener("dragleave", leave);
      target.removeEventListener("drop", drop);
    };
  }, [addFiles, dropTarget]);
  // Only poll SolidCraft selection in chat sessions that explicitly opened SolidCraft.
  const cad = useQuery({
    queryKey: ["cad-selection"],
    queryFn: ({ signal }) => systemApi.cadSelection(signal),
    enabled: cadLinked,
    refetchInterval: cadLinked ? 1500 : false,
  });
  const [dismissedCad, setDismissedCad] = useState("");
  useEffect(() => { setDismissedCad(""); }, [chatSelection]);
  const cadSelection = cadLinked && cad.data && cad.data.text !== dismissedCad ? cad.data : null;
  const cadPreviewSelections = useMemo(() => previewSelections.flatMap(item => {
    const parsed = parseCadSelectionLabel(item.label);
    return parsed ? [{ item, parsed }] : [];
  }), [previewSelections]);
  const webPreviewSelections = useMemo(
    () => previewSelections.filter(item => !parseCadSelectionLabel(item.label)),
    [previewSelections],
  );
  const canSend = Boolean(value.trim()) || attachments.length > 0 || previewSelections.length > 0;
  function sendGitConflictRequest(text: string) {
    const current = useChatStore.getState();
    if (current.selection !== chatSelection || current.settings.folder !== folder || current.streaming ||
        pending.current || useCardStore.getState().running) return;
    return send(text, true);
  }

  async function submit() {
    if (pending.current || importing.current || Boolean(running) || !canSend) return;
    pending.current = true;
    const { id: origin, selection: originSelection, draftChatId, draftText: draft } = useChatStore.getState();
    const sent = attached.current, picked = recalled;
    // A send consumes only the text submitted by this tab, not a newer draft saved elsewhere.
    if (draft) replaceComposerDraft(draftChatId, draft, "");
    useChatStore.setState({ draftText: "" });
    updateAttachments([]); setRecalled([]);
    const sentSelections = previewSelections;
    setPreviewSelections([]);
    let prompt = draft.trim();
    if (picked.length) {
      const context = `Recalled memory (picked by the user):\n${picked.map(item => `[${item.label}]\n${item.text}`).join("\n\n")}`;
      // The backend resolves slash commands from the first token, even if suggestions are unavailable.
      prompt = firstSlashToken?.[2]
        ? `${prompt}\n\n${context}`
        : `${context}\n\n${prompt}`;
    }
    const svgs = sent.flatMap(file => file.kind === "svg" ? [file.content] : []);
    const modelSelections = sent
      .filter((file): file is Extract<Attachment, { kind: "model" }> => file.kind === "model")
      .map(file => ({
        label: file.name,
        text: `Mô hình 3D: ${isLocalModelPath(file.path) ? file.name : file.path}`,
      }));
    const allSelections = [...modelSelections, ...sentSelections, ...(cadSelection ? [cadSelection] : [])];
    const text = [prompt, ...svgs, previewSelectionText(allSelections), importedFileText(sent.filter((file): file is Extract<Attachment, { kind: "text" }> => file.kind === "text"))].filter(Boolean).join("\n\n");
    const restore = () => {
      const current = useChatStore.getState();
      if (draft && replaceComposerDraft(draftChatId, "", draft)
        && current.draftChatId === draftChatId && !current.draftText) {
        useChatStore.setState({ draftText: draft });
      }
      if (current.id === origin && current.selection === originSelection) {
        updateAttachments(sent); setRecalled(picked);
        setPreviewSelections(current => [...sentSelections, ...current]);
      }
    };
    try {
      const uploads = sent.flatMap(file => file.kind === "image" || file.kind === "pdf" || file.kind === "docx"
        ? [{ id: file.id, mime: file.mime, name: file.kind === "image" ? undefined : file.name }] : []);
      if (await send(text, false, uploads)) {
        if (useChatStore.getState().selection === originSelection) {
          setCompanionMode(null);
          companionReact("sent");
        }
      } else restore();
    }
    catch (error) { restore(); notify(error instanceof Error ? error.message : t.error); }
    finally { pending.current = false; input.current?.focus(); }
  }
  return <><form data-glass="composer" className={styles.composer} data-dragging={dragging || undefined} onSubmit={(event) => { event.preventDefault(); void submit(); }}>
    <label className="sr-only" htmlFor="chat-input">{chatText.placeholder}</label>
    {queue.length > 0 && <div className={styles.queue} aria-label={t.queued}>{queue.map((item, index) => <span key={`${index}-${item.text}`}>
      <span title={item.text}>{item.text}</span>
      <Button variant="plain" type="button" aria-label={`${t.removeQueued}: ${item.text}`} onClick={() => unqueue(index)}><X size={12} aria-hidden="true" /></Button></span>)}</div>}
    {recalled.length > 0 && <div className={styles.recalled} aria-label={t.recalled}>{recalled.map((item, index) => <span key={item.label}>
      <FileEdit size={14} aria-hidden="true" /><span title={item.label}>{item.label}</span>
      <Button variant="plain" type="button" aria-label={`${t.removeMemory}: ${item.label}`} onClick={() => setRecalled(current => current.filter((_, i) => i !== index))}><X size={12} aria-hidden="true" /></Button></span>)}</div>}
    {webPreviewSelections.length > 0 && <div className={styles.recalled} aria-label={previewText.selectedElements}>{webPreviewSelections.map(item => <span key={item.id}>
      <MousePointerClick size={14} aria-hidden="true" /><span className={styles.previewSelector} title={item.label}>{item.label.split(" > ").pop()}</span>
      <Button variant="plain" type="button" aria-label={`${previewText.removeElement}: ${item.label}`} onClick={() => setPreviewSelections(current => current.filter(selection => selection.id !== item.id))}><X size={12} aria-hidden="true" /></Button></span>)}</div>}
    {(attachments.length > 0 || cadSelection || cadPreviewSelections.length > 0) && <div className={styles.tray} aria-label={chatText.attachedFiles}>
      {cadSelection && <AttachmentCard
        name={cadSelection.label}
        kind="solidcraft"
        dodgeOnly
        removeLabel={`${previewText.removeElement}: ${cadSelection.label}`}
        remove={() => setDismissedCad(cadSelection.text)}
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
          remove={() => setPreviewSelections(current => current.filter(selection => selection.id !== item.id))}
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
          remove={() => updateAttachments(attached.current.filter(item => item.id !== file.id))}
        />
      : file.kind === "text" || file.kind === "pdf" || file.kind === "docx"
      ? <AttachmentCard key={file.id} name={file.name} kind={file.kind === "text" ? undefined : file.kind} disabled={uploading} remove={() => updateAttachments(attached.current.filter(item => item.id !== file.id))} />
      : file.kind === "svg"
      ? <span key={file.id} className={styles.svgPreview} title="SVG" data-companion-dodge-only="true">
        <Button variant="plain" type="button" className={styles.thumbButton} aria-label={chatText.imagePreview.open("SVG")} onClick={() => setPreviewId(file.id)}>
          <span className={styles.svgArt} dangerouslySetInnerHTML={{ __html: markdownHtml(file.content) }} />
        </Button>
        <Button variant="plain" type="button" className={styles.removeAttachment} disabled={uploading} aria-label={chatText.removeFile + ": SVG"} onClick={() => { if (previewId === file.id) setPreviewId(null); updateAttachments(attached.current.filter(item => item.id !== file.id)); }}><X size={12} aria-hidden="true" /></Button>
      </span>
      : <span key={file.id} className={styles.imagePreview} title={file.name} data-companion-dodge-only="true">
        <Button variant="plain" type="button" className={styles.thumbButton} aria-label={chatText.imagePreview.open(file.name || chatText.attachments)} onClick={() => setPreviewId(file.id)}>
          <img src={file.url} alt={file.name || chatText.attachments} />
        </Button>
        <Button variant="plain" type="button" className={styles.removeAttachment} disabled={uploading} aria-label={`${chatText.removeFile}: ${file.name}`} onClick={() => { if (previewId === file.id) setPreviewId(null); updateAttachments(attached.current.filter(item => item.id !== file.id)); }}><X size={12} aria-hidden="true" /></Button>
      </span>)}</div>}
    {menuOpen && <SkillSuggestions id={skillListId} names={suggestions} activeIndex={activeIndex} onSelect={selectSkill} />}
    <div data-glass="composer-box" className={styles.box}>
      <AttachmentMenu
        disabled={streaming || uploading || Boolean(running)}
        memoryDisabled={!folder}
        debate={debate}
        debateDisabled={streaming || Boolean(running)}
        solidcraftLinked={cadLinked}
        onDebate={() => { setDebate(!debate); try { localStorage.setItem("debateMode", !debate ? "1" : "0"); } catch { /* Storage unavailable. */ } }}
        onSolidcraftOpen={linkSolidcraft}
        onFiles={(files) => void addFiles(files)}
        onPickPdf={() => void pickDocument()}
        onPickModel={() => void pickModel()}
        onMemory={() => setMemory(true)}
      />
      <div className={styles.inputWrap}>
      <div ref={highlight} className={styles.inputHighlight} aria-hidden="true">
        {highlightParts.map((part, index) => part.highlighted
          ? <mark key={index}>{part.text}</mark>
          : <span key={index}>{part.text}</span>)}
        {value.endsWith("\n") && "\u200b"}
      </div>
      <Textarea id="chat-input" ref={input} value={value} rows={1} spellCheck={false}
      placeholder={chatText.placeholder}
      aria-autocomplete="list" aria-controls={menuOpen ? skillListId : undefined}
      aria-activedescendant={menuOpen ? `${skillListId}-${activeIndex}` : undefined}
      aria-describedby={menuOpen ? `${skillListId}-hint` : undefined}
      onFocus={(event) => {
        setFocused(true);
        setSuggestionsDismissed(false);
        setActiveSkill(null);
        trackSelection(event.currentTarget);
      }}
      onBlur={() => { setFocused(false); setComposing(false); }}
      onSelect={(event) => trackSelection(event.currentTarget)}
      onChange={(event) => {
        const nextValue = event.currentTarget.value;
        setValue(nextValue);
        setCompanionMode(nextValue ? "typing" : null);
        trackSelection(event.currentTarget);
        setSuggestionsDismissed(false);
        setActiveSkill(null);
      }}
      onCompositionStart={() => setComposing(true)}
      onCompositionEnd={(event) => {
        setComposing(false);
        trackSelection(event.currentTarget);
      }}
      onPaste={(event) => {
        const images = pastedImages(event.clipboardData);
        if (images) {
          if (importing.current || pending.current || useChatStore.getState().streaming || useCardStore.getState().running) {
            event.preventDefault();
            notify(chatText.pasteBusy);
            return;
          }
          if (attached.current.length + images.length > MAX_FILES) {
            event.preventDefault();
            notify(chatText.maxFiles);
            return;
          }
          // Let the textarea paste plain text at the selection, including long prompts.
          if (!event.clipboardData.getData("text/plain")) event.preventDefault();
          void addFiles(images);
          return;
        }
        const files = [...event.clipboardData.items].flatMap(item => item.kind === "file" ? [item.getAsFile()] : []).filter((file): file is File => file !== null);
        if (files.length) { event.preventDefault(); void addFiles(files); return; }
        const text = event.clipboardData.getData("text/plain");
        if (isSvgMarkup(text)) {
          event.preventDefault();
          if (importing.current || pending.current || useChatStore.getState().streaming || useCardStore.getState().running) return;
          if (attached.current.length >= MAX_FILES) { notify(chatText.maxFiles); return; }
          if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) { notify(chatText.fileTooLarge); return; }
          // A blank line inside the SVG would end its markdown HTML block and break the render.
          const content = text.trim().replace(/^<\?xml\s[^?]*\?>\s*/i, "").replace(/\n\s*\n/g, "\n");
          updateAttachments([...attached.current, { kind: "svg", id: crypto.randomUUID(), content }]);
          companionReact("attached");
          return;
        }
        if (!isLongPaste(text)) return;
        event.preventDefault();
        if (importing.current || pending.current || useChatStore.getState().streaming || useCardStore.getState().running) return;
        if (attached.current.length >= MAX_FILES) { notify(chatText.maxFiles); return; }
        if (new TextEncoder().encode(text).length > MAX_IMPORT_BYTES) { notify(chatText.fileTooLarge); return; }
        updateAttachments([...attached.current, {
          kind: "text", id: crypto.randomUUID(), name: chatText.pastedText(text.split("\n").length), content: text,
        }]);
        companionReact("attached");
      }}
      onKeyDown={handleInputKeyDown}
      onScroll={(event) => {
        syncHighlight(event.currentTarget, highlight.current);
      }} />
      </div>
      <SendButton
        streaming={streaming}
        disabled={uploading || !canSend || Boolean(running)}
        onStop={() => void stop()}
      />
    </div>
    <Toolbar data-glass="toolbar" className={styles.toolbar}>
      <ChatToolbar config={config} afterPermission={<>
        {folderEditable ? <ComposerFolderMenu folder={folder} chats={chats} />
          : folder && <span className={styles.folderChip} title={folderTitle} aria-label={folderTitle}>
          <Folder size={16} aria-hidden="true" />
          <span>{folderLabel}</span>
        </span>}
        {folder && <GitBranchMenu folder={folder} chatBusy={streaming || Boolean(running)} onResolveConflicts={sendGitConflictRequest} />}
      </>} />
      {workspace && workspace.mode !== "split" && <>
        <IconButton type="button" className={styles.historyToggle} aria-label="Lịch sử hội thoại"
          title={workspace.mode === "history" ? "Ẩn hội thoại" : "Hiện hội thoại"}
          aria-expanded={workspace.mode === "history"}
          onClick={() => workspace.setMode(workspace.mode === "history" ? "model" : "history")}>
          <MessageSquare size={17} aria-hidden="true" />
        </IconButton>
        <IconButton type="button" aria-label="Thu gọn khung chat" onClick={() => workspace.setMode("collapsed")}>
          <Minus size={17} />
        </IconButton>
      </>}
    </Toolbar>
    {(uploading || dragging) && <p className={styles.fileHint} role="status">{uploading ? chatText.importingFiles : chatText.dropFiles}</p>}
  </form>{previewIndex >= 0 && <ImageLightbox items={previewItems} initialIndex={previewIndex} onClose={() => setPreviewId(null)} />}{memory && <MemoryPanel folder={folder} close={() => setMemory(false)}
    attach={(label, text) => setRecalled(current => [...current.filter(item => item.label !== label), { label, text }])} />}</>;
}

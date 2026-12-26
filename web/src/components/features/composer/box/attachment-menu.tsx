import { useEffect, useRef, type ChangeEvent } from "react";
import { Box, Check, FileEdit, FileText, FileUp, ImagePlus, Plus, Scale } from "lucide-react";
import { systemApi } from "@/apis/system.api";
import { Button } from "@/components/button/button";
import { notify } from "@/components/toast/toast";
import { chatText } from "@/text/chat";
import { cardText } from "@/text/cards";
import styles from "./box.module.css";

type Props = {
  disabled: boolean;
  memoryDisabled: boolean;
  debate: boolean;
  debateDisabled: boolean;
  solidcraftLinked?: boolean;
  onDebate: () => void;
  onSolidcraftOpen?: () => void;
  onFiles: (files: File[]) => void;
  onPickPdf: () => void;
  onMemory: () => void;
};

export function AttachmentMenu({ disabled, memoryDisabled, debate, debateDisabled, solidcraftLinked = false, onFiles, onPickPdf, onMemory, onDebate, onSolidcraftOpen }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const attachmentMenu = useRef<HTMLDetailsElement>(null);

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      const menu = attachmentMenu.current;
      if (menu?.open && !menu.contains(event.target as Node)) {
        menu.open = false;
      }
    }
    document.addEventListener("pointerdown", closeOutside, true);
    return () => document.removeEventListener("pointerdown", closeOutside, true);
  }, []);

  function selectFiles(event: ChangeEvent<HTMLInputElement>) {
    const files = [...(event.target.files ?? [])];
    event.target.value = "";
    onFiles(files);
  }

  return <>
    <input ref={picker} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={selectFiles} />
    <input ref={filePicker} type="file" multiple hidden onChange={selectFiles} />
    <details ref={attachmentMenu} className={styles.attachments} data-debate={debate} onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }
    }}>
      <summary aria-label={chatText.composerActions} title={chatText.composerActions}><Plus size={22} aria-hidden="true" /></summary>
      <div data-glass="overlay" className={styles.attachmentMenu}>
        <Button variant="ghost" type="button" disabled={disabled} onClick={() => {
          if (attachmentMenu.current) attachmentMenu.current.open = false;
          picker.current?.click();
        }}><ImagePlus size={18} aria-hidden="true" />{chatText.attachImage}</Button>
        <Button variant="ghost" type="button" disabled={disabled} onClick={() => {
          if (attachmentMenu.current) attachmentMenu.current.open = false;
          filePicker.current?.click();
        }}><FileUp size={18} aria-hidden="true" />{chatText.importFile}</Button>
        <Button variant="ghost" type="button" disabled={disabled} onClick={() => {
          if (attachmentMenu.current) attachmentMenu.current.open = false;
          onPickPdf();
        }}><FileText size={18} aria-hidden="true" />{chatText.pickPdf}</Button>
        <Button variant="ghost" type="button" disabled={memoryDisabled} onClick={() => {
          if (attachmentMenu.current) {
            attachmentMenu.current.open = false;
            attachmentMenu.current.querySelector("summary")?.focus();
          }
          onMemory();
        }}><FileEdit size={18} aria-hidden="true" />{chatText.memory}</Button>
        <Button variant="ghost" type="button" aria-pressed={solidcraftLinked} onClick={() => {
          if (attachmentMenu.current) attachmentMenu.current.open = false;
          systemApi.openSolidcraft()
            .then(() => onSolidcraftOpen?.())
            .catch(error => notify(error instanceof Error ? error.message : chatText.requestError));
        }}><Box size={18} aria-hidden="true" />{chatText.openSolidcraft}{solidcraftLinked && <Check size={16} aria-hidden="true" className={styles.debateCheck} />}</Button>
        <Button variant="ghost" type="button" aria-pressed={debate} disabled={debateDisabled} onClick={onDebate}>
          <Scale size={18} aria-hidden="true" />{cardText.debate}{debate && <Check size={16} aria-hidden="true" className={styles.debateCheck} />}
        </Button>
      </div>
    </details>
  </>;
}

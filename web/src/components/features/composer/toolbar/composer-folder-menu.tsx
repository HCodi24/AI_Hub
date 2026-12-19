import { useEffect, useRef, useState } from "react";
import { Check, Folder, FolderOpen } from "lucide-react";
import { useChatStore } from "@/components/features/chat/chat-store";
import { Button } from "@/components/button/button";
import { Picker } from "@/components/picker/picker";
import { notify } from "@/components/toast/toast";
import { readRecentFolders, sameFolder } from "@/lib/recent-folders";
import { usePopupFit } from "@/lib/use-popup-fit";
import { folderName } from "@/lib/utils";
import type { ChatSummary } from "@/schema/chat.schema";
import { chatText } from "@/text/chat";
import styles from "../composer.module.css";

export function ComposerFolderMenu({ folder, chats }: { folder: string; chats?: ChatSummary[] }) {
  const selection = useChatStore(state => state.selection);
  const [recent, setRecent] = useState<string[]>([]);
  const anchor = useRef<HTMLDetailsElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLElement>(null);
  usePopupFit(anchor, panel, undefined, "start");

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      const details = anchor.current;
      if (details?.open && event.target instanceof Node && !details.contains(event.target)) details.open = false;
    }
    document.addEventListener("pointerdown", closeOutside);
    return () => document.removeEventListener("pointerdown", closeOutside);
  }, []);

  function closeMenu() {
    if (anchor.current) anchor.current.open = false;
    trigger.current?.focus();
  }

  function selectFolder(path: string) {
    useChatStore.getState().setDraftFolder(path, selection);
    closeMenu();
  }

  const label = folder ? folderName(folder) : chatText.chooseFolder;
  const title = folder ? `${chatText.changeFolder} · ${chatText.workingFolder(folder)}` : label;
  return <details ref={anchor} className={styles.folderPicker}
    onToggle={event => {
      if (event.currentTarget.open) {
        setRecent(readRecentFolders([...(chats ?? []).filter(chat => !chat.dev_chat).map(chat => chat.folder), folder]));
      }
    }}
    onKeyDown={event => {
      if (event.key !== "Escape" || !event.currentTarget.open) return;
      event.preventDefault();
      event.stopPropagation();
      closeMenu();
    }}>
    <summary ref={trigger} className={styles.folderChip} title={title}
      aria-label={folder ? `${label} · ${chatText.changeFolder}` : label}>
      <Folder size={16} aria-hidden="true" />
      <span>{label}</span>
    </summary>
    <div ref={panel} className={styles.folderMenu} data-glass="overlay" role="group" aria-label={chatText.folder}>
      {recent.map(path => {
        const current = sameFolder(path, folder);
        return <Button key={path} size="sm" variant="ghost" className={styles.folderOption}
          title={path} aria-current={current ? "true" : undefined} onClick={() => selectFolder(path)}>
          <Folder size={16} aria-hidden="true" />
          <span>{folderName(path)}</span>
          {current && <Check size={15} aria-hidden="true" />}
        </Button>;
      })}
      {recent.length > 0 && <div className={styles.folderMenuDivider} role="separator" />}
      <Picker mode="folder" onOpen={closeMenu} onPick={selectFolder} onError={() => notify(chatText.pickFolderFailed)}>
        {open => <Button size="sm" variant="ghost" className={`${styles.folderOption} ${styles.browseFolder}`} onClick={open}>
          <FolderOpen size={16} aria-hidden="true" />
          <span>{chatText.openFolder}</span>
        </Button>}
      </Picker>
    </div>
  </details>;
}

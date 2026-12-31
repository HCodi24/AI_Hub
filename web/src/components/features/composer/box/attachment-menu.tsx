import { Input } from "@/components/input/input";
import { useEffect, useRef, useState, type ChangeEvent, type ComponentType } from "react";
import { Box, Check, ChevronLeft, ChevronRight, FileEdit, FileText, FileUp, ImagePlus, LayoutGrid, Plus, Scale, type LucideProps } from "lucide-react";
import { systemApi } from "@/apis/system.api";
import { Button } from "@/components/button/button";
import { SolidcraftIcon } from "@/components/icons/solidcraft-icon";
import { SomaIcon } from "@/components/icons/soma-icon";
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
  onPickModel: () => void;
  onMemory: () => void;
};

type ConnectedAppItem = {
  id: string;
  name: string;
  icon: ComponentType<LucideProps>;
  linked: boolean;
  open: () => Promise<void>;
};

export function AttachmentMenu({ disabled, memoryDisabled, debate, debateDisabled, solidcraftLinked = false, onFiles, onPickPdf, onPickModel, onMemory, onDebate, onSolidcraftOpen }: Props) {
  const picker = useRef<HTMLInputElement>(null);
  const filePicker = useRef<HTMLInputElement>(null);
  const attachmentMenu = useRef<HTMLDetailsElement>(null);
  const [submenu, setSubmenu] = useState<"main" | "apps">("main");

  const connectedApps: ConnectedAppItem[] = [
    {
      id: "solidcraft",
      name: "SolidCraft",
      icon: SolidcraftIcon,
      linked: solidcraftLinked,
      open: async () => {
        await systemApi.openSolidcraft();
        onSolidcraftOpen?.();
      },
    },
    {
      id: "soma",
      name: "SOMA",
      icon: SomaIcon,
      linked: false,
      open: async () => {
        await systemApi.openSoma();
      },
    },
  ];
  const linkedAppsCount = connectedApps.filter(app => app.linked).length;

  function closeMenu() {
    if (attachmentMenu.current) attachmentMenu.current.open = false;
    setSubmenu("main");
  }

  useEffect(() => {
    function closeOutside(event: PointerEvent) {
      const menu = attachmentMenu.current;
      if (menu?.open && !menu.contains(event.target as Node)) {
        menu.open = false;
        setSubmenu("main");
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
    <Input ref={picker} type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden onChange={selectFiles} />
    <Input ref={filePicker} type="file" multiple hidden onChange={selectFiles} />
    <details ref={attachmentMenu} className={styles.attachments} data-debate={debate} onToggle={(event) => {
      if (!event.currentTarget.open) setSubmenu("main");
    }} onKeyDown={(event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        if (submenu !== "main") {
          setSubmenu("main");
          return;
        }
        event.currentTarget.open = false;
        event.currentTarget.querySelector("summary")?.focus();
      }
    }}>
      <summary aria-label={chatText.composerActions} title={chatText.composerActions}><Plus size={22} aria-hidden="true" /></summary>
      <div data-glass="overlay" className={styles.attachmentMenu}>
        {submenu === "main" ? <>
          <Button variant="ghost" type="button" disabled={disabled} onClick={() => {
            closeMenu();
            picker.current?.click();
          }}><ImagePlus size={18} aria-hidden="true" />{chatText.attachImage}</Button>
          <Button variant="ghost" type="button" disabled={disabled} onClick={() => {
            closeMenu();
            filePicker.current?.click();
          }}><FileUp size={18} aria-hidden="true" />{chatText.importFile}</Button>
          <Button variant="ghost" type="button" disabled={disabled} onClick={() => {
            closeMenu();
            onPickPdf();
          }}><FileText size={18} aria-hidden="true" />{chatText.pickPdf}</Button>
          <Button variant="ghost" type="button" disabled={disabled} onClick={() => {
            closeMenu();
            onPickModel();
          }}><Box size={18} aria-hidden="true" />{chatText.openModel}</Button>
          <Button variant="ghost" type="button" disabled={memoryDisabled} onClick={() => {
            closeMenu();
            attachmentMenu.current?.querySelector("summary")?.focus();
            onMemory();
          }}><FileEdit size={18} aria-hidden="true" />{chatText.memory}</Button>
          <Button variant="ghost" type="button" aria-haspopup="menu" onClick={() => setSubmenu("apps")}>
            <LayoutGrid size={18} aria-hidden="true" />
            {chatText.connectedApps}
            {linkedAppsCount > 0 && <span className={styles.menuBadge}>{linkedAppsCount}</span>}
            <ChevronRight size={16} aria-hidden="true" className={styles.menuTrailing} />
          </Button>
          <Button variant="ghost" type="button" aria-pressed={debate} disabled={debateDisabled} onClick={onDebate}>
            <Scale size={18} aria-hidden="true" />{cardText.debate}{debate && <Check size={16} aria-hidden="true" className={styles.debateCheck} />}
          </Button>
        </> : <>
          <Button variant="ghost" type="button" className={styles.submenuBack} onClick={() => setSubmenu("main")}>
            <ChevronLeft size={16} aria-hidden="true" />{chatText.connectedApps}
          </Button>
          <div className={styles.menuDivider} role="separator" />
          {connectedApps.map(app => {
            const AppIcon = app.icon;
            return <Button key={app.id} variant="ghost" type="button" aria-pressed={app.linked} onClick={() => {
              closeMenu();
              app.open().catch(error => notify(error instanceof Error ? error.message : chatText.requestError));
            }}>
              <AppIcon size={18} aria-hidden="true" />
              {app.name}
              {app.linked && <Check size={16} aria-hidden="true" className={styles.debateCheck} />}
            </Button>;
          })}
        </>}
      </div>
    </details>
  </>;
}

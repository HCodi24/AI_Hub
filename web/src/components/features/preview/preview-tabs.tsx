"use client";

import { Button } from "@/components/button/button";
import { useId, useRef, type KeyboardEvent, type ReactNode } from "react";
import { Box, FolderOpen, Globe, Plus, X } from "lucide-react";
import { CadFileIcon, cadFileKind } from "@/components/icons/cad-file-icon";
import { PdfIcon } from "@/components/icons/pdf-icon";
import { WordIcon } from "@/components/icons/word-icon";
import { previewText as t } from "@/text/preview";
import type { PreviewState } from "./preview-file-store";
import styles from "./preview-tabs.module.css";
import { projectsPath } from "../cad-editor/project-pane";
import { drawingName } from "./preview-file-store";

// The app's own mark, the same file the sidebar shows.
const appLogo = <img className={styles.tabIcon} src="/app/brand/mutis-logo.svg" width={16} height={16} alt="" />;

export function PreviewTabs({ files, active, setActive, closeFile, onOpenModel, onProject, trailing }: Pick<PreviewState, "files" | "active" | "setActive" | "closeFile"> & { onOpenModel: () => void; onProject: () => void; trailing?: ReactNode }) {
  const menuId = useId();
  const menu = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLElement | null)[]>([]);

  const tabIds: (string | null)[] = [null, ...files.map((f) => f.path)];
  const activeIndex = Math.max(0, tabIds.indexOf(active));

  const moveFocus = (index: number) => {
    const count = tabIds.length;
    if (count === 0) return;
    const next = (index + count) % count;
    setActive(tabIds[next]);
    const el = tabRefs.current[next];
    el?.focus();
    el?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  };

  const handleKeyDown = (index: number, path: string | null) => (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "ArrowRight") {
      event.preventDefault();
      moveFocus(index + 1);
      return;
    }
    if (event.key === "ArrowLeft") {
      event.preventDefault();
      moveFocus(index - 1);
      return;
    }
    if (event.key === "Home") {
      event.preventDefault();
      moveFocus(0);
      return;
    }
    if (event.key === "End") {
      event.preventDefault();
      moveFocus(tabIds.length - 1);
      return;
    }
    if (path !== null && event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      setActive(path);
    }
  };

  return (
    <div data-glass="preview-chrome" role="tablist" className={styles.tabs}>
      <div className={styles.strip}>
      <Button variant="plain"
        ref={(el) => { tabRefs.current[0] = el; }}
        type="button"
        role="tab"
        aria-selected={active === null}
        tabIndex={activeIndex === 0 ? 0 : -1}
        className={styles.tab}
        onClick={() => setActive(null)}
        onKeyDown={handleKeyDown(0, null)}
      >
        <Globe size={15} className={styles.tabIcon} aria-hidden="true" />
        <span className={styles.tabName}>{t.pageTab}</span>
      </Button>
      {files.map((file, i) => {
        const index = i + 1;
        const selected = active === file.path;
        const cad = cadFileKind(file.name);
        const label = file.project ? drawingName(file.project.current) : file.name;
        const fileIcon = file.project || file.path === projectsPath ? appLogo : file.assembly ? <FolderOpen size={16} className={styles.tabIcon} /> : cad
          ? <CadFileIcon kind={cad} size={16} className={styles.tabIcon} aria-hidden="true" />
          : /\.pdf$/i.test(file.name)
            ? <PdfIcon size={16} style={{ color: "#dc2626" }} className={styles.tabIcon} aria-hidden="true" />
            : /\.docx?$/i.test(file.name)
              ? <WordIcon size={16} style={{ color: "#2563eb" }} className={styles.tabIcon} aria-hidden="true" />
              : null;
        return (
          <div
            key={file.path}
            ref={(el) => { tabRefs.current[index] = el; }}
            role="tab"
            aria-selected={selected}
            tabIndex={activeIndex === index ? 0 : -1}
            title={file.project || file.path === projectsPath ? label : file.path}
            className={styles.tab}
            onClick={() => setActive(file.path)}
            onKeyDown={handleKeyDown(index, file.path)}
          >
            {fileIcon}
            <span className={styles.tabName}>{label}</span>
            <Button variant="plain"
              type="button"
              className={styles.tabClose}
              aria-label={t.closeFile}
              title={t.closeFile}
              onClick={(event) => {
                event.stopPropagation();
                closeFile(file.path);
              }}
            >
              <X size={14} aria-hidden="true" />
            </Button>
          </div>
        );
      })}
        <Button variant="plain"
          type="button"
          className={styles.openModelBtn}
          aria-label="Mở mô hình hoặc cụm STEP"
          title="Mở mô hình hoặc cụm STEP"
          popoverTarget={menuId}
          onClick={event => {
            const rect = event.currentTarget.getBoundingClientRect();
            if (menu.current) {
              menu.current.style.top = rect.bottom + 6 + "px";
              menu.current.style.left = Math.max(4, Math.min(rect.left, window.innerWidth - 232)) + "px";
            }
          }}
        >
          <Plus size={16} strokeWidth={1.75} aria-hidden="true" />
        </Button>
        <div id={menuId} ref={menu} popover="auto" className={styles.openMenu}>
          <Button variant="plain" type="button" onClick={() => { menu.current?.hidePopover(); onProject(); }}>
            {appLogo}MSCAD
          </Button>
          <Button variant="plain" type="button" onClick={() => { menu.current?.hidePopover(); onOpenModel(); }}>
            <Box size={16} />{t.model.openModel}
          </Button>
        </div>
      </div>
      {trailing && <div className={styles.trailing}>{trailing}</div>}
    </div>
  );
}

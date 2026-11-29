"use client";

import { useRef, type KeyboardEvent } from "react";
import { X } from "lucide-react";
import { previewText as t } from "@/text/preview";
import { usePreviewFileStore } from "./preview-file-store";
import styles from "./preview-tabs.module.css";

export function PreviewTabs() {
  const files = usePreviewFileStore((s) => s.files);
  const active = usePreviewFileStore((s) => s.active);
  const setActive = usePreviewFileStore((s) => s.setActive);
  const closeFile = usePreviewFileStore((s) => s.closeFile);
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
      <button
        ref={(el) => { tabRefs.current[0] = el; }}
        type="button"
        role="tab"
        aria-selected={active === null}
        tabIndex={activeIndex === 0 ? 0 : -1}
        className={`${styles.tab} ${styles.pageTab}`}
        onClick={() => setActive(null)}
        onKeyDown={handleKeyDown(0, null)}
      >
        <span className={styles.tabName}>{t.pageTab}</span>
      </button>
      {files.map((file, i) => {
        const index = i + 1;
        const selected = active === file.path;
        return (
          <div
            key={file.path}
            ref={(el) => { tabRefs.current[index] = el; }}
            role="tab"
            aria-selected={selected}
            tabIndex={activeIndex === index ? 0 : -1}
            title={file.path}
            className={styles.tab}
            onClick={() => setActive(file.path)}
            onKeyDown={handleKeyDown(index, file.path)}
          >
            <span className={styles.tabName}>{file.name}</span>
            <button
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
            </button>
          </div>
        );
      })}
    </div>
  );
}

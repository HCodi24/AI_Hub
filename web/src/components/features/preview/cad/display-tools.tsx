"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { MoreHorizontal } from "lucide-react";
import { IconButton } from "@/components/icon-button/icon-button";
import { previewText as t } from "@/text/preview";
import styles from "./model-pane.module.css";

export function DisplayTools({ mode, background, detail, measure, section, reload, cad }: {
  cad?: boolean;
  mode: ReactNode; background: ReactNode; detail: ReactNode; measure: ReactNode;
  section: ReactNode; reload: ReactNode;
}) {
  const space = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [width, setWidth] = useState(470);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      menu.current?.hidePopover();
      setWidth(entry.contentRect.width);
    });
    observer.observe(space.current!);
    return () => observer.disconnect();
  }, []);

  // Measure only the space left after the view controls have collapsed.
  const compact = cad || width < 470;
  const hideMode = width < 350;
  const hideDetail = width < 240;
  const hideSection = width < 180;
  const hideMeasure = width < 120;
  return <div className={styles.toolSpace} ref={space}>
    <div data-glass="preview-chrome" className={styles.pillGroup} role="group" aria-label={t.model.measure}>
      {!hideMode && mode}
      {!compact && background}
      {!hideMode && <span className={styles.divider} aria-hidden="true" />}
      {!hideDetail && detail}
      {!hideMeasure && measure}
      {!hideSection && section}
      {!hideMeasure && <span className={styles.divider} aria-hidden="true" />}
      {compact ? <IconButton className={styles.reloadBtn} aria-label={cad ? "Tùy chọn hiển thị" : "Thêm công cụ"} popoverTarget={menuId}
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (menu.current) {
            menu.current.style.top = rect.bottom + 6 + "px";
            menu.current.style.right = Math.max(4, Math.min(window.innerWidth - rect.right, window.innerWidth - 200)) + "px";
            menu.current.style.maxHeight = Math.max(0, window.innerHeight - rect.bottom - 10) + "px";
          }
        }}><MoreHorizontal size={16} /></IconButton> : reload}
    </div>
    {compact && <div id={menuId} ref={menu} popover="auto" className={styles.toolMenu}
      onClick={event => { if ((event.target as Element).closest("button")) menu.current?.hidePopover(); }}>
      {hideMode && mode}
      {background}
      {hideDetail && detail}
      {hideMeasure && measure}
      {hideSection && section}
      {reload}
    </div>}
  </div>;
}

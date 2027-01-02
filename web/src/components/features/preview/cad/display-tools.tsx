"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Settings } from "lucide-react";
import { Button } from "@/components/button/button";
import { previewText as t } from "@/text/preview";
import styles from "./model-pane.module.css";

export function DisplayTools({ mode, background, detail, cadSettings, measure, section, reload, cad }: {
  cad?: boolean;
  mode: ReactNode;
  background: ReactNode;
  detail: ReactNode;
  cadSettings?: ReactNode;
  measure: ReactNode;
  section: ReactNode;
  reload: ReactNode;
}) {
  const space = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [width, setWidth] = useState(470);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      menu.current?.hidePopover();
      setWidth(entry.contentRect.width);
    });
    observer.observe(space.current!);
    return () => observer.disconnect();
  }, []);

  // Keep direct action buttons outside and collapse them only when space gets very tight.
  const hideSection = width < (cad ? 120 : 190);
  const hideMeasure = width < (cad ? 76 : 110);
  const hasVisibleActions = !hideMeasure || (!hideSection && Boolean(section));
  const hasOverflowActions = hideMeasure || (hideSection && Boolean(section));
  const settingsLabel = cadSettings || cad ? "Cài đặt hiển thị & MSCAD" : "Cài đặt hiển thị";

  return <div className={styles.toolSpace} ref={space}>
    <div data-glass="preview-chrome" className={styles.pillGroup} role="group" aria-label={t.model.measure}>
      {!hideMeasure && measure}
      {!hideSection && section}
      {hasVisibleActions && <span className={styles.divider} aria-hidden="true" />}
      <Button
        variant="plain"
        type="button"
        className={`${styles.chipBtn} ${styles.reloadBtn} ${styles.settingsBtn}`}
        aria-label={settingsLabel}
        title={settingsLabel}
        aria-haspopup="dialog"
        aria-expanded={open}
        popoverTarget={menuId}
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (menu.current) {
            const menuWidth = Math.min(272, window.innerWidth - 12);
            menu.current.style.top = rect.bottom + 6 + "px";
            menu.current.style.right = Math.max(6, Math.min(window.innerWidth - rect.right, window.innerWidth - menuWidth - 6)) + "px";
            menu.current.style.maxHeight = Math.max(0, window.innerHeight - rect.bottom - 12) + "px";
          }
        }}
      >
        <Settings size={15} aria-hidden="true" />
      </Button>
    </div>
    <div
      id={menuId}
      ref={menu}
      popover="auto"
      className={styles.toolMenu}
      onToggle={event => setOpen((event as unknown as ToggleEvent).newState === "open")}
      onClick={event => { if ((event.target as Element).closest("button")) menu.current?.hidePopover(); }}
    >
      {hasOverflowActions && (
        <div className={styles.menuSection}>
          <div className={styles.menuHeading}>Thao tác</div>
          <div className={styles.menuActions}>
            {hideMeasure && measure}
            {hideSection && section}
          </div>
        </div>
      )}
      <div className={styles.menuSection}>
        <div className={styles.menuHeading}>Hiển thị</div>
        <div className={styles.settingRow}>
          <span className={styles.settingLabel}>Chế độ</span>
          {mode}
        </div>
        <div className={styles.settingRow}>
          <span className={styles.settingLabel}>Nền</span>
          {background}
        </div>
        {detail}
      </div>
      {cadSettings && (
        <div className={styles.menuSection}>
          <div className={styles.menuHeading}>MSCAD</div>
          {cadSettings}
        </div>
      )}
      <div className={styles.menuFooter}>{reload}</div>
    </div>
  </div>;
}

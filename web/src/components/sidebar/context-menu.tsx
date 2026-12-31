import { Button } from "@/components/button/button";
import { useEffect, useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import styles from "./context-menu.module.css";

export type ContextMenuItem = {
  id: string;
  label: string;
  icon: ReactNode;
  danger?: boolean;
  disabled?: boolean;
  onSelect: () => void;
};

type ContextMenuProps = {
  x: number;
  y: number;
  label: string;
  items: ContextMenuItem[];
  onClose: () => void;
};

const VIEWPORT_GAP = 8;

function enabledButtons(menu: HTMLDivElement) {
  return Array.from(menu.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:enabled'));
}

export function ContextMenu({ x, y, label, items, onClose }: ContextMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<HTMLElement | null>(null);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    menu.style.left = `${Math.max(VIEWPORT_GAP, Math.min(x, document.documentElement.clientWidth - menu.offsetWidth - VIEWPORT_GAP))}px`;
    menu.style.top = `${Math.max(VIEWPORT_GAP, Math.min(y, document.documentElement.clientHeight - menu.offsetHeight - VIEWPORT_GAP))}px`;
  }, [x, y, items]);

  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!menu) return;
    if (document.activeElement instanceof HTMLElement && !menu.contains(document.activeElement)) {
      previousFocus.current = document.activeElement;
    }
    (enabledButtons(menu)[0] ?? menu).focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    const onPointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !menuRef.current?.contains(event.target)) onClose();
    };
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
      if (previousFocus.current?.isConnected) previousFocus.current.focus({ preventScroll: true });
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onEscape, true);
    window.addEventListener("scroll", onClose, true);
    window.addEventListener("resize", onClose);
    window.addEventListener("blur", onClose);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onEscape, true);
      window.removeEventListener("scroll", onClose, true);
      window.removeEventListener("resize", onClose);
      window.removeEventListener("blur", onClose);
    };
  }, [onClose]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Tab") {
      onClose();
      return;
    }
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const buttons = enabledButtons(event.currentTarget);
    if (!buttons.length) return;
    const current = buttons.findIndex(button => button === document.activeElement);
    let next: number;
    switch (event.key) {
      case "Home": next = 0; break;
      case "End": next = buttons.length - 1; break;
      case "ArrowDown": next = (current + 1) % buttons.length; break;
      default: next = current <= 0 ? buttons.length - 1 : current - 1;
    }
    buttons[next].focus({ preventScroll: true });
  };

  if (typeof document === "undefined") return null;
  return createPortal(
    <div ref={menuRef} className={styles.menu} data-glass="overlay" role="menu" aria-label={label} tabIndex={-1}
      onKeyDown={onKeyDown} onContextMenu={event => event.preventDefault()}>
      {items.map(item => <Button variant="plain" key={item.id} className={styles.item} type="button" role="menuitem" tabIndex={-1}
        data-danger={item.danger || undefined} disabled={item.disabled} onClick={() => {
          item.onSelect();
          onClose();
        }}>
        <span className={styles.icon} aria-hidden="true">{item.icon}</span>
        <span className={styles.label}>{item.label}</span>
      </Button>)}
    </div>,
    document.body,
  );
}

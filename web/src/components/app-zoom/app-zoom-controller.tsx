import { Button } from "@/components/button/button";
import { useCallback, useEffect, useRef, useState } from "react";
import { Minus, Plus } from "lucide-react";
import {
  DEFAULT_APP_ZOOM,
  MAX_APP_ZOOM,
  MIN_APP_ZOOM,
  applyAppZoom,
  isDesktopZoomHost,
  loadSavedAppZoom,
  saveAppZoom,
  snapAppZoom,
  stepAppZoom,
} from "@/lib/app-zoom";
import { chatText } from "@/text/chat";
import styles from "./app-zoom-controller.module.css";

const WHEEL_STEP_THRESHOLD = 40;
const WHEEL_IDLE_RESET_MS = 180;
const HUD_HIDE_MS = 1800;
const HUD_LEAVE_HIDE_MS = 1000;

/**
 * Global desktop app zoom controller (`Ctrl + Wheel`, `Ctrl + +/-/0`).
 * Uses native WebView2 zoom in Tauri with automatic persistence and a brief percentage HUD.
 * Plain browser tabs keep their own native browser zoom untouched.
 */
export function AppZoomController() {
  const [zoom, setZoom] = useState(DEFAULT_APP_ZOOM);
  const [hudOpen, setHudOpen] = useState(false);

  const zoomRef = useRef(DEFAULT_APP_ZOOM);
  const hideTimerRef = useRef<number | undefined>(undefined);
  const hudPinnedRef = useRef(false);
  const wheelAccumRef = useRef(0);
  const wheelIdleTimerRef = useRef<number | undefined>(undefined);

  const clearHideTimer = useCallback(() => {
    if (hideTimerRef.current !== undefined) {
      window.clearTimeout(hideTimerRef.current);
      hideTimerRef.current = undefined;
    }
  }, []);

  const scheduleHudHide = useCallback((delayMs: number) => {
    clearHideTimer();
    if (hudPinnedRef.current) return;
    hideTimerRef.current = window.setTimeout(() => {
      hideTimerRef.current = undefined;
      setHudOpen(false);
    }, delayMs);
  }, [clearHideTimer]);

  const commitZoom = useCallback((nextRaw: number, showHud: boolean) => {
    const next = snapAppZoom(nextRaw);
    const changed = next !== zoomRef.current;
    zoomRef.current = next;
    if (changed) {
      setZoom(next);
      saveAppZoom(next);
      void applyAppZoom(next);
    }
    if (showHud) {
      setHudOpen(true);
      scheduleHudHide(HUD_HIDE_MS);
    }
  }, [scheduleHudHide]);

  useEffect(() => {
    if (!isDesktopZoomHost()) return;

    const saved = loadSavedAppZoom();
    zoomRef.current = saved;
    setZoom(saved);
    if (saved !== DEFAULT_APP_ZOOM) {
      void applyAppZoom(saved);
    }

    const resetWheelAccum = () => {
      wheelAccumRef.current = 0;
      if (wheelIdleTimerRef.current !== undefined) {
        window.clearTimeout(wheelIdleTimerRef.current);
        wheelIdleTimerRef.current = undefined;
      }
    };

    const onWheel = (event: WheelEvent) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey) return;
      if (event.deltaY === 0) return;

      event.preventDefault();
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 120 : 1;
      const deltaPx = event.deltaY * unit;

      // Standard mouse notch: step once immediately without skipping multiple levels.
      if (Math.abs(deltaPx) >= WHEEL_STEP_THRESHOLD) {
        resetWheelAccum();
        const direction: 1 | -1 = deltaPx < 0 ? 1 : -1;
        commitZoom(stepAppZoom(zoomRef.current, direction), true);
        return;
      }

      // Smooth trackpad pinch: accumulate small deltas and reset if direction reverses or pauses.
      if (wheelAccumRef.current !== 0 && Math.sign(wheelAccumRef.current) !== Math.sign(deltaPx)) {
        wheelAccumRef.current = 0;
      }
      wheelAccumRef.current += deltaPx;
      if (wheelIdleTimerRef.current !== undefined) window.clearTimeout(wheelIdleTimerRef.current);
      wheelIdleTimerRef.current = window.setTimeout(() => {
        wheelAccumRef.current = 0;
        wheelIdleTimerRef.current = undefined;
      }, WHEEL_IDLE_RESET_MS);

      if (Math.abs(wheelAccumRef.current) >= WHEEL_STEP_THRESHOLD) {
        const direction: 1 | -1 = wheelAccumRef.current < 0 ? 1 : -1;
        resetWheelAccum();
        commitZoom(stepAppZoom(zoomRef.current, direction), true);
      }
    };

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.altKey) return;

      const isZoomIn =
        event.key === "+"
        || event.key === "="
        || event.code === "Equal"
        || event.code === "NumpadAdd";
      if (isZoomIn) {
        event.preventDefault();
        commitZoom(stepAppZoom(zoomRef.current, 1), true);
        return;
      }

      const isZoomOut =
        event.key === "-"
        || event.key === "_"
        || event.code === "Minus"
        || event.code === "NumpadSubtract";
      if (isZoomOut) {
        event.preventDefault();
        commitZoom(stepAppZoom(zoomRef.current, -1), true);
        return;
      }

      const isReset =
        !event.shiftKey
        && (event.key === "0" || event.code === "Digit0" || event.code === "Numpad0");
      if (isReset) {
        event.preventDefault();
        commitZoom(DEFAULT_APP_ZOOM, true);
      }
    };

    window.addEventListener("wheel", onWheel, { passive: false });
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKeyDown);
      resetWheelAccum();
      clearHideTimer();
    };
  }, [clearHideTimer, commitZoom]);

  if (!hudOpen) return null;

  const t = chatText.appZoom;
  const percent = Math.round(zoom * 100);
  const canZoomOut = zoom > MIN_APP_ZOOM + 0.001;
  const canZoomIn = zoom < MAX_APP_ZOOM - 0.001;
  const isDefault = Math.abs(zoom - DEFAULT_APP_ZOOM) < 0.001;

  return (
    <div
      className={styles.hud}
      data-glass="tooltip"
      data-companion-dodge-only="true"
      role="status"
      aria-live="polite"
      aria-label={t.label}
      onPointerEnter={() => {
        hudPinnedRef.current = true;
        clearHideTimer();
      }}
      onPointerLeave={() => {
        hudPinnedRef.current = false;
        scheduleHudHide(HUD_LEAVE_HIDE_MS);
      }}
      onFocus={() => {
        hudPinnedRef.current = true;
        clearHideTimer();
      }}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
          hudPinnedRef.current = false;
          scheduleHudHide(HUD_LEAVE_HIDE_MS);
        }
      }}
    >
      <Button variant="plain"
        type="button"
        className={styles.iconBtn}
        aria-label={t.zoomOut}
        title={t.zoomOut}
        disabled={!canZoomOut}
        onClick={() => commitZoom(stepAppZoom(zoomRef.current, -1), true)}
      >
        <Minus size={14} aria-hidden="true" />
      </Button>
      <span className={styles.value}>{percent}%</span>
      <Button variant="plain"
        type="button"
        className={styles.iconBtn}
        aria-label={t.zoomIn}
        title={t.zoomIn}
        disabled={!canZoomIn}
        onClick={() => commitZoom(stepAppZoom(zoomRef.current, 1), true)}
      >
        <Plus size={14} aria-hidden="true" />
      </Button>
      {!isDefault && (
        <>
          <span className={styles.divider} aria-hidden="true" />
          <Button variant="plain"
            type="button"
            className={styles.resetBtn}
            title={t.resetTitle}
            onClick={() => commitZoom(DEFAULT_APP_ZOOM, true)}
          >
            {t.reset}
          </Button>
        </>
      )}
    </div>
  );
}

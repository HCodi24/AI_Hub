import { Button } from "@/components/button/button";
import { AlertCircle, CheckCircle2, Info, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FocusEvent } from "react";
import { create } from "zustand";
import { cardText as t } from "@/text/cards";
import styles from "./toast.module.css";

export type ToastTone = "success" | "error" | "info";

export type Notice = {
  text: string;
  action?: () => Promise<void>;
  actionLabel?: string;
  tone?: ToastTone;
  durationMs?: number;
};

type ToastItem = Notice & {
  id: number;
  tone: ToastTone;
  durationMs: number;
};

type NotifyOptions = ToastTone | Omit<Notice, "text">;

type ToastStore = {
  notice: Notice | null;
  items: ToastItem[];
  show: (notice: Notice) => number;
  dismiss: (id: number) => void;
  clear: () => void;
};

const MAX_STACK = 3;
const DEFAULT_DURATION_MS = 3500;
const EXTENDED_DURATION_MS = 6000;

let nextToastId = 1;

const ERROR_PATTERN =
  /(^|\s|[:(])(lỗi|thất bại|không thể|không gửi được|chưa gửi được|không sao chép|không tìm thấy|chưa tìm thấy|chưa cài|chưa chọn|hết thời gian|bị từ chối|failed|error|unable|cannot|invalid|timeout)/i;

const SUCCESS_PATTERN =
  /(^|:\s*)(đã\s+(commit|push|pull|chuyển|lưu|sao chép|tạo|khôi phục|cập nhật|cài|gỡ|hoàn tác|xóa|xoá|đóng|gắn|bật|tắt|đăng nhập|đăng xuất|tải|làm mới|đổi)|hoàn tất|thành công)/i;

function inferTone(text: string): ToastTone {
  const trimmed = text.trim();
  if (!trimmed) return "info";
  if (ERROR_PATTERN.test(trimmed)) return "error";
  if (SUCCESS_PATTERN.test(trimmed)) return "success";
  return "info";
}

function defaultDuration(tone: ToastTone, hasAction: boolean): number {
  return tone === "error" || hasAction ? EXTENDED_DURATION_MS : DEFAULT_DURATION_MS;
}

export const useToast = create<ToastStore>(set => ({
  notice: null,
  items: [],
  show: notice => {
    const id = nextToastId++;
    const tone = notice.tone ?? inferTone(notice.text);
    const durationMs = notice.durationMs ?? defaultDuration(tone, Boolean(notice.action));
    const item: ToastItem = { ...notice, id, tone, durationMs };
    set(state => {
      const withoutDuplicate = state.items.filter(existing => existing.text !== notice.text);
      const items = [item, ...withoutDuplicate].slice(0, MAX_STACK);
      return { items, notice: items[0] ?? null };
    });
    return id;
  },
  dismiss: id =>
    set(state => {
      const items = state.items.filter(item => item.id !== id);
      return { items, notice: items[0] ?? null };
    }),
  clear: () => set({ items: [], notice: null }),
}));

export function notify(text: string, options?: NotifyOptions) {
  if (!options) {
    useToast.getState().show({ text });
    return;
  }
  if (typeof options === "string") {
    useToast.getState().show({ text, tone: options });
    return;
  }
  useToast.getState().show({ text, ...options });
}

function ToneIcon({ tone }: { tone: ToastTone }) {
  if (tone === "success") return <CheckCircle2 size={16} aria-hidden="true" />;
  if (tone === "error") return <AlertCircle size={16} aria-hidden="true" />;
  return <Info size={16} aria-hidden="true" />;
}

type TimerEntry = {
  timeout: ReturnType<typeof setTimeout> | null;
  remaining: number;
  startedAt: number;
};

export function Toast() {
  const items = useToast(s => s.items);
  const dismiss = useToast(s => s.dismiss);
  const [paused, setPaused] = useState(false);

  const timersRef = useRef<Map<number, TimerEntry>>(new Map());
  const pausedRef = useRef(false);
  pausedRef.current = paused;

  const clearTimer = useCallback((id: number) => {
    const entry = timersRef.current.get(id);
    if (entry?.timeout) clearTimeout(entry.timeout);
    timersRef.current.delete(id);
  }, []);

  const scheduleTimer = useCallback((id: number, ms: number) => {
    const existing = timersRef.current.get(id);
    if (existing?.timeout) clearTimeout(existing.timeout);
    const timeout = setTimeout(() => {
      timersRef.current.delete(id);
      useToast.getState().dismiss(id);
    }, ms);
    timersRef.current.set(id, { timeout, remaining: ms, startedAt: Date.now() });
  }, []);

  // Sync timers with active items; reset paused state once all toasts clear.
  useEffect(() => {
    const activeIds = new Set(items.map(item => item.id));
    for (const id of Array.from(timersRef.current.keys())) {
      if (!activeIds.has(id)) clearTimer(id);
    }

    if (items.length === 0) {
      setPaused(false);
      return;
    }

    for (const item of items) {
      if (timersRef.current.has(item.id)) continue;
      if (pausedRef.current) {
        timersRef.current.set(item.id, {
          timeout: null,
          remaining: item.durationMs,
          startedAt: Date.now(),
        });
      } else {
        scheduleTimer(item.id, item.durationMs);
      }
    }
  }, [items, clearTimer, scheduleTimer]);

  // Clean up all timers on unmount.
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      timers.forEach(entry => {
        if (entry.timeout) clearTimeout(entry.timeout);
      });
      timers.clear();
    };
  }, []);

  const handlePause = useCallback(() => {
    if (pausedRef.current) return;
    setPaused(true);
    const now = Date.now();
    timersRef.current.forEach((entry, id) => {
      if (entry.timeout) clearTimeout(entry.timeout);
      const elapsed = now - entry.startedAt;
      timersRef.current.set(id, {
        timeout: null,
        remaining: Math.max(400, entry.remaining - elapsed),
        startedAt: now,
      });
    });
  }, []);

  const handleResume = useCallback(() => {
    if (!pausedRef.current) return;
    setPaused(false);
    timersRef.current.forEach((entry, id) => {
      scheduleTimer(id, entry.remaining);
    });
  }, [scheduleTimer]);

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
        handleResume();
      }
    },
    [handleResume],
  );

  if (items.length === 0) return null;

  const isStacked = items.length > 1;

  return (
    <div className={styles.viewport} aria-live="polite" aria-relevant="additions text">
      <div
        className={styles.stack}
        data-stacked={isStacked ? "true" : "false"}
        data-expanded={paused ? "true" : "false"}
        onMouseEnter={handlePause}
        onMouseLeave={handleResume}
        onFocus={handlePause}
        onBlur={handleBlur}
      >
        {items.map((item, idx) => (
          <aside
            key={item.id}
            data-glass="overlay"
            data-companion-dodge-only="true"
            data-tone={item.tone}
            data-front={idx === 0 ? "true" : "false"}
            className={styles.toast}
            role={item.tone === "error" ? "alert" : "status"}
            style={{ ["--index" as string]: idx }}
          >
            <span className={styles.icon} data-tone={item.tone}>
              <ToneIcon tone={item.tone} />
            </span>
            <span className={styles.message}>{item.text}</span>
            <div className={styles.actions}>
              {item.action && (
                <Button variant="plain"
                  type="button"
                  className={styles.actionBtn}
                  onClick={() => {
                    const run = item.action;
                    clearTimer(item.id);
                    dismiss(item.id);
                    void run?.().catch(e => notify(e instanceof Error ? e.message : String(e), "error"));
                  }}
                >
                  {item.actionLabel ?? t.undo}
                </Button>
              )}
              <Button variant="plain"
                type="button"
                className={styles.closeBtn}
                aria-label={t.close}
                onClick={() => {
                  clearTimer(item.id);
                  dismiss(item.id);
                }}
              >
                <X size={14} aria-hidden="true" />
              </Button>
            </div>
          </aside>
        ))}
      </div>
    </div>
  );
}

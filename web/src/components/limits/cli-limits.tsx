import { useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { z } from "zod";
import { http, parseResponse } from "@/lib/http";
import { antigravityQuotaGroup } from "@/lib/antigravity-models";
import { usePopupFit } from "@/lib/use-popup-fit";
import type { TooltipRow } from "@/components/tooltip/tooltip-layer";
import { chatText as t } from "@/text/chat";
import limitStyles from "./cli-limits.module.css";

const LimitsSchema = z.object({
  updated_at: z.number().nullable(),
  windows: z.array(z.object({ label: z.string(), used_percent: z.number().min(0).max(100).nullable(), status: z.string(), resets_at: z.number().nullable() })),
});

function windowSpan(label: string): "5h" | "Weekly" | null {
  const mapped = t.limitWindowLabels[label as keyof typeof t.limitWindowLabels];
  if (mapped === "5h" || mapped === "Weekly") return mapped;
  const tail = label.split("·").pop()?.trim().toLowerCase() ?? "";
  if (tail === "five hour" || tail === "5h") return "5h";
  if (tail === "weekly" || tail === "7d") return "Weekly";
  return null;
}

export function CliLimits({ providerId, name, kind, selectedModel }: { providerId: string; name: string; kind: string; selectedModel?: string }) {
  const popup = useRef<HTMLDetailsElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [span, setSpan] = useState<"5h" | "Weekly">("5h");
  const query = useQuery({
    queryKey: ["cli-limits", providerId],
    queryFn: async ({ signal }) => parseResponse(LimitsSchema, await http.get(`/providers/${encodeURIComponent(providerId)}/limits`, signal)),
    refetchInterval: 15000,
    retry: false,
  });
  useEffect(() => {
    function close(event: PointerEvent | KeyboardEvent) {
      if (!popup.current?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.preventDefault();
        popup.current.querySelector("summary")?.focus();
      } else if (event.target instanceof Node && popup.current.contains(event.target)) return;
      popup.current.open = false;
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);
  usePopupFit(popup, panel, setOpen);
  const now = Date.now() / 1000;
  const fresh = !query.isError && query.data?.updated_at != null && now - query.data.updated_at < 900;
  const stale = query.data != null && (query.data.updated_at == null || now - query.data.updated_at >= 900);
  const windows = (query.data?.windows ?? []).filter(
    ({ label, used_percent }) => !(label === "extra_usage" && Math.round(used_percent ?? 0) < 1),
  );
  const current = windows.filter(w => w.resets_at == null || w.resets_at > now);
  const quotaGroup = kind === "antigravity_cli" ? antigravityQuotaGroup(selectedModel) : null;
  const groupPrefix = quotaGroup ? `${quotaGroup.toLowerCase()} ·` : null;
  const hasGroup = groupPrefix != null && windows.some(w => w.label.toLowerCase().startsWith(groupPrefix));
  const ringWindows = hasGroup && groupPrefix
    ? current.filter(w => w.label.toLowerCase().startsWith(groupPrefix))
    : current;
  const percent = ringWindows.reduce<number | null>((max, w) => w.used_percent == null ? max : Math.max(max ?? 0, w.used_percent), null);
  const rejected = ringWindows.some(w => w.status === "rejected");
  const warning = percent == null ? ringWindows.some(w => w.status === "allowed_warning") : percent >= 70;
  const state = rejected || (percent != null && percent >= 90) ? "limit"
    : warning ? "warning" : percent === 0 ? "unused" : percent != null ? "normal" : "unknown";
  const statusLabel = rejected ? t.limitReached : percent != null ? t.limitUsed(Math.round(percent)) : warning ? t.limitWarning : t.limitUnknown;
  const providerName = kind === "codex_cli" ? "Codex"
    : kind === "claude_cli" ? "Claude"
    : kind === "antigravity_cli" ? "Antigravity" : name;
  const limitTitle = quotaGroup ? `Hạn mức ${providerName} · ${quotaGroup}` : `Hạn mức ${providerName}`;
  const summaryLabel = `${limitTitle}: ${statusLabel}`;
  // Codex, Claude, and single-group Antigravity hover text covers one window (right-click switches); the ring still shows the fullest one in that group.
  const hasSpans = kind === "codex_cli" || kind === "claude_cli" || (kind === "antigravity_cli" && hasGroup);
  const shown = ringWindows.find(w => windowSpan(w.label) === span);
  const progressPercent = shown?.used_percent ?? null;
  const hoverText = !hasSpans || rejected ? statusLabel
    : `${span}: ${progressPercent != null ? t.limitUsed(Math.round(progressPercent)) : shown?.status === "allowed_warning" ? t.limitWarning : t.limitUnknown}`;
  const tooltipRows: TooltipRow[] | null = !open && hasSpans && !rejected && progressPercent != null
    ? [{
        label: span,
        stats: [{ text: `${Math.round(progressPercent)}%`, tone: "mono" }],
        progress: progressPercent,
      }]
    : null;
  const tooltipRowsJson = tooltipRows ? JSON.stringify(tooltipRows) : undefined;
  const updatedTime = query.data?.updated_at == null ? null : new Date(query.data.updated_at * 1000).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return <details ref={popup} className={limitStyles.limits} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary onContextMenu={hasSpans ? event => { event.preventDefault(); setSpan(value => value === "5h" ? "Weekly" : "5h"); } : undefined} aria-label={summaryLabel} title={open ? undefined : hoverText} data-tooltip-title={open ? undefined : limitTitle} data-tooltip-rows={tooltipRowsJson} data-tooltip-live={hasSpans ? "true" : undefined} data-tooltip-disabled={open ? "true" : undefined}>
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" className={limitStyles.limitRing} data-state={state} data-stale={stale ? "true" : undefined}>
        <circle cx="12" cy="12" r="9" className={limitStyles.limitTrack} />
        {(percent != null || rejected) && <circle cx="12" cy="12" r="9" pathLength="100" strokeDasharray={`${rejected ? 100 : percent} 100`} className={limitStyles.limitProgress} />}
        {state === "unknown" && <text x="12" y="16" textAnchor="middle">?</text>}
        {warning && percent == null && !rejected && <text x="12" y="16" textAnchor="middle">!</text>}
      </svg>
    </summary>
    <div ref={panel} data-glass="overlay" className={limitStyles.panel} role="region" aria-label={`${t.limits} · ${name}`}>
      <p className={limitStyles.title}>{name}</p>
      {query.isPending && <p className={limitStyles.note}>{t.loading}</p>}
      {query.isError && <p className={limitStyles.note}>{t.limitError}</p>}
      {windows.map((window, index) => <div key={`${window.label}-${index}`} className={limitStyles.window}>
        <div className={limitStyles.heading}>
          <span className={limitStyles.label}>{t.limitWindowLabels[window.label as keyof typeof t.limitWindowLabels] || window.label}</span>
          {window.resets_at != null && <time className={limitStyles.reset} dateTime={new Date(window.resets_at * 1000).toISOString()} title={new Date(window.resets_at * 1000).toLocaleString()}>
            {t.limitReset} {new Date(window.resets_at * 1000).toLocaleString(undefined, { weekday: "short", hour: "2-digit", minute: "2-digit" })}
          </time>}
          <span className={limitStyles.percent}>{window.used_percent == null ? window.status === "rejected" ? t.limitReached : window.status === "allowed_warning" ? t.limitWarning : "—" : `${Math.round(window.used_percent)}%`}</span>
        </div>
        <div className={limitStyles.track} role="progressbar" aria-label={window.label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={window.used_percent ?? undefined}
          aria-valuetext={window.used_percent == null ? t.limitUnknown : t.limitUsed(Math.round(window.used_percent))}>
          {window.used_percent != null && <span style={{ width: `${window.used_percent}%` }} />}
        </div>
      </div>)}
      {windows.length > 0 && !fresh && !query.isError && <p className={limitStyles.note}>{t.limitStale}{t.limitUpdated(updatedTime)}</p>}
      {!windows.length && !query.isPending && !query.isError && <p className={limitStyles.note}>{t.limitHint}</p>}
    </div>
  </details>;
}

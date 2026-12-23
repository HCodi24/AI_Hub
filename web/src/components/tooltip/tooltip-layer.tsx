import { useEffect, useRef } from "react";
import { getCssZoomFactor } from "@/lib/app-zoom";
import styles from "./tooltip.module.css";

const DELAY = 300;
const GUTTER = 8;

export type TooltipStat = {
  text: string;
  tone?: "accent" | "mono" | "muted" | "warning" | "danger";
  dot?: "running" | "failure";
};

export type TooltipRow = {
  label: string;
  badge?: string;
  dot?: "running" | "failure";
  stats?: ReadonlyArray<TooltipStat>;
  muted?: boolean;
  progress?: number;
};

function validProgress(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 100
    ? value
    : undefined;
}

function parseTooltipRows(raw: string | null): TooltipRow[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const rows: TooltipRow[] = [];
    for (const item of parsed) {
      if (!item || typeof item !== "object") continue;
      const record = item as Record<string, unknown>;
      if (typeof record.label !== "string" || !record.label.trim()) continue;
      const stats: TooltipStat[] = [];
      if (Array.isArray(record.stats)) {
        for (const stat of record.stats) {
          if (!stat || typeof stat !== "object") continue;
          const s = stat as Record<string, unknown>;
          if (typeof s.text !== "string" || !s.text) continue;
          const tone = s.tone === "accent" || s.tone === "mono" || s.tone === "muted" || s.tone === "warning" || s.tone === "danger"
            ? s.tone
            : undefined;
          const dot = s.dot === "running" || s.dot === "failure" ? s.dot : undefined;
          stats.push({ text: s.text, tone, dot });
        }
      }
      rows.push({
        label: record.label,
        badge: typeof record.badge === "string" && record.badge ? record.badge : undefined,
        dot: record.dot === "running" || record.dot === "failure" ? record.dot : undefined,
        stats: stats.length ? stats : undefined,
        muted: record.muted === true,
        progress: validProgress(record.progress),
      });
    }
    return rows.length ? rows : null;
  } catch {
    return null;
  }
}

function renderRows(list: HTMLUListElement, rows: TooltipRow[]) {
  list.replaceChildren();
  for (const row of rows) {
    const li = document.createElement("li");
    if (row.muted) {
      li.className = styles.moreRow;
      li.textContent = row.label;
      list.appendChild(li);
      continue;
    }

    li.className = styles.row;

    const lead = document.createElement("span");
    lead.className = styles.rowLead;

    const label = document.createElement("span");
    label.className = styles.rowLabel;
    label.textContent = row.label;
    lead.appendChild(label);

    if (row.badge) {
      const badge = document.createElement("span");
      badge.className = styles.rowBadge;
      badge.textContent = row.badge;
      lead.appendChild(badge);
    }

    if (row.dot) {
      const dot = document.createElement("span");
      dot.className = styles.dot;
      dot.dataset.tone = row.dot;
      dot.setAttribute("aria-hidden", "true");
      lead.appendChild(dot);
    }

    li.appendChild(lead);

    if (row.stats && row.stats.length > 0) {
      const statsWrap = document.createElement("span");
      statsWrap.className = styles.rowStats;
      row.stats.forEach((stat, index) => {
        if (index > 0) {
          const sep = document.createElement("span");
          sep.className = styles.statSep;
          sep.textContent = "·";
          sep.setAttribute("aria-hidden", "true");
          statsWrap.appendChild(sep);
        }
        const span = document.createElement("span");
        span.className = styles.stat;
        if (stat.tone) span.dataset.tone = stat.tone;
        if (stat.dot) {
          const dot = document.createElement("span");
          dot.className = styles.dot;
          dot.dataset.tone = stat.dot;
          dot.setAttribute("aria-hidden", "true");
          span.appendChild(dot);
        }
        span.appendChild(document.createTextNode(stat.text));
        statsWrap.appendChild(span);
      });
      li.appendChild(statsWrap);
    }

    const progress = validProgress(row.progress);
    if (progress !== undefined) {
      const track = document.createElement("span");
      track.className = styles.rowProgress;
      track.setAttribute("aria-hidden", "true");
      const fill = document.createElement("span");
      fill.className = styles.rowProgressFill;
      fill.style.width = `${progress}%`;
      track.appendChild(fill);
      li.appendChild(track);
    }

    list.appendChild(li);
  }
}

export function TooltipLayer() {
  const tooltipRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLSpanElement>(null);
  const metaRef = useRef<HTMLSpanElement>(null);
  const textRef = useRef<HTMLSpanElement>(null);
  const rowsRef = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const tooltip = tooltipRef.current;
    const header = headerRef.current;
    const heading = headingRef.current;
    const meta = metaRef.current;
    const body = textRef.current;
    const rowsList = rowsRef.current;
    if (!tooltip || !header || !heading || !meta || !body || !rowsList || typeof tooltip.showPopover !== "function") return;

    let active: { element: Element; text: string; addedLabel: boolean } | undefined;
    let timer: number | undefined;
    const isDisabled = (element: Element) => element.hasAttribute("data-tooltip-disabled");
    const observer = new MutationObserver(records => {
      if (!active) return;
      const { element } = active;
      if (!element.isConnected || isDisabled(element)) { hide(); return; }
      // A live anchor changes its content while hovered: take the new text and redraw in place.
      if (!element.hasAttribute("data-tooltip-live") || !records.some(record => record.target === element
        && (record.attributeName === "data-tooltip-rows" || (record.attributeName === "title" && element.hasAttribute("title"))))) return;
      const text = element.getAttribute("title");
      if (text) {
        active.text = text;
        element.setAttribute("data-tooltip-text", text);
        element.removeAttribute("title");
      }
      if (timer === undefined) show();
    });

    const clearTimer = () => {
      window.clearTimeout(timer);
      timer = undefined;
    };

    const hide = () => {
      clearTimer();
      observer.disconnect();
      if (active) {
        const { element, text, addedLabel } = active;
        if (!isDisabled(element) && !element.hasAttribute("title")) element.setAttribute("title", text);
        if (addedLabel && element.getAttribute("aria-label") === text) element.removeAttribute("aria-label");
        element.removeAttribute("data-tooltip-text");
        active = undefined;
      }
      delete tooltip.dataset.positioned;
      delete tooltip.dataset.rich;
      delete tooltip.dataset.hasRows;
      rowsList.replaceChildren();
      if (tooltip.matches(":popover-open")) tooltip.hidePopover();
    };

    const show = () => {
      clearTimer();
      if (!active || !active.element.isConnected || isDisabled(active.element)) {
        hide();
        return;
      }
      const { element, text } = active;
      const title = element.getAttribute("data-tooltip-title")?.trim() ?? "";
      const metaText = element.getAttribute("data-tooltip-meta")?.trim() ?? "";
      const metaMono = element.getAttribute("data-tooltip-meta-mono") === "true";
      const rows = parseTooltipRows(element.getAttribute("data-tooltip-rows"));
      const rich = Boolean(rows || metaText);

      if (rich) tooltip.dataset.rich = "true";
      else delete tooltip.dataset.rich;

      if (rows) tooltip.dataset.hasRows = "true";
      else delete tooltip.dataset.hasRows;

      header.hidden = !title && !metaText;
      heading.hidden = !title;
      heading.textContent = title;
      meta.hidden = !metaText;
      meta.textContent = metaText;
      if (metaMono) meta.dataset.mono = "true";
      else delete meta.dataset.mono;

      if (rows) {
        body.hidden = true;
        body.textContent = "";
        rowsList.hidden = false;
        renderRows(rowsList, rows);
      } else if (rich) {
        rowsList.hidden = true;
        rowsList.replaceChildren();
        body.hidden = true;
        body.textContent = "";
      } else {
        rowsList.hidden = true;
        rowsList.replaceChildren();
        body.hidden = !text;
        body.textContent = text;
      }

      try {
        if (!tooltip.matches(":popover-open")) tooltip.showPopover();
      } catch {
        hide();
        return;
      }
      if (!tooltip.matches(":popover-open")) {
        hide();
        return;
      }

      const cssZoom = getCssZoomFactor();
      const viewportWidth = document.documentElement.clientWidth;
      tooltip.style.setProperty("--tooltip-available-width", `${Math.max(0, viewportWidth - 2 * GUTTER)}px`);
      const rect = element.getBoundingClientRect();
      const { width, height } = tooltip.getBoundingClientRect();
      const scaledRight = rect.right / cssZoom;
      const scaledTop = rect.top / cssZoom;
      const scaledBottom = rect.bottom / cssZoom;
      const scaledWidth = width / cssZoom;
      const scaledHeight = height / cssZoom;
      const left = Math.max(GUTTER, Math.min(scaledRight - scaledWidth, viewportWidth - scaledWidth - GUTTER));
      const top = scaledTop >= scaledHeight + 2 * GUTTER ? scaledTop - scaledHeight - GUTTER : scaledBottom + GUTTER;
      tooltip.style.left = `${left}px`;
      tooltip.style.top = `${top}px`;
      tooltip.dataset.positioned = "true";
    };

    const findAnchor = (target: EventTarget | null) => {
      if (!(target instanceof Element) || target.matches("iframe")) return null;
      const titled = target.closest("[title]:not([data-tooltip-disabled])");
      // A stashed title still takes precedence over titles on its ancestors.
      if (active && !isDisabled(active.element) && active.element.contains(target) && (!titled || !active.element.contains(titled))) return active.element;
      return titled;
    };

    const start = (element: Element, immediate: boolean) => {
      if (isDisabled(element)) {
        if (active?.element === element) hide();
        return;
      }
      if (active?.element === element) {
        if (immediate && timer !== undefined) show();
        return;
      }
      const text = element.getAttribute("title");
      if (!text?.trim() || element.matches("iframe")) return;

      hide();
      const addedLabel = !element.hasAttribute("aria-label");
      active = { element, text, addedLabel };
      element.setAttribute("data-tooltip-text", text);
      element.removeAttribute("title");
      if (addedLabel) element.setAttribute("aria-label", text);
      observer.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-tooltip-disabled", "data-tooltip-rows", "title"] });
      if (immediate) show();
      else timer = window.setTimeout(show, DELAY);
    };

    const onPointerOver = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
      const element = findAnchor(event.target);
      if (element) start(element, false);
    };
    const onPointerOut = (event: PointerEvent) => {
      if (event.pointerType !== "mouse" && event.pointerType !== "pen") return;
      const element = active?.element;
      if (element && event.target instanceof Node && element.contains(event.target)
        && !(event.relatedTarget instanceof Node && element.contains(event.relatedTarget))) hide();
    };
    const onFocusIn = (event: FocusEvent) => {
      const element = findAnchor(event.target);
      if (element?.matches(":focus-visible")) start(element, true);
    };
    const onFocusOut = (event: FocusEvent) => {
      if (event.target === active?.element) hide();
    };
    // Right-clicking a live anchor switches its content, so its tooltip stays open.
    const onPointerDown = (event: PointerEvent) => {
      if (event.button === 2 && event.target instanceof Node && active?.element.hasAttribute("data-tooltip-live")
        && active.element.contains(event.target)) return;
      hide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };

    document.addEventListener("pointerover", onPointerOver, true);
    document.addEventListener("pointerout", onPointerOut, true);
    document.addEventListener("focusin", onFocusIn, true);
    document.addEventListener("focusout", onFocusOut, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    return () => {
      document.removeEventListener("pointerover", onPointerOver, true);
      document.removeEventListener("pointerout", onPointerOut, true);
      document.removeEventListener("focusin", onFocusIn, true);
      document.removeEventListener("focusout", onFocusOut, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      hide();
    };
  }, []);

  return (
    <div ref={tooltipRef} data-glass="tooltip" popover="manual" aria-hidden="true" className={styles.tooltip}>
      <div ref={headerRef} className={styles.header} hidden>
        <span ref={headingRef} className={styles.title} hidden />
        <span ref={metaRef} className={styles.meta} hidden />
      </div>
      <span ref={textRef} className={styles.body} />
      <ul ref={rowsRef} className={styles.rows} hidden />
    </div>
  );
}

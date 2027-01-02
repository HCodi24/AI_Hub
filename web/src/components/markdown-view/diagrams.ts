import styles from "./markdown-view.module.css";
import {
  closedFencedBlocks,
  createPendingCard,
  createSharedSpinner,
  createVisualCardShell,
  saveVisualFile,
} from "./visuals";

let renders = 0;
/** mermaid keeps one global config, so diagrams are drawn one after another. */
let queue: Promise<unknown> = Promise.resolve();
const readyDiagrams = new Map<string, string>();

function isDark() {
  const theme = document.documentElement.dataset.theme;
  return theme === "dark" || (theme !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

function cacheKey(code: string, dark: boolean) {
  return `${dark ? "dark" : "light"}\0${code}`;
}

function rememberDiagram(key: string, svg: string) {
  if (readyDiagrams.size >= 12 && !readyDiagrams.has(key)) {
    const oldest = readyDiagrams.keys().next().value;
    if (oldest !== undefined) readyDiagrams.delete(oldest);
  }
  readyDiagrams.set(key, svg);
}

/** Flowchart colors by role: where the flow starts, what happens on the way, where it ends. */
const ROLES = { start: "#3b82f6", step: "#8b5cf6", end: "#10b981" };

/** `part` of `color` over `base`, both as #rrggbb (mermaid and SVG both take that). */
const mix = (color: string, base: string, part: number) => "#" + [1, 3, 5].map(at =>
  Math.round(parseInt(color.slice(at, at + 2), 16) * part + parseInt(base.slice(at, at + 2), 16) * (1 - part)).toString(16).padStart(2, "0")).join("");

function paintRoles(svg: string, surface: string, dark: boolean) {
  const box = document.createElement("div");
  box.innerHTML = svg;
  const edges = [...box.querySelectorAll('[data-ast^="e:"]')].map(edge => edge.getAttribute("data-ast")!.slice(2).split(">"));
  for (const node of box.querySelectorAll("g.node")) {
    const id = node.getAttribute("data-id");
    const color = !edges.some(([, to]) => to === id) ? ROLES.start : !edges.some(([from]) => from === id) ? ROLES.end : ROLES.step;
    for (const shape of node.querySelectorAll<SVGElement>(":scope > rect, :scope > polygon, :scope > path, :scope > circle")) {
      if (shape.tagName === "rect") {
        shape.setAttribute("rx", "12");
        shape.setAttribute("ry", "12");
      }
      shape.style.cssText = `fill:${mix(color, surface, dark ? 0.22 : 0.1)};stroke:${mix(color, surface, 0.65)};stroke-width:1.5px`;
    }
  }
  return box.innerHTML;
}

async function draw(code: string, dark: boolean): Promise<string | null> {
  const { default: mermaid } = await import("mermaid");
  // Only flowcharts get the compact colored look; other diagrams keep mermaid's own theme.
  const flow = /^\s*(flowchart|graph)\b/m.test(code);
  const surface = dark ? "#171717" : "#ffffff", text = dark ? "#f4f4f5" : "#18181b", line = dark ? "#71717a" : "#a1a1aa";
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true,
    ...(flow ? {
      theme: "base",
      themeVariables: { darkMode: dark, fontSize: "13px", fontFamily: getComputedStyle(document.body).fontFamily,
        background: surface, primaryColor: surface, primaryBorderColor: line, primaryTextColor: text, lineColor: line, textColor: text },
      flowchart: { nodeSpacing: 16, rankSpacing: 32, padding: 10, wrappingWidth: 160 },
    } : { theme: dark ? "dark" : "default" }) });
  if (!await mermaid.parse(code, { suppressErrors: true })) return null;
  const { svg } = await mermaid.render(`mutis-diagram-${++renders}`, code);
  return flow ? paintRoles(svg, surface, dark) : svg;
}

function serializeDiagramSvg(container: HTMLElement): { dataUrl: string; width: number; height: number } | null {
  const svg = container.querySelector("svg");
  if (!svg) return null;
  const clone = svg.cloneNode(true) as SVGSVGElement;
  clone.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  const viewBox = (clone.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
  const rect = svg.getBoundingClientRect();
  const width = Math.max(1, Math.round((viewBox.length === 4 && Number.isFinite(viewBox[2]) && viewBox[2] > 0) ? viewBox[2] : (rect.width || 800)));
  const height = Math.max(1, Math.round((viewBox.length === 4 && Number.isFinite(viewBox[3]) && viewBox[3] > 0) ? viewBox[3] : (rect.height || 600)));
  clone.setAttribute("width", String(width));
  clone.setAttribute("height", String(height));
  const serialized = new XMLSerializer().serializeToString(clone);
  return {
    dataUrl: "data:image/svg+xml;charset=utf-8," + encodeURIComponent(serialized),
    width,
    height,
  };
}

function downloadDiagramPng(container: HTMLElement) {
  const info = serializeDiagramSvg(container);
  if (!info) return;
  const img = new Image();
  img.onload = () => {
    const scale = 2;
    const canvas = document.createElement("canvas");
    canvas.width = Math.min(4096, Math.round(info.width * scale));
    canvas.height = Math.min(4096, Math.round(info.height * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.fillStyle = isDark() ? "#171717" : "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    try {
      canvas.toBlob((blob) => {
        if (!blob) return;
        const url = URL.createObjectURL(blob);
        saveVisualFile(url, "so-do.png");
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      });
    } catch {
      saveVisualFile(info.dataUrl, "so-do.svg");
    }
  };
  img.src = info.dataUrl;
}

export function closedDiagramBlocks(source: string): boolean[] {
  return closedFencedBlocks(source, "mermaid");
}

/**
 * Draws every ```mermaid block with the same collapsible card, menu, loading state, and streaming behavior as Mutis-visual.
 * mermaid is only downloaded when there is a closed block. Returns the cleanup.
 */
export function renderDiagrams(root: HTMLElement, options?: { streaming?: boolean; closedBlocks?: boolean[] }): (() => void) | undefined {
  const blocks = [...root.querySelectorAll<HTMLElement>("pre > code.language-mermaid")];
  if (!blocks.length) return;
  let stopped = false;
  const cleanups: Array<() => void> = [];
  type Entry = {
    code: string;
    host: HTMLDivElement;
    source: HTMLDivElement;
    png: HTMLButtonElement;
    svgBtn: HTMLButtonElement;
    card: HTMLDetailsElement;
  };
  const entries: Entry[] = [];
  let diagramIndex = 0;

  for (const codeEl of blocks) {
    const pre = codeEl.parentElement;
    if (!pre) continue;
    const header = pre.previousElementSibling;
    const isClosed = !options?.streaming || (options.closedBlocks?.[diagramIndex] ?? true);
    diagramIndex++;

    if (!isClosed) {
      pre.before(createPendingCard("Mermaid", "Đang vẽ sơ đồ…"));
      if (header?.classList.contains(styles.codeHeader)) header.remove();
      pre.remove();
      continue;
    }

    const raw = codeEl.textContent?.trim() || "";
    const shell = createVisualCardShell("Mermaid", "Tùy chọn sơ đồ");
    cleanups.push(shell.cleanup);
    const { card, body, source } = shell;

    const host = document.createElement("div");
    host.className = styles.visualDiagram;

    const png = shell.addMenuItem("download", "Tải PNG", () => {
      downloadDiagramPng(host);
    }, true);
    const svgBtn = shell.addMenuItem("download", "Tải SVG", () => {
      const info = serializeDiagramSvg(host);
      if (info) saveVisualFile(info.dataUrl, "so-do.svg");
    }, true);

    body.append(host);
    pre.before(card);
    source.append(...(header?.classList.contains(styles.codeHeader) ? [header] : []), pre);
    entries.push({ code: raw, host, source, png, svgBtn, card });
  }

  if (!entries.length) {
    return () => {
      stopped = true;
      for (const cleanup of cleanups) cleanup();
    };
  }

  const showLoading = (host: HTMLDivElement) => {
    const wrap = document.createElement("div");
    wrap.className = styles.visualDiagramLoading;
    wrap.setAttribute("role", "status");
    wrap.setAttribute("aria-live", "polite");
    const text = document.createElement("span");
    text.textContent = "Đang vẽ sơ đồ…";
    wrap.append(createSharedSpinner(22), text);
    host.replaceChildren(wrap);
  };

  const paint = () => {
    const dark = isDark();
    for (const entry of entries) {
      const key = cacheKey(entry.code, dark);
      const cached = readyDiagrams.get(key);
      if (cached) {
        entry.host.innerHTML = cached;
        entry.source.hidden = true;
        entry.png.disabled = false;
        entry.svgBtn.disabled = false;
        continue;
      }
      if (!entry.host.querySelector("svg")) {
        showLoading(entry.host);
      }
      queue = queue.then(async () => {
        if (stopped || !entry.card.isConnected) return;
        const svg = await draw(entry.code, dark);
        if (stopped || !entry.card.isConnected) return;
        if (!svg) {
          entry.host.textContent = "Không vẽ được sơ đồ. Bạn có thể xem mã bên dưới.";
          entry.source.hidden = false;
          entry.png.disabled = true;
          entry.svgBtn.disabled = true;
          return;
        }
        rememberDiagram(key, svg);
        entry.host.innerHTML = svg;
        entry.source.hidden = true;
        entry.png.disabled = false;
        entry.svgBtn.disabled = false;
      }).catch(() => {
        if (stopped || !entry.card.isConnected) return;
        entry.host.textContent = "Không vẽ được sơ đồ. Bạn có thể xem mã bên dưới.";
        entry.source.hidden = false;
        entry.png.disabled = true;
        entry.svgBtn.disabled = true;
      });
    }
  };

  paint();
  const theme = new MutationObserver(paint);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => {
    stopped = true;
    theme.disconnect();
    for (const cleanup of cleanups) cleanup();
  };
}

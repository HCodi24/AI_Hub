import { chatText } from "@/text/chat";
import styles from "./markdown-view.module.css";

let renders = 0;
/** mermaid keeps one global config, so diagrams are drawn one after another. */
let queue: Promise<unknown> = Promise.resolve();

function isDark() {
  const theme = document.documentElement.dataset.theme;
  return theme === "dark" || (theme !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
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

async function draw(code: string): Promise<string | null> {
  const { default: mermaid } = await import("mermaid");
  const dark = isDark();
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

/**
 * Draws every ```mermaid block under `root` above its source, which folds away; a block that cannot be drawn stays as code.
 * mermaid is only downloaded when there is such a block. Returns the cleanup.
 */
export function renderDiagrams(root: HTMLElement): (() => void) | undefined {
  const blocks = [...root.querySelectorAll<HTMLElement>("pre > code.language-mermaid")];
  if (!blocks.length) return;
  let stopped = false;
  const figures = new Map<HTMLElement, HTMLElement>();
  const paint = () => {
    for (const code of blocks) {
      queue = queue.then(async () => {
        if (stopped) return;
        const svg = await draw(code.textContent || "");
        const pre = code.parentElement;
        if (stopped || !svg || !pre) return;
        let figure = figures.get(code);
        if (!figure) {
          figure = document.createElement("div");
          figure.className = styles.diagram;
          figures.set(code, figure);
          const source = document.createElement("details");
          const summary = document.createElement("summary");
          summary.textContent = chatText.diagramSource;
          const header = pre.previousElementSibling;
          pre.before(figure);
          figure.after(source);
          source.append(summary, ...(header ? [header] : []), pre);
        }
        figure.innerHTML = svg;
      }).catch(() => undefined); // The code block is still there to read.
    }
  };
  paint();
  const theme = new MutationObserver(paint);
  theme.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
  return () => { stopped = true; theme.disconnect(); };
}

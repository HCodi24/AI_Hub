import { chatText } from "@/text/chat";
import styles from "./markdown-view.module.css";

let renders = 0;
/** mermaid keeps one global config, so diagrams are drawn one after another. */
let queue: Promise<unknown> = Promise.resolve();

function isDark() {
  const theme = document.documentElement.dataset.theme;
  return theme === "dark" || (theme !== "light" && window.matchMedia("(prefers-color-scheme: dark)").matches);
}

async function draw(code: string): Promise<string | null> {
  const { default: mermaid } = await import("mermaid");
  mermaid.initialize({ startOnLoad: false, securityLevel: "strict", suppressErrorRendering: true, theme: isDark() ? "dark" : "default" });
  if (!await mermaid.parse(code, { suppressErrors: true })) return null;
  return (await mermaid.render(`mutis-diagram-${++renders}`, code)).svg;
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

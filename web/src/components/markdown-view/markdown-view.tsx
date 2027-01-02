import { useEffect, useRef } from "react";
import { markdownHtml, highlight, LOCAL_IMAGE_API, LOCAL_FILE_LINK } from "@/lib/markdown";
import { extractRunnableCommand } from "@/lib/runnable-command";
import { skillHighlightParts } from "@/lib/skill-tokens";
import { chatText } from "@/text/chat";
import { closedDiagramBlocks, renderDiagrams } from "./diagrams";
import { closedVisualBlocks, renderVisuals } from "./visuals";
import styles from "./markdown-view.module.css";

const SVG_NS = "http://www.w3.org/2000/svg";

function createActionIcon(kind: "play" | "copy" | "check"): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", "15");
  svg.setAttribute("height", "15");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  if (kind === "play") {
    const polygon = document.createElementNS(SVG_NS, "polygon");
    polygon.setAttribute("points", "6 3 20 12 6 21 6 3");
    polygon.setAttribute("fill", "currentColor");
    svg.append(polygon);
  } else if (kind === "copy") {
    const rect = document.createElementNS(SVG_NS, "rect");
    rect.setAttribute("width", "14");
    rect.setAttribute("height", "14");
    rect.setAttribute("x", "8");
    rect.setAttribute("y", "8");
    rect.setAttribute("rx", "2");
    rect.setAttribute("ry", "2");
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2");
    svg.append(rect, path);
  } else {
    const path = document.createElementNS(SVG_NS, "path");
    path.setAttribute("d", "M20 6 9 17l-5-5");
    svg.append(path);
  }
  return svg;
}

export function MarkdownView({ source, skills, imageBase, diagrams = false, visuals = diagrams, streaming = false, onOpenFile, onRunCommand }: { source: string; skills?: ReadonlySet<string>; imageBase?: string; diagrams?: boolean; visuals?: boolean; streaming?: boolean; onOpenFile?: (path: string) => void; onRunCommand?: (command: string) => void }) {
  const root = useRef<HTMLDivElement>(null);
  const runRef = useRef(onRunCommand);
  runRef.current = onRunCommand;
  const canRun = Boolean(onRunCommand);
  useEffect(() => {
    if (!root.current) return;
    const timers: number[] = [];
    root.current.innerHTML = markdownHtml(source, imageBase);
    if (skills?.size) {
      const walker = document.createTreeWalker(root.current, NodeFilter.SHOW_TEXT, {
        acceptNode: (node) => node.parentElement?.closest("pre, code, a")
          ? NodeFilter.FILTER_REJECT
          : NodeFilter.FILTER_ACCEPT,
      });
      const nodes: Text[] = [];
      for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node as Text);
      for (const node of nodes) {
        const parts = skillHighlightParts(node.data, skills);
        if (!parts.some((part) => part.highlighted)) continue;
        const fragment = document.createDocumentFragment();
        for (const part of parts) {
          if (!part.highlighted) {
            fragment.append(document.createTextNode(part.text));
            continue;
          }
          const pill = document.createElement("span");
          pill.className = styles.skillPill;
          pill.append(document.createTextNode(part.text));
          fragment.append(pill);
        }
        node.replaceWith(fragment);
      }
    }
    for (const link of root.current.querySelectorAll("a")) {
      if (!link.getAttribute("href")?.startsWith(LOCAL_FILE_LINK)) { link.target = "_blank"; link.rel = "noopener noreferrer"; }
      // A link to a local image also shows the picture; a file that cannot be read leaves just the link.
      const href = link.getAttribute("href");
      if (href?.startsWith(LOCAL_IMAGE_API) && !link.querySelector("img")) {
        const image = document.createElement("img");
        image.src = href; image.alt = link.textContent || ""; image.className = styles.linkedImage;
        image.addEventListener("error", () => image.remove());
        link.append(image);
      }
    }
    for (const code of root.current.querySelectorAll("pre > code")) {
      const language = [...code.classList].find((name) => name.startsWith("language-"))?.slice(9) || "";
      const text = code.textContent || "";
      code.innerHTML = highlight(text, language);
      const header = document.createElement("div"); header.className = styles.codeHeader;
      const label = document.createElement("span"); label.textContent = language || chatText.code;
      const actions = document.createElement("div"); actions.className = styles.codeActions;
      const runnable = canRun ? extractRunnableCommand(text, language) : null;
      if (runnable) {
        const runButton = document.createElement("button");
        runButton.type = "button";
        runButton.className = `${styles.iconAction} ${styles.runButton}`;
        runButton.title = chatText.runCommandTitle;
        runButton.setAttribute("aria-label", chatText.runCommandTitle);
        runButton.append(createActionIcon("play"));
        let runResetTimer = 0;
        runButton.addEventListener("click", () => {
          runRef.current?.(runnable);
          runButton.replaceChildren(createActionIcon("check"));
          runButton.title = chatText.ranInTerminal;
          runButton.setAttribute("aria-label", chatText.ranInTerminal);
          runButton.dataset.done = "true";
          window.clearTimeout(runResetTimer);
          runResetTimer = window.setTimeout(() => {
            runButton.replaceChildren(createActionIcon("play"));
            runButton.title = chatText.runCommandTitle;
            runButton.setAttribute("aria-label", chatText.runCommandTitle);
            delete runButton.dataset.done;
          }, 1600);
          timers.push(runResetTimer);
        });
        actions.append(runButton);
      }
      const button = document.createElement("button");
      button.type = "button";
      button.className = styles.iconAction;
      button.title = chatText.copy;
      button.setAttribute("aria-label", chatText.copy);
      button.append(createActionIcon("copy"));
      let copyResetTimer = 0;
      button.addEventListener("click", async () => {
        window.clearTimeout(copyResetTimer);
        try {
          await navigator.clipboard.writeText(text);
          button.replaceChildren(createActionIcon("check"));
          button.title = chatText.copied;
          button.setAttribute("aria-label", chatText.copied);
          button.dataset.done = "true";
        } catch {
          button.title = chatText.copyError;
          button.setAttribute("aria-label", chatText.copyError);
          delete button.dataset.done;
        }
        copyResetTimer = window.setTimeout(() => {
          button.replaceChildren(createActionIcon("copy"));
          button.title = chatText.copy;
          button.setAttribute("aria-label", chatText.copy);
          delete button.dataset.done;
        }, 1600);
        timers.push(copyResetTimer);
      });
      actions.append(button);
      header.append(label, actions); code.parentElement?.before(header);
    }
    const stopVisuals = visuals ? renderVisuals(root.current, streaming ? { streaming: true, closedBlocks: closedVisualBlocks(source) } : undefined) : undefined;
    const stopDiagrams = diagrams ? renderDiagrams(root.current, streaming ? { streaming: true, closedBlocks: closedDiagramBlocks(source) } : undefined) : undefined;
    return () => {
      stopDiagrams?.();
      stopVisuals?.();
      for (const id of timers) window.clearTimeout(id);
    };
  }, [source, skills, imageBase, canRun, diagrams, visuals, streaming]);
  return <div ref={root} className={styles.markdown} onClick={(event) => {
    const href = (event.target as Element).closest("a")?.getAttribute("href");
    if (!href?.startsWith(LOCAL_FILE_LINK)) return;
    event.preventDefault();
    onOpenFile?.(decodeURIComponent(href.slice(LOCAL_FILE_LINK.length)));
  }} />;
}

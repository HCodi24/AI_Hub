import { useEffect, useRef } from "react";
import { markdownHtml, highlight, LOCAL_IMAGE_API, LOCAL_FILE_LINK } from "@/lib/markdown";
import { skillHighlightParts } from "@/lib/skill-tokens";
import { chatText } from "@/text/chat";
import styles from "./markdown-view.module.css";
export function MarkdownView({ source, skills, imageBase, onOpenFile }: { source: string; skills?: ReadonlySet<string>; imageBase?: string; onOpenFile?: (path: string) => void }) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!root.current) return;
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
      const button = document.createElement("button"); button.type = "button"; button.textContent = chatText.copy;
      button.addEventListener("click", async () => {
        try { await navigator.clipboard.writeText(text); button.textContent = chatText.copied; }
        catch { button.textContent = chatText.copyError; }
      });
      header.append(label, button); code.parentElement?.before(header);
    }
  }, [source, skills, imageBase]);
  return <div ref={root} className={styles.markdown} onClick={(event) => {
    const href = (event.target as Element).closest("a")?.getAttribute("href");
    if (!href?.startsWith(LOCAL_FILE_LINK)) return;
    event.preventDefault();
    onOpenFile?.(decodeURIComponent(href.slice(LOCAL_FILE_LINK.length)));
  }} />;
}

const INFO_STRING = "mutis-preview";
const MAX_ENTRY_CHARS = 200_000;
const info = /^mutis-preview(?:\s+\S.*)?$/;

/** The source file an entry was written for: its first line is `// preview-for: <path>`. */
export function previewTarget(entry: string): string | null {
  return /^\s*\/\/\s*preview-for:\s*(\S.*?)\s*(?:\r?\n|$)/.exec(entry)?.[1] ?? null;
}

/** A page built from project sources: the app serves it as `127.0.0.1:<its own port>/<build id>/index.html`. */
export function isComponentPreview(address: URL | null): boolean {
  return address?.hostname === "127.0.0.1" && /^\/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\/index\.html$/.test(address.pathname);
}

/** Source files eligible for UI preview (JSX/TSX components, excluding test/spec/story files). */
export function isRenderableComponentFile(path: string): boolean {
  if (!/\.(tsx|jsx)$/i.test(path)) return false;
  const normalized = path.replace(/\\/g, "/");
  if (/(?:^|\/)__tests__\//i.test(normalized)) return false;
  if (/\.(test|spec|stories)\.(tsx|jsx)$/i.test(normalized)) return false;
  return true;
}

/** Hide an in-progress `mutis-preview` fenced block while the message streams. */
export function hideStreamingComponentPreview(content: string): string {
  return content.replace(/^```mutis-preview\s*$[\s\S]*$/m, "");
}

/** Take every complete top-level `mutis-preview` block out of the text; an unclosed or oversized one stays as plain code. */
export type ComponentPreviewBlock = { entry: string; root: string };

/** The info string is `mutis-preview`, optionally followed by the project folder inside the chat folder. */
export function parseComponentPreviews(content: string): { text: string; entries: ComponentPreviewBlock[] } {
  const masked = content.replace(/<memory\b[^>]*>[\s\S]*?(?:<\/memory\s*>|$)/gi, block => block.replace(/[^\r\n]/g, " "));
  const blocks: { start: number; end: number; entry: string; root: string }[] = [];
  let fence: { char: string; length: number; preview: boolean; root: string; start: number; body: number } | null = null;
  for (const match of masked.matchAll(/[^\n]*(?:\n|$)/g)) {
    const line = match[0].replace(/\r?\n$/, "");
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!mark) continue;
    const at = match.index ?? 0;
    if (!fence) {
      fence = { char: mark[1][0], length: mark[1].length, preview: mark[1][0] === "`" && info.test(mark[2].trim()), root: mark[2].trim().slice(INFO_STRING.length).trim(), start: at, body: at + match[0].length };
    } else if (mark[1][0] === fence.char && mark[1].length >= fence.length && !mark[2].trim()) {
      const entry = content.slice(fence.body, at).trim();
      if (fence.preview && entry && entry.length <= MAX_ENTRY_CHARS) blocks.push({ start: fence.start, end: at + line.length, entry, root: fence.root });
      fence = null;
    }
  }
  let text = "";
  let end = 0;
  for (const block of blocks) {
    text += content.slice(end, block.start);
    end = block.end;
  }
  return { text: (text + content.slice(end)).trim(), entries: blocks.map(({ entry, root }) => ({ entry, root })) };
}

import { marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js";
export function hideMemory(source: string): string {
  return source.replace(/<memory\b[^>]*>[\s\S]*?(?:<\/memory\s*>|$)/gi, "");
}
export const LOCAL_IMAGE_API = "/api/folder-image?";
/** A link with this prefix names a file on this machine, opened in the app's file viewer. */
export const LOCAL_FILE_LINK = "#file=";
/** `file:///C:/a%20b` and `/C:/a b` both mean `C:/a b`. */
function localPath(href: string): string {
  const path = href.replace(/^file:\/*(?=[a-z]:)/i, "").replace(/^file:\/\//i, "").replace(/^\/(?=[a-z]:)/i, "");
  try { return decodeURIComponent(path); } catch { return path; /* A literal % in the file name. */ }
}
/** A link to a file on this machine (`:12` and `#L12` line marks dropped); anything else is returned unchanged. */
export function localFileLink(href: string): string {
  if (/^(?!file:)[a-z][a-z0-9+.-]+:(?!\d+$)|^\/\/|^#|^\/api\//i.test(href)) return href;
  const path = localPath(href.replace(/(#L\d+(-L?\d+)?|(:\d+)+)$/i, ""));
  return /\.[a-z0-9_]{1,12}$/i.test(path) ? LOCAL_FILE_LINK + encodeURIComponent(path) : href;
}
/** The API address of a link that names an image file on this machine; anything else is returned unchanged. */
export function localImageUrl(href: string, base: string): string {
  if (/^(https?:|data:|blob:|\/api\/|\/\/)/i.test(href) || !/\.(png|jpe?g|gif|webp|svg)$/i.test(href)) return href;
  return `${LOCAL_IMAGE_API}${base}&path=${encodeURIComponent(localPath(href))}`;
}
/** Turns bare/quoted Windows 3D model paths outside code blocks and links into clickable local file links. */
function linkifyLocalModelPaths(source: string): string {
  const skip = /```[\s\S]*?```|`[^`\n]+`|\[[^\]]*\]\([^)]+\)/g;
  const modelPath = /"([A-Za-z]:[\\/][^"\r\n<>|*?]+\.(?:step|stp|iges|igs|stl|glb|obj))"|(?<![A-Za-z0-9_\\/])([A-Za-z]:[\\/][^\s"'<>|*?`)]+\.(?:step|stp|iges|igs|stl|glb|obj))/gi;
  const replaceSegment = (segment: string) => segment.replace(modelPath, (_match, quoted?: string, bare?: string) => {
    const raw = (quoted ?? bare ?? "").trim();
    const normalized = raw.replace(/\\/g, "/");
    const name = normalized.split("/").pop() || raw;
    const encoded = normalized.split("/").map((part, idx) => (idx === 0 && /^[A-Za-z]:$/.test(part) ? part : encodeURIComponent(part))).join("/");
    return `[${name}](file:///${encoded})`;
  });
  let out = "";
  let last = 0;
  for (const match of source.matchAll(skip)) {
    const index = match.index ?? 0;
    out += replaceSegment(source.slice(last, index)) + match[0];
    last = index + match[0].length;
  }
  return out + replaceSegment(source.slice(last));
}
/** `imageBase` (folder and chat query) turns local image links into ones the browser can load. */
export function markdownHtml(source: string, imageBase?: string): string {
  const prepared = imageBase !== undefined ? linkifyLocalModelPaths(hideMemory(source)) : hideMemory(source);
  const html = marked.parse(prepared, { async: false, gfm: true, breaks: true, walkTokens: (token) => {
    if (imageBase !== undefined && (token.type === "link" || token.type === "image")) {
      token.href = localImageUrl(token.href, imageBase);
      if (token.type === "link") token.href = localFileLink(token.href);
    }
  } });
  return DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "input", "form", "iframe"], FORBID_ATTR: ["style"] });
}
export function highlight(code: string, language: string): string {
  if (hljs.getLanguage(language)) return hljs.highlight(code, { language }).value;
  return code.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

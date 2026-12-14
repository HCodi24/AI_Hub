import { marked } from "marked";
import DOMPurify from "dompurify";
import hljs from "highlight.js";
export function hideMemory(source: string): string {
  return source.replace(/<memory\b[^>]*>[\s\S]*?(?:<\/memory\s*>|$)/gi, "");
}
export const LOCAL_IMAGE_API = "/api/folder-image?";
/** The API address of a link that names an image file on this machine; anything else is returned unchanged. */
export function localImageUrl(href: string, base: string): string {
  if (/^(https?:|data:|blob:|\/api\/|\/\/)/i.test(href) || !/\.(png|jpe?g|gif|webp|svg)$/i.test(href)) return href;
  let path = href.replace(/^file:\/*(?=[a-z]:)/i, "").replace(/^file:\/\//i, "").replace(/^\/(?=[a-z]:)/i, "");
  try { path = decodeURIComponent(path); } catch { /* A literal % in the file name. */ }
  return `${LOCAL_IMAGE_API}${base}&path=${encodeURIComponent(path)}`;
}
/** `imageBase` (folder and chat query) turns local image links into ones the browser can load. */
export function markdownHtml(source: string, imageBase?: string): string {
  const html = marked.parse(hideMemory(source), { async: false, gfm: true, breaks: true, walkTokens: (token) => {
    if (imageBase !== undefined && (token.type === "link" || token.type === "image")) token.href = localImageUrl(token.href, imageBase);
  } });
  return DOMPurify.sanitize(html, { FORBID_TAGS: ["style", "input", "form", "iframe"], FORBID_ATTR: ["style"] });
}
export function highlight(code: string, language: string): string {
  if (hljs.getLanguage(language)) return hljs.highlight(code, { language }).value;
  return code.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

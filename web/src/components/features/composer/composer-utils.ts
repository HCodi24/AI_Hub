import { z } from "zod";
import { MODEL_FILE } from "@/lib/cad/load-model";
import { isLocalModelPath } from "@/lib/cad/local-model-cache";
import { UNICODE_WHITESPACE } from "@/lib/skill-tokens";
import type { ImportedFile } from "@/lib/import-file";
import type { CadFileKind } from "@/components/icons/cad-file-icon";

export const MAX_FILES = 5;
// Match the whitespace used by Rust's trim_start and char::is_whitespace.
export const FIRST_SLASH_TOKEN = new RegExp("^(\\p{White_Space}*)/([^\\p{White_Space}]*)", "u");

export type SuggestionToken = { start: number; end: number; prefix: string };

export function suggestionTokenAt(value: string, caret: number): SuggestionToken | null {
  let start = caret;
  while (start > 0 && !UNICODE_WHITESPACE.test(value[start - 1])) start--;
  if (value[start] !== "/" || caret <= start || caret > value.length) return null;
  let end = start + 1;
  while (end < value.length && !UNICODE_WHITESPACE.test(value[end])) end++;
  const token = value.slice(start + 1, end);
  // A second separator indicates a URL or path rather than a skill command.
  if (token.includes("/") || token.includes("\\")) return null;
  return { start, end, prefix: value.slice(start + 1, caret).toLowerCase() };
}

export function syncHighlight(textarea: HTMLTextAreaElement | null, highlight: HTMLDivElement | null) {
  if (!textarea || !highlight) return;
  highlight.style.right = `${textarea.offsetWidth - textarea.clientWidth}px`;
  highlight.scrollTop = textarea.scrollTop;
  highlight.scrollLeft = textarea.scrollLeft;
}

export const UploadSchema = z.object({ id: z.string(), mime: z.string(), url: z.string() });
export type Upload = z.infer<typeof UploadSchema>;
export const PickedSchema = z.object({ id: z.string().nullable(), mime: z.string().optional(), name: z.string().optional() });

export type Attachment = (Upload & { kind: "image" | "pdf" | "docx"; name: string })
  | (ImportedFile & { kind: "text"; id: string })
  | { kind: "model"; id: string; path: string; name: string; cadKind: CadFileKind }
  | { kind: "svg"; id: string; content: string };

export type PreviewSelectionItem = { id: string; label: string; text: string };
export type RecalledMemoryItem = { label: string; text: string };

export const extractModelPath = (text: string): string | null => {
  const match = /^Mô hình 3D:\s*(.+)$/m.exec(text);
  const candidate = match?.[1]?.trim();
  if (!candidate) return null;
  return (/^([a-z]:[\\/]|[\\/])/i.test(candidate) || isLocalModelPath(candidate)) && MODEL_FILE.test(candidate)
    ? candidate
    : null;
};

export const readBase64 = (file: File) => new Promise<string>((resolve, reject) => {
  const reader = new FileReader();
  reader.onerror = () => reject(reader.error);
  reader.onload = () => resolve(String(reader.result).split(",")[1] ?? "");
  reader.readAsDataURL(file);
});

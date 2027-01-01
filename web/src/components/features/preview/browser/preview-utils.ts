import { Monitor, Smartphone, Tablet } from "lucide-react";
import { z } from "zod";
import { MODEL_FILE } from "@/lib/cad/load-model";
import { previewText as t } from "@/text/preview";

export const WIDTH_KEY = "ai-hub-preview-width";
export const MIN_WIDTH = 320;
export const CHAT_MIN_WIDTH = 360;
export const DEFAULT_WIDTH = 560;
export const COLLAPSE_SECONDARY_WIDTH = 520;
export const COLLAPSE_DEMO_WIDTH = 390;
export const KEY_STEP = 24;
export const ZOOM_KEY = "ai-hub-preview-zoom";
export const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];

export type ViewportMode = "desktop" | "tablet" | "mobile";
export const VIEWPORTS: { id: ViewportMode; label: string; icon: typeof Monitor }[] = [
  { id: "desktop", label: t.viewportDesktop, icon: Monitor },
  { id: "tablet", label: t.viewportTablet, icon: Tablet },
  { id: "mobile", label: t.viewportMobile, icon: Smartphone },
];

export const PickedSchema = z.object({
  url: z.string(),
  selector: z.string(),
  text: z.string(),
  css: z.record(z.string(), z.string()),
  html: z.string(),
});
export const PreviewProxySchema = z.object({ port: z.number().int().min(1).max(65535) });
export const RegionSchema = z.object({
  kind: z.literal("region"),
  url: z.string(),
  width: z.number(),
  height: z.number(),
  total: z.number(),
  items: z.array(z.object({
    selector: z.string(),
    text: z.string(),
    css: z.record(z.string(), z.string()),
    html: z.string(),
    at: z.object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() }),
  })),
});

export const readStored = (key: string) => {
  try { return localStorage.getItem(key) ?? ""; } catch { return ""; }
};
export const writeStored = (key: string, value: string) => {
  try { localStorage.setItem(key, value); } catch { /* storage unavailable: keep it in memory only */ }
};

export function parseLocalFileInput(raw: string, folder?: string): { path: string; name: string } | null {
  let cleaned = raw.trim();
  if (!cleaned) return null;
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      let pathname = decodeURIComponent(parsed.pathname);
      if (/^\/[a-zA-Z]:/.test(pathname)) pathname = pathname.slice(1);
      cleaned = pathname.replace(/\//g, "\\");
    } catch {
      return null;
    }
  }
  const isAbsWindows = /^[a-zA-Z]:[\\/]/.test(cleaned) || /^\\\\[^\\]/.test(cleaned);
  const isAbsPosix = cleaned.startsWith("/") && !cleaned.startsWith("//");
  if (isAbsWindows || isAbsPosix) {
    const name = cleaned.split(/[\\/]/).filter(Boolean).pop() || cleaned;
    return { path: cleaned, name };
  }
  if (folder && MODEL_FILE.test(cleaned) && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(cleaned)) {
    const sep = folder.includes("\\") ? "\\" : "/";
    const full = `${folder.replace(/[\\/]+$/, "")}${sep}${cleaned.replace(/^\.[\\/]/, "")}`;
    const name = cleaned.split(/[\\/]/).filter(Boolean).pop() || cleaned;
    return { path: full, name };
  }
  return null;
}

export function demoSize(bytes: number) {
  const kb = bytes / 1024;
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
  if (kb >= 1) return `${kb.toFixed(1)} KB`;
  return `${bytes} B`;
}

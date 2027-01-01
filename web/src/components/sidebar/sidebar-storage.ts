import type { ChatSummary } from "@/schema/chat.schema";

// Served from web/public/brand; the app lives under basePath "/app" (next.config.js).
export const LOGO = "/app/brand/mutis-logo.svg";
export const LOGO_DARK = "/app/brand/mutis-logo-dark.svg";

// Dedicated MutiS sidebar preference keys: one for the collapsed rail, one for the closed history groups.
export const COLLAPSED_KEY = "mutis-sidebar-collapsed";
export const CLOSED_GROUPS_KEY = "mutis-sidebar-closed-groups";

// Chats arrive newest first, so groups keep first-seen order: the most recently used project is on top.
export function groupByFolder(chats: ChatSummary[]) {
  const groups = new Map<string, ChatSummary[]>();
  for (const chat of chats) groups.set(chat.folder, [...(groups.get(chat.folder) || []), chat]);
  return [...groups];
}

/** Reads a JSON preference; missing storage, blocked storage or malformed JSON all yield undefined. */
export function readStored(key: string): unknown {
  try {
    if (typeof window === "undefined") return undefined;
    const raw = window.localStorage.getItem(key);
    if (raw === null) return undefined;
    return JSON.parse(raw) as unknown;
  } catch {
    return undefined;
  }
}

/** Writes a JSON preference; unavailable or full storage keeps the in-memory value only. */
export function writeStored(key: string, value: unknown) {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* Storage unavailable: keep the in-memory preference. */
  }
}

/** Only a real boolean counts as a saved collapse preference. */
export function parseCollapsed(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

/** Only an array of strings counts as saved closed groups; non-string entries are dropped. */
export function parseClosedGroups(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value.filter((item): item is string => typeof item === "string");
}

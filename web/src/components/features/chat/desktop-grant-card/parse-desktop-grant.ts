import { DesktopGrantRequestSchema, type DesktopGrantRequest } from "@/schema/desktop.schema";

export type DesktopGrantParseResult =
  | { kind: "none"; text: string }
  | { kind: "valid"; text: string; request: DesktopGrantRequest }
  | { kind: "invalid"; text: string };

const INFO_STRING = "mutis-desktop-grant";
const MAX_BLOCK_BYTES = 25_000;

/** Hide an in-progress `mutis-desktop-grant` fenced block while the message streams. */
export function hideStreamingDesktopGrant(content: string): string {
  return content.replace(/^```mutis-desktop-grant\s*$[\s\S]*$/m, "");
}

/**
 * Recognise a top-level `mutis-desktop-grant` fenced block and validate its JSON body.
 * Strips the block from markdown text; invalid JSON yields `{ kind: "invalid" }` without throwing.
 */
export function parseDesktopGrant(content: string): DesktopGrantParseResult {
  const masked = content.replace(/<memory\b[^>]*>[\s\S]*?(?:<\/memory\s*>|$)/gi, block =>
    block.replace(/[^\r\n]/g, " "),
  );
  const cards: { start: number; end: number; json: string }[] = [];
  let fence: { char: string; length: number; card: boolean; start: number; body: number } | null = null;

  for (const match of masked.matchAll(/[^\n]*(?:\n|$)/g)) {
    const line = match[0].replace(/\r?\n$/, "");
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!mark) continue;
    if (!fence) {
      fence = {
        char: mark[1][0],
        length: mark[1].length,
        card: mark[1][0] === "`" && mark[2].trim() === INFO_STRING,
        start: match.index ?? 0,
        body: (match.index ?? 0) + match[0].length,
      };
    } else if (mark[1][0] === fence.char && mark[1].length >= fence.length && !mark[2].trim()) {
      if (fence.card) {
        const end = (match.index ?? 0) + line.length;
        cards.push({ start: fence.start, end, json: content.slice(fence.body, match.index ?? 0) });
      }
      fence = null;
    }
  }

  if (cards.length === 0 || fence?.card) {
    return { kind: "none", text: content };
  }

  const card = cards[cards.length - 1];
  const stripped = (content.slice(0, card.start) + content.slice(card.end)).trim();
  if (card.json.length > MAX_BLOCK_BYTES) {
    return { kind: "invalid", text: stripped };
  }

  try {
    const raw: unknown = JSON.parse(card.json);
    const parsed = DesktopGrantRequestSchema.safeParse(raw);
    if (!parsed.success) {
      return { kind: "invalid", text: stripped };
    }
    const reason = parsed.data.reason.trim();
    if (!reason) {
      return { kind: "invalid", text: stripped };
    }
    const apps = Array.from(
      new Set(parsed.data.apps.map(app => app.trim()).filter(Boolean)),
    );
    return { kind: "valid", text: stripped, request: { reason, apps } };
  } catch {
    return { kind: "invalid", text: stripped };
  }
}

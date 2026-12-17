import type { TaskRow } from "@/schema/chat.schema";

const BLOCK = /```mutis-tasks[^\n]*\n([\s\S]*?)(?:\n```|$)/g;
const MARK: Record<string, string> = { " ": "waiting", "~": "coding", x: "done", "!": "failed" };

/** The model writes its own task list as a `mutis-tasks` block: the last one is the board, every block is hidden from the text. */
export function splitTaskBlock(content: string, finished: boolean): { text: string; tasks: TaskRow[] } {
  const blocks = [...content.matchAll(BLOCK)];
  if (!blocks.length) return { text: content, tasks: [] };
  const tasks = [...blocks[blocks.length - 1][1].matchAll(/^\s*[-*]\s*\[([ ~xX!])\]\s*(.+?)\s*$/gm)].map(([, mark, title]) => {
    const state = MARK[mark.toLowerCase()];
    // A step still marked as running when the reply is over was cut short.
    return { title, state: finished && state === "coding" ? "stopped" : state, attempt: 0 };
  });
  return { text: content.replace(BLOCK, "").trim(), tasks };
}

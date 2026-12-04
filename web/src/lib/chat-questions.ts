import { z } from "zod";

const optionSchema = z.object({
  label: z.string().trim().min(1).transform(label => label.slice(0, 200)),
  description: z.string().trim().transform(description => description.slice(0, 1000)).optional().catch(undefined),
  recommended: z.boolean().optional().catch(undefined),
});
const questionSchema = z.object({
  id: z.string().trim().transform(id => id.slice(0, 80)).catch(""),
  question: z.string().trim().min(1).transform(question => question.slice(0, 1000)),
  options: z.array(z.unknown()).transform(options => {
    const byLabel = new Map<string, z.infer<typeof optionSchema>>();
    for (const option of options) {
      const result = optionSchema.safeParse(option);
      if (!result.success || byLabel.has(result.data.label)) continue;
      byLabel.set(result.data.label, result.data);
      if (byLabel.size === 5) break;
    }
    return [...byLabel.values()];
  }),
});
const payloadSchema = z.object({ questions: z.array(z.unknown()) });

export type ChatQuestion = z.infer<typeof questionSchema>;

/** Recognize only a top-level fenced card; preserve invalid payloads as ordinary text. */
export function parseChatQuestions(content: string): { text: string; questions: ChatQuestion[] } {
  const fallback = { text: content, questions: [] };
  const masked = content.replace(/<memory\b[^>]*>[\s\S]*?(?:<\/memory\s*>|$)/gi,
    block => block.replace(/[^\r\n]/g, " "));
  const cards: { start: number; end: number; json: string }[] = [];
  let fence: { char: string; length: number; card: boolean; start: number; body: number } | null = null;
  const lines = masked.matchAll(/[^\n]*(?:\n|$)/g);
  for (const match of lines) {
    const line = match[0].replace(/\r?\n$/, "");
    const mark = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (!mark) continue;
    if (!fence) {
      fence = { char: mark[1][0], length: mark[1].length, card: mark[1][0] === "`" && mark[2].trim() === "mutis-questions",
        start: match.index!, body: match.index! + match[0].length };
    } else if (mark[1][0] === fence.char && mark[1].length >= fence.length && !mark[2].trim()) {
      if (fence.card) cards.push({ start: fence.start, end: match.index! + line.length, json: content.slice(fence.body, match.index!) });
      fence = null;
    }
  }
  if (fence?.card || cards.some(card => card.json.length > 25000)) return fallback;
  const questions: ChatQuestion[] = [];
  let text = "";
  let end = 0;
  try {
    for (const card of cards) {
      const payload = payloadSchema.safeParse(JSON.parse(card.json));
      text += content.slice(end, card.start);
      end = card.end;
      if (!payload.success) continue;
      for (const question of payload.data.questions) {
        if (questions.length === 3) break;
        const result = questionSchema.safeParse(question);
        if (result.success) questions.push(result.data);
      }
    }
  } catch { return fallback; }
  if (!questions.length) return fallback;

  const reservedIds = new Set(questions.map(q => q.id));
  const usedIds = new Set<string>();
  let nextId = 1;
  for (const question of questions) {
    if (!question.id || usedIds.has(question.id)) {
      while (reservedIds.has(`q${nextId}`)) nextId++;
      question.id = `q${nextId++}`;
    }
    usedIds.add(question.id);
  }
  return { text: text + content.slice(end), questions };
}

export function formatQuestionAnswers(questions: ChatQuestion[], answers: Record<string, string>): string {
  return questions.map((q, index) => `${index + 1}. ${q.question}\n${answers[q.id]?.trim() || ""}`).join("\n\n");
}

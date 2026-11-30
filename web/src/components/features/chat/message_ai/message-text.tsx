import { useMemo } from "react";
import { MarkdownView } from "@/components/markdown-view/markdown-view";
import { stripChatChoiceQuestion } from "@/lib/chat-choices";
import { parseChatQuestions } from "@/lib/chat-questions";
import { hideStreamingDesktopGrant, parseDesktopGrant } from "../desktop-grant-card/parse-desktop-grant";

/** MutiS: the app reads Codex's `mutis-delegate` blocks itself and shows the worker's result, so the raw JSON stays hidden. */
const hideDelegation = (text: string) => text.replace(/```mutis-delegate[\s\S]*?(?:```|$)/g, "").trim();

export function AiMessageText({ content, streaming, hideQuestion = false }: { content: string; streaming: boolean; hideQuestion?: boolean }) {
  const text = useMemo(() => {
    const withoutDelegation = hideDelegation(content);
    if (streaming) {
      return hideStreamingDesktopGrant(withoutDelegation)
        .replace(/^```mutis-questions\s*$[\s\S]*$/m, "");
    }
    const afterQuestions = parseChatQuestions(withoutDelegation).text;
    const parsedText = parseDesktopGrant(afterQuestions).text;
    return hideQuestion ? stripChatChoiceQuestion(parsedText) : parsedText;
  }, [content, streaming, hideQuestion]);
  return text ? <MarkdownView source={text} /> : null;
}

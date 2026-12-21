import { useCallback, useMemo } from "react";
import { MarkdownView } from "@/components/markdown-view/markdown-view";
import { stripChatChoiceQuestion } from "@/lib/chat-choices";
import { parseChatQuestions } from "@/lib/chat-questions";
import { useChatStore } from "../chat-store";
import { previewStoreFor } from "../../preview/preview-file-store";
import { useTerminalStore } from "../../terminal/terminal-store";
import { hideStreamingDesktopGrant, parseDesktopGrant } from "../desktop-grant-card/parse-desktop-grant";

/** MutiS: the app reads Codex's `mutis-delegate` blocks itself and shows the worker's result, so the raw JSON stays hidden. */
const hideDelegation = (text: string) => text.replace(/```mutis-delegate[\s\S]*?(?:\n```|$)/g, "").trim();

export function AiMessageText({ content, streaming, hideQuestion = false, chatId }: { content: string; streaming: boolean; hideQuestion?: boolean; chatId: string }) {
  const folder = useChatStore((state) => state.settings.folder);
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
  const openFile = (path: string) => {
    const full = /^([a-z]:|[\\/])/i.test(path) || !folder ? path : `${folder.replace(/[\\/]+$/, "")}/${path.replace(/^\.[\\/]/, "")}`;
    previewStoreFor(chatId).getState().openFile({ path: full, name: full.split(/[\\/]/).pop() || full });
  };
  const openPage = (url: string) => previewStoreFor(chatId).setState({ url, open: true, active: null });
  const runCommand = useCallback((command: string) => {
    useTerminalStore.getState().runCommand(command);
  }, []);
  return text ? <MarkdownView onOpenFile={openFile} onOpenPage={openPage} onRunCommand={streaming ? undefined : runCommand} source={text} imageBase={`folder=${encodeURIComponent(folder)}&chat=${encodeURIComponent(chatId)}`} /> : null;
}

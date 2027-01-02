import { useCallback, useMemo } from "react";
import { MarkdownView } from "@/components/markdown-view/markdown-view";
import { stripChatChoiceQuestion } from "@/lib/chat-choices";
import { parseChatQuestions } from "@/lib/chat-questions";
import { useChatStore } from "../chat-store";
import { previewStoreFor } from "../../preview/preview-file-store";
import { useTerminalStore } from "../../terminal/terminal-store";
import { hideStreamingDesktopGrant, parseDesktopGrant } from "../desktop-grant-card/parse-desktop-grant";
import { hideStreamingComponentPreview, parseComponentPreviews } from "@/lib/component-preview";
import { ComponentPreviewCard } from "./component-preview-card";

/** MutiS: the app reads Codex's `mutis-delegate` blocks itself and shows the worker's result, so the raw JSON stays hidden. */
const hideDelegation = (text: string) => text.replace(/```mutis-delegate[\s\S]*?(?:\n```|$)/g, "").trim();

export function AiMessageText({ content, streaming, hideQuestion = false, chatId }: { content: string; streaming: boolean; hideQuestion?: boolean; chatId: string }) {
  const folder = useChatStore((state) => state.settings.folder);
  const { text, entries } = useMemo(() => {
    const withoutDelegation = hideDelegation(content);
    if (streaming) {
      return {
        text: hideStreamingComponentPreview(hideStreamingDesktopGrant(withoutDelegation))
          .replace(/^```mutis-questions\s*$[\s\S]*$/m, ""),
        entries: [],
      };
    }
    const afterQuestions = parseChatQuestions(withoutDelegation).text;
    const afterGrant = parseDesktopGrant(afterQuestions).text;
    const { text: parsedText, entries } = parseComponentPreviews(afterGrant);
    return { text: hideQuestion ? stripChatChoiceQuestion(parsedText) : parsedText, entries };
  }, [content, streaming, hideQuestion]);
  const openFile = (path: string) => {
    const full = /^([a-z]:|[\\/])/i.test(path) || !folder ? path : `${folder.replace(/[\\/]+$/, "")}/${path.replace(/^\.[\\/]/, "")}`;
    previewStoreFor(chatId).getState().openFile({ path: full, name: full.split(/[\\/]/).pop() || full });
  };
  const runCommand = useCallback((command: string) => {
    useTerminalStore.getState().runCommand(command);
  }, []);
  if (!text && entries.length === 0) return null;
  return (
    <>
      {text ? <MarkdownView diagrams visuals streaming={streaming} onOpenFile={openFile} onRunCommand={streaming ? undefined : runCommand} source={text} imageBase={`folder=${encodeURIComponent(folder)}&chat=${encodeURIComponent(chatId)}`} /> : null}
      {entries.map(({ entry, root }, index) => <ComponentPreviewCard key={index} entry={entry} root={root} folder={folder} chatId={chatId} />)}
    </>
  );
}

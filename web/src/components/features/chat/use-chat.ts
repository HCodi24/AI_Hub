import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fileToolsFor } from "@/lib/agent-source";
import { parseChatQuestions } from "@/lib/chat-questions";
import { parseDesktopGrant } from "./desktop-grant-card/parse-desktop-grant";
import { playChatSound } from "@/lib/chat-sound";
import { desktopAttention } from "@/lib/desktop-attention";
import { writeComposerDraft } from "@/lib/composer-draft";
import { useRef } from "react";
import { chatApi } from "@/apis/chat.api";
import { configApi } from "@/apis/config.api";
import { ApiError } from "@/lib/http";
import { chatStoreFor, failedTurnIndex, forgetActiveChat, hasRunningChat, releaseRunningChat, restoreRunningChat, trackRunningChat, useChatStore } from "./chat-store";
import { clearChatPreview, openCadDraft } from "../preview/preview-file-store";
import { nativeCadRequest, cadPrompt, cadPayload } from "@/lib/cad/ai-cad";
import { start } from "@/lib/cad/mscad";
import { chatText } from "@/text/chat";
import type { ChatAttachmentInput } from "@/schema/chat.schema";
import { mutisApi } from "@/apis/mutis.api";
import { startDebate, cancelActiveCard } from "./card-actions";
import { useCardStore } from "./card-store";
import { companionReact, setCompanionMode, useCompanion } from "@/components/features/settings/pet/companion/companion-store";
const WORKING_EVENTS = new Set(["log", "diff", "files", "tasks", "task_snapshot", "checker_activity"]);
const DONE_QUICK_MAX_MS = 8_000;
const DONE_LONG_MIN_MS = 60_000;
const controllers = new Map<string, AbortController>();
export function useChat() {
  const client = useQueryClient();
  const deleting = useRef(false);
  const loadRequest = useRef(0);
  const config = useQuery({ queryKey: ["config"], queryFn: ({ signal }) => configApi.get(signal) });
  const chats = useQuery({ queryKey: ["chats"], queryFn: ({ signal }) => chatApi.list(signal) });
  async function send(text: string, direct = false, attachments: ChatAttachmentInput[] = []) {
    const state = useChatStore.getState();
    if (deleting.current || useCardStore.getState().running) return false;
    // A run is in progress: the message waits in line and is sent when the run ends (all sources, same rule).
    if (state.streaming) { state.enqueue({ text, attachments }); return true; }
    let debate = false;
    try { debate = ["1", "true"].includes(localStorage.getItem("debateMode") || ""); } catch { /* Storage unavailable. */ }
    if (state.settings.folder.trim() && !direct && !attachments.length && debate && !nativeCadRequest(text)) {
      const refreshHistory = () => { void client.invalidateQueries({ queryKey: ["chats"] }); };
      await startDebate(text, refreshHistory);
      refreshHistory();
      return true;
    }
    return sendMessage(text, attachments);
  }
  function retryTurn(chatId: string, index: number) {
    const state = useChatStore.getState();
    if (index < 0 || state.id !== chatId || failedTurnIndex(state) !== index || deleting.current ||
        hasRunningChat(chatId) || useCardStore.getState().running) return;
    const message = state.messages[index];
    return sendMessage(message.content, message.attachments, undefined, index);
  }

  async function sendMessage(text: string, attachments: ChatAttachmentInput[], queuedChatId?: string, retryFrom?: number) {
    const store = queuedChatId ? chatStoreFor(queuedChatId) : useChatStore;
    if (!store) return false;
    const state = store.getState();
    const settings = state.settings;
    const mutis = settings.provider_id === "mutis";
    if (!mutis && (!settings.provider_id || !settings.model.trim())) {
      if (queuedChatId) releaseRunningChat(queuedChatId, "failed");
      store.setState({ error: chatText.selectRequired }); companionReact("error"); return false;
    }
    const source = config.data?.providers.find(item => item.id === settings.provider_id);
    const draft=nativeCadRequest(text,attachments)
      ? {token:crypto.randomUUID(),project:start({name:"Thiết kế mới",parts:[]})} : undefined;
    state.begin(text, attachments, source?.kind || "", settings.model.trim(), retryFrom);
    const current = store.getState();
    const id = current.id;
    if (!queuedChatId) trackRunningChat(id);
    const controller = new AbortController();
    controllers.set(id, controller);
    const isVisible = () => useChatStore.getState().id === id;
    if (isVisible()) setCompanionMode("thinking");
    const startedAt = Date.now();
    let usedTools = false;
    let refreshHistory = !state.id;
    try {
      if (mutis) {
        const { lead } = await mutisApi.get(controller.signal);
        const leadSource = config.data?.providers.find(item => item.id === lead.provider_id);
        chatStoreFor(id)?.getState().event("status", { provider_kind: leadSource?.kind, model: (lead.model || leadSource?.models[0] || "").trim() });
      }
      await chatApi.send({ ...settings, effort: mutis ? "default" : settings.effort, file_tools: mutis || !settings.folder.trim() ? "none" : fileToolsFor(source, settings.permission), folder: settings.folder.trim(), model: settings.model.trim(),
        chat_id: id, messages: current.messages.slice(0, -1).map((message,i)=>
          draft && i===current.messages.length-2 && message.role==="user"
            ? {...message,content:cadPrompt(draft.project.current,undefined,text,draft.token,attachments.length>0)} : message)
      }, controller.signal, (event, data) => {
        chatStoreFor(id)?.getState().event(event, data);
        if (refreshHistory) {
          refreshHistory = false;
          void client.invalidateQueries({ queryKey: ["chats"] });
        }
        if (WORKING_EVENTS.has(event)) {
          usedTools = true;
          if (isVisible() && useCompanion.getState().mode !== "working") setCompanionMode("working");
        } else if (event === "delta" && isVisible() && useCompanion.getState().mode === "working") {
          setCompanionMode("thinking");
        }
        if (event === "permission_request" && data.id) {
          void playChatSound("question");
          desktopAttention("question");
          companionReact("question");
        }
        if (event === "memory") {
          companionReact("remembered");
        }
      });
      const answer=chatStoreFor(id)?.getState().messages.at(-1);
      if(draft && !controller.signal.aborted && answer?.role==="assistant" && !answer.error){
        const command=cadPayload(answer.content,draft.token);
        openCadDraft(id,draft.token,{request:text,command},draft.project);
      }
      chatStoreFor(id)?.getState().finish();
    } catch (error: unknown) {
      chatStoreFor(id)?.getState().finish(controller.signal.aborted ? chatText.stopped : error instanceof Error ? error.message : chatText.requestError);
    } finally {
      controllers.delete(id);
      if (isVisible()) setCompanionMode(null);
      if (!controller.signal.aborted) {
        const finished = chatStoreFor(id)?.getState();
        const last = finished?.messages.at(-1);
        const hasQuestions = last?.role === "assistant" && (
          parseChatQuestions(last.content).questions.length > 0 ||
          parseDesktopGrant(last.content).kind !== "none"
        );
        const kind = hasQuestions ? "question" : "done";
        void playChatSound(kind);
        desktopAttention(kind);
        if (finished?.error) companionReact("error");
        else if (kind === "question") companionReact("question");
        else {
          const elapsed = Date.now() - startedAt;
          if (elapsed >= DONE_LONG_MIN_MS) companionReact("doneLong");
          else if (elapsed < DONE_QUICK_MAX_MS && !usedTools) companionReact("doneQuick");
          else companionReact("done");
        }
      }
      void client.invalidateQueries({ queryKey: ["chats"] });
      if (!isVisible() && settings.folder) void client.invalidateQueries({ queryKey: ["demo-files", settings.folder], exact: true });
    }
    // Next waiting message, unless the run failed or was stopped (stop empties the line).
    const finished = chatStoreFor(id)?.getState();
    const retryFailed = retryFrom !== undefined && finished?.messages.at(-1)?.error;
    const next = finished?.error || retryFailed ? undefined : finished?.dequeue();
    if (next) await sendMessage(next.text, next.attachments, id);
    else {
      const error = finished?.error || finished?.messages.at(-1)?.error;
      const stopped = controller.signal.aborted || error === chatText.stopped;
      releaseRunningChat(id, stopped ? "stopped" : error ? "failed" : "finished");
    }
    return true;
  }
  async function stop() {
    const state = useChatStore.getState();
    const { id } = state;
    if (cancelActiveCard(id)) { companionReact("stopped"); return; }
    state.clearQueue();
    const controller = controllers.get(id);
    try {
      await chatApi.stop(id);
      controller?.abort();
      if (useChatStore.getState().id === id) { setCompanionMode(null); companionReact("stopped"); }
    } catch (error: unknown) {
      chatStoreFor(id)?.setState({ error: error instanceof Error ? error.message : chatText.requestError });
    }
  }
  async function load(id: string, options?: { silent?: boolean }) {
    if (deleting.current) return;
    const request = ++loadRequest.current;
    if (useChatStore.getState().id === id) return;
    const selection = useChatStore.getState().selection;
    const current = () => !deleting.current && request === loadRequest.current && selection === useChatStore.getState().selection;
    if (restoreRunningChat(id)) { if (!options?.silent) companionReact("switchChat"); return; }
    useChatStore.setState({ error: "" });
    try {
      const record = await client.fetchQuery({ queryKey: ["chat", id], queryFn: ({ signal }) => chatApi.get(id, signal), staleTime: 0 });
      if (!current()) return;
      if (!restoreRunningChat(id)) useChatStore.getState().load(record);
      if (!options?.silent) companionReact("switchChat");
    } catch (error: unknown) {
      if (options?.silent) {
        if (error instanceof ApiError && (error.status === 404 || error.status === 400)) forgetActiveChat(id);
        return;
      }
      if (current()) useChatStore.setState({ error: error instanceof Error ? error.message : chatText.requestError });
    }
  }
  async function remove(id: string, keepData = false) {
    if (deleting.current || hasRunningChat(id) || useChatStore.getState().streaming || useCardStore.getState().running) return false;
    deleting.current = true;
    try {
      await client.cancelQueries({ queryKey: ["chat", id] });
      await chatApi.delete(id, { keepData });
      if (useChatStore.getState().id === id) useChatStore.getState().reset();
      forgetActiveChat(id);
      clearChatPreview(id);
      writeComposerDraft(id, "");
      companionReact("deleted");
      client.removeQueries({ queryKey: ["chat", id] });
      client.setQueryData<NonNullable<typeof chats.data>>(["chats"], current => current?.filter(chat => chat.id !== id));
      try { localStorage.removeItem(`ai-hub-chat-selection:${id}`); } catch { /* Storage unavailable. */ }
      await client.invalidateQueries({ queryKey: ["chats"] });
      return true;
    } catch (error: unknown) {
      useChatStore.setState({ error: error instanceof Error ? error.message : chatText.deleteFailed });
      return false;
    } finally { deleting.current = false; }
  }
  return { config, chats, send, retryTurn, stop, load, remove };
}

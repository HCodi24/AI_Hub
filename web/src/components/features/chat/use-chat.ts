import { useQuery, useQueryClient } from "@tanstack/react-query";
import { fileToolsFor } from "@/lib/agent-source";
import { spaceRequest } from "@/lib/cad/spacesift";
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
import { activeCad, clearChatPreview, continueCad, openCadDraft, previewStoreFor, updateCadFile } from "../preview/preview-file-store";
import { cadAction, cadIntent } from "../preview/cad-session";
import { drawBrief, cadPrompt, cadInspection, drawingPictures, referenceImages, cadPayload, optionalCadPayload } from "@/lib/cad/ai-cad";
import { start } from "@/lib/cad/mscad";
import { splitPreviewSelectionText } from "@/lib/preview-selection";
import { notify } from "@/components/toast/toast";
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
async function cadContext(id:string,text:string,drawing=false){
  const file=activeCad(id);
  if(!file?.project || text.startsWith("Propose MutiS CAD commands only."))return;
  const {text:request,selections}=splitPreviewSelectionText(text);
  const notes=selections.filter(s=>s.text.split(/\r?\n/)[0]==="Mô hình 3D: "+file.path);
  if(notes.length!==selections.length)return;
  const {action,context}=await cadIntent(id,file,request,notes.length>0);
  const doc=file.review?.doc??file.project.current;
  if(action==="new" || (action==="chat" && !(drawing && (doc.parts.length || doc.sketches?.length))))return;
  if(activeCad(id)!==file || !file.sessionRevision)throw Error("Phiên CAD đã thay đổi. Vui lòng thử lại.");
  const faceNote=notes.length?notes.map(n=>n.text).join("\n"):context?.face??file.faceNote;
  const partId=faceNote?.match(/^- Part ID: (.+)$/m)?.[1];
  const selected=doc.parts.find(p=>p.id===(partId??context?.selected??file.review?.focus??file.selectedId))??doc.parts[0];
  return {file,action:drawing?"edit" as const:action,context,doc,faceNote,selected,invalid:!!partId && selected?.id!==partId};
}
export function useChat() {
  const client = useQueryClient();
  const deleting = useRef(false);
  const loadRequest = useRef(0);
  const config = useQuery({ queryKey: ["config"], queryFn: ({ signal }) => configApi.get(signal) });
  const chats = useQuery({ queryKey: ["chats"], queryFn: ({ signal }) => chatApi.list(signal) });
  async function send(text: string, direct = false, attachments: ChatAttachmentInput[] = [], followup?: "auto"|"manual") {
    const state = useChatStore.getState();
    if (deleting.current || useCardStore.getState().running) return false;
    if(text.includes("Preview selection ") && !text.startsWith("Propose MutiS CAD commands only.")){
      const active=activeCad(state.id);
      const stale=splitPreviewSelectionText(text).selections.some(({text:note})=>
        note.startsWith("Mô hình 3D: mscad:v1:") && note.split(/\r?\n/)[0]!=="Mô hình 3D: "+active?.path);
      if(stale){notify("Hãy mở lại đúng tab CAD chứa mặt đã chọn.");return false;}
    }
    let context;
    try{
      context=await cadContext(state.id,text);
      if(useChatStore.getState().id!==state.id || useChatStore.getState().streaming!==state.streaming)return false;
    }catch(e){notify(String(e));return false;}
    if(context?.invalid){notify("Chi tiết đã thay đổi. Hãy chọn lại mặt.");return false;}
    if(context && state.streaming){notify("Đợi lượt hiện tại kết thúc rồi gửi lại lệnh CAD.");return false;}
    // A draft that failed to build must stay correctable from the chat.
    if(context?.action==="edit" && context.file.cadDraft && !context.file.review &&
        !previewStoreFor(state.id).getState().turns[context.file.cadDraft.token??""]?.failed){
      notify("Hãy đợi bản xem trước dựng xong rồi gửi lại.");return false;
    }
    if(context && !attachments.length && context.action!=="edit" && context.action!=="context"){
      const {file,action}=context;
      const last=state.messages.at(-1);
      const explicit=/\bcad\b/i.test(text);
      if(last?.content.includes("CAD_") || last?.model==="MutiS CAD" || explicit){
        try{
          if(action==="confirm"){
            if(file.review?.incomplete){notify("Hãy sửa các chi tiết lỗi và lưu bản nháp trong MSCAD.");return false;}
            const token=file.review?.token;
            if(!token || last?.role!=="assistant" || last.error ||
               !last.content.split(/\r?\n/).some(line=>line.trim()==="CAD_"+token)){
              notify("Không có gì chờ áp dụng: bản vẽ dựng được đã tự lưu.");return false;
            }
            await cadAction(state.id,file.path,{op:"apply",token},file);
          }else if(action==="cancel"){
            if(!file.review && !file.cadDraft){notify("Bản vẽ đã tự lưu. Nhắn “hoàn tác” để quay lại bước trước.");return false;}
            await cadAction(state.id,file.path,{op:"cancel"},file);
            updateCadFile(state.id,file.path,{cadDraft:undefined});
          }else{
            await cadAction(state.id,file.path,action==="undo"?{op:"undo",chatUndo:!explicit}:{op:"redo"},file);
          }
        }catch(e){notify(String(e));return false;}
        if(useChatStore.getState().id===state.id && useChatStore.getState().messages===state.messages){
          state.begin(text,[],"","MutiS CAD");
          state.event("delta",{text:action==="confirm"
            ?"Đã áp dụng đề xuất vào "+file.name+". Bạn có thể nhắn “hoàn tác” để quay lại."
            :action==="cancel"?"Đã bỏ đề xuất trong "+file.name+"."
            :action==="undo"?"Đã hoàn tác một bước trong "+file.name+".":"Đã làm lại một bước trong "+file.name+"."});
          state.finish();
        }
        return true;
      }
    }
    // A run is in progress: the message waits in line and is sent when the run ends (all sources, same rule).
    if (state.streaming) { state.enqueue({ text, attachments }); return true; }
    let debate = false;
    try { debate = ["1", "true"].includes(localStorage.getItem("debateMode") || ""); } catch { /* Storage unavailable. */ }
    if (state.settings.folder.trim() && !direct && !attachments.length && debate && !context) {
      const refreshHistory = () => { void client.invalidateQueries({ queryKey: ["chats"] }); };
      await startDebate(text, refreshHistory);
      refreshHistory();
      return true;
    }
    return sendMessage(text, attachments,undefined,undefined,context,undefined,followup);
  }
  function retryTurn(chatId: string, index: number) {
    const state = useChatStore.getState();
    if (index < 0 || state.id !== chatId || failedTurnIndex(state) !== index || deleting.current ||
        hasRunningChat(chatId) || useCardStore.getState().running) return;
    const message = state.messages[index];
    return sendMessage(message.content, message.attachments, undefined, index, undefined, state.drawingBrief);
  }

  async function sendMessage(text: string, attachments: ChatAttachmentInput[], queuedChatId?: string, retryFrom?: number, routed?:Awaited<ReturnType<typeof cadContext>>, draw?: string, followup?: "auto"|"manual", inspect?:string[]) {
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
    let session:Awaited<ReturnType<typeof cadContext>>;
    try{
      // A drawing signal requests geometry. Only an explicit separate drawing starts empty.
      const context=routed??((retryFrom!==undefined || queuedChatId) && activeCad(state.id)
        ? await cadContext(state.id,text,!!draw) : undefined);
      if((context?.action==="edit" || context?.action==="context") && attachments.every(a=>a.mime.startsWith("image/"))){
        if(context.invalid)throw Error("Vùng chọn CAD không còn hợp lệ.");
        if(context.faceNote!==context.file.faceNote){
          await cadAction(state.id,context.file.path,{op:"select",selected:context.selected?.id,face:context.faceNote},context.file);
          const file=activeCad(state.id);
          if(file?.path!==context.file.path || file.project!==context.file.project)throw Error("Đã đổi dự án CAD.");
          context.file=file;
        }
        session=context;
      }
      if(store.getState().id!==state.id || store.getState().streaming!==state.streaming)return false;
    }catch(e){
      if(queuedChatId)releaseRunningChat(queuedChatId,"failed");
      notify(String(e));return false;
    }
    state.begin(text, attachments, source?.kind || "", settings.model.trim(), retryFrom, draw);
    const current = store.getState();
    const id = current.id;
    if (!queuedChatId) trackRunningChat(id);
    const controller = new AbortController();
    controllers.set(id, controller);
    const isVisible = () => useChatStore.getState().id === id;
    if (isVisible()) setCompanionMode("thinking");
    const startedAt = Date.now();
    let usedTools = false;
    let requested:string[]|undefined;
    let refreshHistory = !state.id;
    const originalCad=activeCad(id);
    // Keep the file object unchanged so the incoming command can still check its revision.
    const editingPath=session && (session.action==="edit" || draw) ? session.file.path : undefined;
    const preview=editingPath ? previewStoreFor(id) : undefined;
    preview?.setState({editingCadPath:editingPath,open:true});
    const drawRequest = () => {
      const reply = chatStoreFor(id)?.getState().messages.at(-1);
      return !draw && !text.startsWith("Propose MutiS CAD commands only.") && !controller.signal.aborted && reply?.role === "assistant" && !reply.error ? drawBrief(reply.content) : undefined;
    };
    try {
      const draft=session || draw
        ? {token:crypto.randomUUID(),project:session?.file.project??start({name:"Thiết kế mới",parts:[]})} : undefined;
      if (mutis) {
        const { lead } = await mutisApi.get(controller.signal);
        const leadSource = config.data?.providers.find(item => item.id === lead.provider_id);
        chatStoreFor(id)?.getState().event("status", { provider_kind: leadSource?.kind, model: (lead.model || leadSource?.models[0] || "").trim() });
      }
      // A picture sent before the "which tool" answer is still the reference for a new drawing.
      const reference=draw?referenceImages(current.messages.slice(0,-1)):[];
      // A change asked in words alone: an API model has not seen the drawing's picture since then. CLI sessions keep it.
      const pictures=session && !attachments.length
        ? drawingPictures(current.messages.slice(0,-1),previewStoreFor(id).getState().turns,session.file.path) : [];
      const earlier=source?.kind.endsWith("_cli")?[]:pictures;
      const fromPicture=attachments.some(a=>a.mime.startsWith("image/")) || reference.length>0 ||
        (pictures.length>0 && /(?:theo|so với|dựa vào|như) (?:hình|ảnh)|reference (?:image|photo)/i.test(text));
      const space=followup??(draft?spaceRequest(text,fromPicture):undefined);
      await chatApi.send({ ...settings, effort: mutis ? "default" : settings.effort, file_tools: mutis || !settings.folder.trim() ? "none" : fileToolsFor(source, settings.permission), folder: settings.folder.trim(), model: settings.model.trim(),
        chat_id: id, cad_space: space, earlier_image_ids: pictures.length && !earlier.length ? pictures.map(p=>p.id) : undefined,
        messages: current.messages.slice(0, -1).map((message,i)=>
          draft && i===current.messages.length-2 && message.role==="user"
            ? {...message,attachments:message.attachments?.length?message.attachments:earlier.length?earlier:reference,content:cadPrompt(session?.doc??draft.project.current,session?.selected,draw?text+"\nDrawing brief: "+draw:text,draft.token,
              earlier.length?"earlier":attachments.length>0 || reference.length>0,session?.faceNote,session?.context,inspect)} : message)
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
      if(drawRequest() && activeCad(id)!==originalCad)throw Error("Đã đổi bản vẽ. Hãy gửi lại yêu cầu trong đúng tab.");
      if(draft && !controller.signal.aborted && answer?.role==="assistant" && !answer.error){
        const command=session && !draw?optionalCadPayload(answer.content,draft.token):cadPayload(answer.content,draft.token);
        if(session){
          const ids=cadInspection(command,session.doc,!!inspect);
          if(ids){
            const file=activeCad(id);
            if(file?.path!==session.file.path || file.sessionRevision!==session.file.sessionRevision)
              throw Error("Phiên CAD đã thay đổi. Vui lòng thử lại.");
            requested=ids;
          }else if(command)continueCad(id,session.file,{request:text,command,token:draft.token,base:session.doc,space},session.selected?.id,session.faceNote);
        }else {
          if(!command || typeof command!=="object" || !("op" in command))throw Error("Lệnh CAD không hợp lệ.");
          if(command.op==="error")throw Error("message" in command && typeof command.message==="string" ? command.message : "AI chưa tạo được lệnh CAD.");
          openCadDraft(id,draft.token,{request:draw??text,command,space},draft.project);
        }
      }
      chatStoreFor(id)?.getState().finish();
    } catch (error: unknown) {
      const reason=error instanceof Error ? error.message : chatText.requestError;
      chatStoreFor(id)?.getState().finish(controller.signal.aborted ? chatText.stopped : draw ? "Không thể bắt đầu dựng hình. "+reason : reason);
    } finally {
      if(preview?.getState().editingCadPath===editingPath)preview?.setState({editingCadPath:undefined});
      controllers.delete(id);
      if (isVisible()) setCompanionMode(null);
      if (!controller.signal.aborted && !drawRequest() && !requested) {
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
    const wanted = drawRequest();
    const next = finished?.error || retryFailed || wanted || requested ? undefined : finished?.dequeue();
    // The same message again, now as a drawing request: the reply that only signalled it is replaced.
    if (wanted && finished) await sendMessage(text, attachments, id, current.messages.length - 2, session, wanted);
    else if (requested && session && finished && !finished.error && !controller.signal.aborted)
      await sendMessage(text, attachments, id, finished.messages.length - 2, session, undefined, followup, requested);
    else if (next) await sendMessage(next.text, next.attachments, id);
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

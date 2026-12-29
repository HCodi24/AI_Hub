import { forwardRef, memo, useCallback, useMemo, useState, type HTMLAttributes, type Ref } from "react";
import { Virtuoso } from "react-virtuoso";
import { EmptyState } from "@/components/empty-state/empty-state";
import { ScrollArea } from "@/components/scroll-area";
import { chatChoices } from "@/lib/chat-choices";
import { cadChatText, hasEarlierPicture, cadRepairNote, cadToken, replayCad } from "@/lib/cad/ai-cad";
import { deserialize, start } from "@/lib/cad/mscad";
import { cadDeleted, cadDraftPath, openCadDraft, openCadFile, previewStoreFor } from "../preview/preview-file-store";
import { useStore } from "zustand";
import { Button } from "@/components/button/button";
import { Spinner } from "@/components/spinner/spinner";
import { Box } from "lucide-react";
import { parseChatQuestions } from "@/lib/chat-questions";
import { chatApi } from "@/apis/chat.api";
import { notify } from "@/components/toast/toast";
import { chatText } from "@/text/chat";
import { ChatMessage } from "./chat-message";
import { chatStoreFor, failedTurnIndex, useChatStore } from "./chat-store";
import { useCardStore } from "./card-store";
import { TesterActivity } from "./activity/tester-activity";
import { describeCadActivity } from "./activity/chat-activity";
import { WebTestView } from "./web-test-view/web-test-view";
import { DesktopGrantCard } from "./desktop-grant-card/desktop-grant-card";
import { parseDesktopGrant } from "./desktop-grant-card/parse-desktop-grant";
import { ApprovalCard } from "./question/approval-card";
import { ChatQuestions } from "./question/chat-questions";
import { PermissionRetry } from "./question/permission-retry";
import { QuickReplies, type SendReply } from "./question/quick-replies";
import { TurnNavigator } from "./turn-navigator";
import { useChatScrollFollow } from "./use-chat-scroll-follow";
import styles from "./chat-screen.module.css";

/** Virtuoso scroller adapter: renders the shared themed ScrollArea and drops Virtuoso's context prop. */
const Scroller = forwardRef<HTMLDivElement, HTMLAttributes<HTMLDivElement> & { context?: unknown }>(function Scroller(
  { context: _context, ...props },
  ref,
) {
  return <ScrollArea ref={ref as Ref<HTMLElement>} {...props} />;
});

/** Live Tester cards ride in the scroller footer: visible at once, outside every message's Activity list. */
const Footer = () => <div className={styles.listFooter} data-chat-virtuoso-footer><WebTestView /><TesterActivity /></div>;

/** Stable module-level components map so Virtuoso does not remount its scroller on every render. */
const SCROLL_COMPONENTS = { Scroller, Footer };

type MessageListActions = { send: SendReply; retryTurn: (chatId: string, index: number) => void; taskBoardEnabled: boolean };

const MessageRow = memo(function MessageRow({ index, send, retryTurn, taskBoardEnabled }: MessageListActions & { index: number }) {
  const raw = useChatStore(s => s.messages[index]);
  const idle = useChatStore(s => !s.streaming);
  const id = useChatStore(s => s.id);
  const canRetry = useChatStore(s => !s.drawingBrief && s.messages[index]?.role === "user" && failedTurnIndex(s) === index);
  const drawing = useChatStore(s => Boolean(s.drawingBrief) && s.streaming && index === s.messages.length - 1);
  const retryDrawing = useChatStore(s => s.drawingBrief && index === s.messages.length - 1 ? failedTurnIndex(s) : -1);
  const retrying = useChatStore(s => s.retryingIndex === index);
  const cardRunning = useCardStore(s => Boolean(s.running));
  const streaming = useChatStore(s => s.streaming && index === s.messages.length - 1);
  const message = useMemo(() => {
    if (!raw) return raw;
    const content = cadChatText(raw.content, raw.role === "user", streaming);
    // The app sent the drawing's picture along again: do not show it as if the user had attached it here.
    if (raw.role === "user" && hasEarlierPicture(raw.content)) return { ...raw, content, attachments: [] };
    return content === raw.content ? raw : { ...raw, content };
  }, [raw, streaming]);
  const latest = useChatStore(s => index === s.messages.length - 1);
  const status = useChatStore(s => s.streaming && index === s.messages.length - 1 ? s.status : undefined);
  const questions = useMemo(() => message?.role === "assistant" ? parseChatQuestions(message.content).questions : [], [message?.role, message?.content]);
  const desktopGrant = useMemo(() => message?.role === "assistant" ? parseDesktopGrant(message.content) : { kind: "none" as const, text: "" }, [message?.role, message?.content]);
  const canReply = message?.role === "assistant" && !streaming && !message.error && !message.plan_id && !message.debate_id;
  const denied = useChatStore(s => latest && !s.streaming ? s.denied : null);
  const approval = useChatStore(s => latest ? s.approval : null);
  const askedText = useChatStore(s => s.messages[index - 1]?.role === "user" ? s.messages[index - 1].content : "");
  const cad = useMemo(() => !streaming && raw?.role === "assistant" && !raw.error
    ? replayCad(raw.content) : undefined, [raw, streaming]);
  const token = useMemo(() => !streaming && raw?.role === "assistant" ? cadToken(raw.content) : undefined, [raw, streaming]);
  const turn = useStore(previewStoreFor(id), s => token ? s.turns[token] : undefined);
  const building = useStore(previewStoreFor(id), s => token && s.cadBuild?.token === token ? s.cadBuild : undefined);
  const editing = useStore(previewStoreFor(id), s => streaming && !!s.editingCadPath);
  const deleted = token && cadDeleted(turn?.path ?? cadDraftPath(id, token));
  const directCad = askedText.startsWith("Propose MutiS CAD commands only.") && askedText.includes("CAD_");
  const followUp = directCad && cadRepairNote(askedText);
  const cadActivity = drawing || editing || (streaming && directCad)
    ? {label:followUp ? "Đang "+followUp : editing ? "Đang chuẩn bị chỉnh sửa" : "Đang chuẩn bị bản vẽ",running:true}
    : building?.progress && !deleted ? {label:building.progress,running:true}
    : describeCadActivity(turn,!!building,!!deleted) ?? (cad ? {label:"Đã nhận lệnh vẽ"} : undefined);
  function reopenCad() {
    if (!token) return;
    const own = cadDraftPath(id, token);
    const path = turn?.path ?? own;
    if (cadDeleted(path)) return;
    try {
      const saved = localStorage.getItem(path);
      const project = saved ? deserialize(saved) : start({ name: "Thiết kế mới", parts: [] });
      // An edit belongs to the drawing it changed, only a new drawing can be replayed from its reply.
      if (path !== own || !cad) openCadFile(id, { path, name: project.current.name + ".mscad", project });
      else openCadDraft(id, cad.token, { command: cad.command, request: cadChatText(askedText, true, false), repaired:true }, project);
    } catch {
      notify("Không đọc được bản nháp đã lưu. MutiS đã giữ nguyên dữ liệu.");
    }
  }
  const nextUserMessage = useChatStore(s => s.messages[index + 1]?.role === "user" ? s.messages[index + 1].content : undefined);
  const hideQuestion = latest && canReply && !approval && !(denied && askedText)
    && questions.length === 0 && desktopGrant.kind === "none" && chatChoices(message.content).length > 0;
  const undo = async () => {
    const after = message?.undo?.after;
    if (!after) return;
    try {
      const report = await chatApi.undo(id, index, after);
      chatStoreFor(id)?.setState(state => ({ messages: state.messages.map((item, at) => at === index ? { ...item, undo: null } : item) }));
      notify(chatText.undone(report.restored.length, report.skipped));
    } catch (error: unknown) {
      notify(error instanceof Error ? error.message : chatText.requestError);
    }
  };
  const repairNote = raw?.role === "user" ? cadRepairNote(raw.content) : undefined;
  // The reply right after it is still being written.
  const repairing = useChatStore(s => s.streaming && index === s.messages.length - 2);
  if (repairNote) return <p role="status" className={styles.cadRepair}>
    {repairing && <Spinner />}MutiS {repairing ? "đang" : "đã"} tự nhờ AI {repairNote}
  </p>;
  return message ? <ChatMessage onUndo={idle ? undo : undefined} onFix={idle ? text => void send(text) : undefined} message={message} chatId={id} streaming={streaming} latest={latest} status={status} taskBoardEnabled={taskBoardEnabled}
    cadActivity={cadActivity}
    cadAction={deleted ? <p className={styles.cadBuilt}>Bản vẽ đã bị xóa.</p>
      : drawing ? <p role="status" className={styles.cadRepair}><Spinner />Đang chuẩn bị mô hình 3D với MSCAD…</p>
      : retryDrawing >= 0 ? <div>
        {!message.error && <p role="alert" className={styles.cadFailed}>Yêu cầu chưa được chuyển sang MSCAD.</p>}
        <Button size="sm" disabled={cardRunning} onClick={() => retryTurn(id, retryDrawing)}>Thử dựng lại</Button>
      </div>
      : (cad || turn) && <div>
      {turn?.text && <p role="status" className={turn.failed ? styles.cadFailed : styles.cadBuilt}>{turn.stopped ? "" : turn.failed ? (turn.text.startsWith("Bản nháp ·") ? "" : "Chưa dựng được: ") : turn.saved ? "Đã vẽ và lưu: " : "Đã dựng: "}{turn.text}</p>}
      <Button size="sm" onClick={reopenCad}><Box size={16} />Mở lại bản vẽ</Button>
    </div>}
    hideQuestion={hideQuestion} onRetry={canRetry || retrying ? () => retryTurn(id, index) : undefined} retryDisabled={retrying || cardRunning}
    replies={message.role === "assistant" && approval ? <ApprovalCard key={approval.id} id={approval.id} command={approval.command} />
      : message.role === "assistant" && denied && askedText ? <PermissionRetry key={`${id}:${index}:denied`} need={denied} text={askedText} send={send} />
      : canReply && desktopGrant.kind !== "none"
      ? <DesktopGrantCard key={`${id}:${index}:desktop-grant`} cardKey={`${id}:${index}`} parsed={desktopGrant} send={send} active={latest && !streaming} chatId={id} followUpText={nextUserMessage} />
      : canReply && questions.length > 0
      ? <ChatQuestions key={`${id}:${index}`} questions={questions} send={send} active={latest && !streaming} chatId={id} />
      : latest && canReply ? <QuickReplies key={`${id}:${index}`} content={message.content} send={send} /> : undefined} /> : null;
});
export const MessageList = memo(function MessageList({ send, retryTurn, taskBoardEnabled }: MessageListActions) {
  const count = useChatStore(s => s.messages.length);
  const id = useChatStore(s => s.id);
  const selection = useChatStore(s => s.selection);
  return count ? <SessionMessageList key={`${id}:${selection}`} count={count} send={send} retryTurn={retryTurn} taskBoardEnabled={taskBoardEnabled} /> : <EmptyState />;
});

function SessionMessageList({ count, send, retryTurn, taskBoardEnabled }: MessageListActions & { count: number }) {
  const [activeIndex, setActiveIndex] = useState(count - 1);
  const { virtuosoRef, scrollerRef, pauseFollow, itemsRendered } = useChatScrollFollow(count);
  const selectTurn = useCallback((index: number) => {
    const virtuoso = virtuosoRef.current;
    if (!virtuoso) return;
    pauseFollow();
    virtuoso.scrollToIndex({ index, align: "start", behavior: "smooth" });
  }, [pauseFollow, virtuosoRef]);
  // Keep Virtuoso's size-change auto-follow disabled so reader intent controls every follow action.
  return <>
    <Virtuoso ref={virtuosoRef} scrollerRef={scrollerRef} className={styles.scroller}
      totalCount={count} followOutput={false} initialTopMostItemIndex={{ index: "LAST", align: "end" }}
      components={SCROLL_COMPONENTS} itemsRendered={itemsRendered}
      rangeChanged={({ startIndex, endIndex }) => {
        setActiveIndex(endIndex === count - 1 ? count - 1 : startIndex);
      }}
      itemContent={index => <MessageRow index={index} send={send} retryTurn={retryTurn} taskBoardEnabled={taskBoardEnabled} />} />
    <TurnNavigator activeIndex={activeIndex} onSelect={selectTurn} />
  </>;
}

import { create, createStore, type StateCreator, type StoreApi } from "zustand";
import { ChatMessageSchema, PermissionSchema, type ChatAttachmentInput, type ChatMessage, type ChatRecord, type ChatRequest, type ChatSummary, type CheckerActivity, type StreamData, type TaskRow } from "@/schema/chat.schema";
import { moveNewChatDraft, readComposerDraft, writeComposerDraft } from "@/lib/composer-draft";
import { rememberRecentFolder } from "@/lib/recent-folders";
import { chatText } from "@/text/chat";
import { drawBrief } from "@/lib/cad/ai-cad";
import { clearChatPreview, openReplyPreview, saveDraftPreview } from "../preview/preview-file-store";
type Settings = Omit<ChatRequest, "chat_id" | "messages">;
type ModelSelection = Pick<Settings, "provider_id" | "model"> & Partial<Pick<Settings, "permission">>;
/** One live Tester card: a check that is running (or failed) beside the conversation, never inside a chat message. */
export type LiveChecker = {
  id: string; title: string; attempt: number; model: string; provider_name: string;
  state: "running" | "failed" | "stopped";
  /** Latest meaningful checker lines, oldest first, bounded. */
  progress: string[];
};
/** Retained progress lines per card: enough to see what Tester is doing, never an unbounded log. */
const MAX_CHECKER_PROGRESS = 6;
/** Sources whose "turn" event opens a new reply: must match `turn_provider` in src/api/chat/events/mod.rs. */
const TURN_PROVIDERS = new Set(["codex_cli", "claude_cli", "antigravity_cli", "anthropic", "openai_compat", "deepseek", "deepseek_agent"]);
/** Applies one `checker_activity` event to the cards: start/progress/error merge by id, done removes only that card. */
export function applyCheckerActivity(cards: LiveChecker[], activity: CheckerActivity): LiveChecker[] {
  if (activity.phase === "done") return cards.filter(card => card.id !== activity.id);
  const index = cards.findIndex(card => card.id === activity.id);
  const base: LiveChecker = index >= 0 ? cards[index] : {
    id: activity.id, title: activity.title, attempt: activity.attempt, model: activity.model,
    provider_name: activity.provider_name || "Người kiểm tra", state: "running", progress: [],
  };
  const next: LiveChecker = {
    ...base,
    title: activity.title || base.title, attempt: activity.attempt || base.attempt,
    model: activity.model || base.model, provider_name: activity.provider_name || base.provider_name,
    state: activity.phase === "error" ? "failed" : base.state === "failed" ? "failed" : "running",
  };
  if (activity.text) next.progress = [...base.progress, activity.text].slice(-MAX_CHECKER_PROGRESS);
  return index >= 0 ? cards.map((card, at) => at === index ? next : card) : [...cards, next];
}
/** A card still running when the stream ends will never move again: mark it instead of leaving it spinning. */
function stopCheckers(cards: LiveChecker[]): LiveChecker[] {
  return cards.map(card => card.state === "running" ? { ...card, state: "stopped" } : card);
}
export type QueuedMessage = { text: string; attachments: ChatAttachmentInput[] };
type ChatOutcome = "finished" | "failed";
type ChatState = {
  id: string; messages: ChatMessage[]; settings: Settings; streaming: boolean; drawer: boolean;
  status: StreamData; error: string; initialized: boolean;
  selection: number;
  draftChatId: string;
  draftText: string;
  runningChats: ChatSummary[];
  unseenChatOutcomes: { id: string; outcome: ChatOutcome }[];
  /** Live task board of the current MutiS run. Archived snapshots live on assistant messages. */
  tasks: TaskRow[];
  /** Live Tester checks, keyed by the checker's own id and independent of messages, status and tasks. */
  checkers: LiveChecker[];
  /** Messages typed while a run is in progress; each is sent, in order, once the run ends. */
  queue: QueuedMessage[];
  retryingIndex: number | null;
  /** Kept locally while MSCAD starts and for a manual retry if startup fails. */
  drawingBrief?: string;
  /** Set when the run was blocked by the chat's permission; cleared by the next run or chat switch. */
  denied: "write" | "full" | null;
  /** A command the run is waiting on: the user allows or refuses it from a card. */
  approval: { id: string; command: string } | null;
  /** True only for chat sessions where the user explicitly opened SolidCraft from the composer. */
  cadLinked: boolean;
  enqueue: (item: QueuedMessage) => void; dequeue: () => QueuedMessage | undefined; unqueue: (index: number) => void; clearQueue: () => void;
  linkSolidcraft: () => void;
  configure: (settings: Partial<Settings>) => void;
  initialize: (folder: string, provider_id: string, model: string) => void;
  setDraftText: (text: string) => void;
  setDraftFolder: (folder: string, selection: number) => void;
  load: (chat: ChatRecord) => void; reset: () => void;
  begin: (text: string, attachments?: ChatAttachmentInput[], initialProvider?: string, initialModel?: string, retryFrom?: number, drawingBrief?: string) => void;
  event: (event: string, data: StreamData) => void;
  finish: (error?: string) => void; setDrawer: (open: boolean) => void;
};
const defaults: Settings = { provider_id: "", model: "", folder: "", permission: "write", effort: "medium", file_tools: "none", dev_chat: false };
const DRAFT_ID = "draft";
export const ACTIVE_CHAT_KEY = "ai-hub-active-chat";
const SOLIDCRAFT_CHATS_KEY = "ai-hub-solidcraft-chats";
function readSolidcraftChats(): string[] {
  try {
    const raw: unknown = JSON.parse(sessionStorage.getItem(SOLIDCRAFT_CHATS_KEY) || "[]");
    return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === "string" && Boolean(item)) : [];
  } catch { return []; }
}
const solidcraftChats = new Set<string>(readSolidcraftChats());
function rememberSolidcraftChat(id: string) {
  if (!id) return;
  solidcraftChats.add(id);
  try { sessionStorage.setItem(SOLIDCRAFT_CHATS_KEY, JSON.stringify([...solidcraftChats])); } catch { /* Storage unavailable. */ }
}
function isSolidcraftLinked(id: string): boolean {
  return Boolean(id) && solidcraftChats.has(id);
}
export function failedTurnIndex({ id, messages, streaming, denied, drawingBrief }: ChatState): number {
  const reply = messages.at(-1);
  if (!id || streaming || denied || reply?.role !== "assistant" || (!reply.error && !drawingBrief) || reply.error === chatText.stopped) return -1;
  const index = messages.findLastIndex(message => message.role !== "assistant");
  return messages[index]?.role === "user" && messages.slice(index + 1).every(message => !message.plan_id && !message.debate_id) ? index : -1;
}

export function canChangeDraftFolder(state: ChatState): boolean {
  return !state.draftChatId && !state.streaming && state.messages.length === 0 && !state.settings.dev_chat;
}
function readModelSelection(id: string): ModelSelection | undefined {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(`ai-hub-chat-selection:${id}`) || "null");
    if (typeof value !== "object" || value === null) return;
    const selection = value as Partial<ModelSelection>;
    if (typeof selection.provider_id !== "string" || typeof selection.model !== "string") return;
    const permission = PermissionSchema.safeParse(selection.permission);
    return { provider_id: selection.provider_id, model: selection.model,
      ...(permission.success ? { permission: permission.data } : {}) };
  } catch { return; }
}
function saveModelSelection(id: string, settings: ModelSelection) {
  try { localStorage.setItem(`ai-hub-chat-selection:${id}`, JSON.stringify(settings)); } catch { /* Storage unavailable. */ }
}
function rememberActiveChat(id: string) {
  try {
    if (id) sessionStorage.setItem(ACTIVE_CHAT_KEY, id);
    else sessionStorage.removeItem(ACTIVE_CHAT_KEY);
  } catch { /* Storage unavailable. */ }
  try {
    if (id) localStorage.setItem(ACTIVE_CHAT_KEY, id);
    else localStorage.removeItem(ACTIVE_CHAT_KEY);
  } catch { /* Storage unavailable. */ }
}
export function readRememberedActiveChat(): string | null {
  try {
    const tabChat = sessionStorage.getItem(ACTIVE_CHAT_KEY);
    if (tabChat) return tabChat;
  } catch { /* Storage unavailable. */ }
  try {
    return localStorage.getItem(ACTIVE_CHAT_KEY);
  } catch {
    return null;
  }
}
export function forgetActiveChat(id: string) {
  if (solidcraftChats.delete(id)) {
    try { sessionStorage.setItem(SOLIDCRAFT_CHATS_KEY, JSON.stringify([...solidcraftChats])); } catch { /* Storage unavailable. */ }
  }
  try {
    if (sessionStorage.getItem(ACTIVE_CHAT_KEY) === id) sessionStorage.removeItem(ACTIVE_CHAT_KEY);
  } catch { /* Storage unavailable. */ }
  try {
    if (localStorage.getItem(ACTIVE_CHAT_KEY) === id) localStorage.removeItem(ACTIVE_CHAT_KEY);
  } catch { /* Storage unavailable. */ }
  useChatStore.setState(state => ({
    unseenChatOutcomes: state.unseenChatOutcomes.filter(chat => chat.id !== id),
  }));
}
const parkedChats = new Map<string, StoreApi<ChatState>>();

const createChatState: StateCreator<ChatState> = (set, get) => ({
  id: "", messages: [], settings: defaults, streaming: false, drawer: false, status: {}, error: "", initialized: false, selection: 0, runningChats: [], tasks: [], checkers: [], queue: [], denied: null, approval: null,
  draftChatId: "", draftText: "", retryingIndex: null, cadLinked: false,
  unseenChatOutcomes: [],
  linkSolidcraft: () => set(state => {
    if (state.id) rememberSolidcraftChat(state.id);
    return { cadLinked: true };
  }),
  setDraftText: (draftText) => set(state => {
    writeComposerDraft(state.draftChatId, draftText);
    return { draftText };
  }),
  setDraftFolder: (folder, selection) => {
    const state = get();
    if (state.selection === selection && canChangeDraftFolder(state)) state.configure({ folder });
  },
  enqueue: (item) => set(state => ({ queue: [...state.queue, item] })),
  dequeue: () => { const [next, ...rest] = get().queue; if (next) set({ queue: rest }); return next; },
  unqueue: (index) => set(state => ({ queue: state.queue.filter((_, i) => i !== index) })),
  clearQueue: () => set({ queue: [] }),
  configure: (settings) => set((state) => {
    const next = { ...state.settings, ...settings };
    if (settings.folder && !next.dev_chat && canChangeDraftFolder(state)) rememberRecentFolder(settings.folder);
    saveModelSelection(state.id || DRAFT_ID, next);
    return { settings: next };
  }),
  initialize: (folder, provider_id, model) => set((state) => {
    if (state.initialized) return {};
    const selected = readModelSelection(DRAFT_ID);
    return { initialized: true, settings: { ...state.settings, folder: state.settings.folder || folder,
      provider_id: selected?.provider_id ?? provider_id, model: selected?.model ?? model,
      permission: selected?.permission ?? state.settings.permission } };
  }),
  // Chats created by a plan or debate have no source of their own: keep the one currently selected.
  load: (chat) => {
    rememberActiveChat(chat.id);
    set((state) => {
      const selected = readModelSelection(chat.id);
      // The legacy MutiS marker still identifies saved chats whose provider is stored as the resolved lead.
      const mutis = !selected && chat.mutis_level ? { provider_id: "mutis", model: "" } : undefined;
      const settings = {
        provider_id: selected?.provider_id ?? mutis?.provider_id ?? (chat.provider_id || state.settings.provider_id),
        model: selected?.model ?? mutis?.model ?? (chat.provider_id ? chat.model : state.settings.model),
        folder: chat.folder, permission: selected?.permission ?? chat.permission,
        effort: chat.effort === "default" ? "medium" as const : chat.effort,
        file_tools: chat.file_tools, dev_chat: chat.dev_chat,
      };
      saveModelSelection(chat.id, settings);
      // A saved signal without a follow-up can be retried, never auto-run on load.
      const last = chat.messages.at(-1);
      return { id: chat.id, messages: chat.messages, settings, streaming: false, status: {}, tasks: [], checkers: [], queue: [], denied: null, approval: null, error: "", drawer: false, initialized: true, selection: state.selection + 1,
        drawingBrief: last?.role === "assistant" && !last.error ? drawBrief(last.content) : undefined,
        unseenChatOutcomes: state.unseenChatOutcomes.filter(item => item.id !== chat.id),
        draftChatId: chat.id, draftText: readComposerDraft(chat.id), retryingIndex: null, cadLinked: isSolidcraftLinked(chat.id) };
    });
  },
  reset: () => {
    rememberActiveChat("");
    set((state) => {
      const settings = { ...state.settings, dev_chat: false };
      saveModelSelection(DRAFT_ID, settings);
      return { id: "", messages: [], streaming: false, status: {}, tasks: [], checkers: [], queue: [], denied: null, approval: null, error: "", drawer: false, settings, selection: state.selection + 1,
        draftChatId: "", draftText: readComposerDraft(""), retryingIndex: null, drawingBrief: undefined, cadLinked: false };
    });
  },
  begin: (text, attachments = [], initialProvider = "", initialModel = "", retryFrom, drawingBrief) => set((state) => {
    const id = state.id || crypto.randomUUID();
    if (!state.id) saveModelSelection(id, state.settings);
    const history = retryFrom === undefined
      ? [...state.messages, ChatMessageSchema.parse({ role: "user", content: text, attachments })]
      : state.messages.slice(0, retryFrom + 1);
    return { id, streaming: true, drawingBrief, status: {}, tasks: [], checkers: [], denied: null, approval: null, error: "", retryingIndex: retryFrom ?? null,
      messages: [...history,
        ChatMessageSchema.parse({ role: "assistant", content: "", provider: initialProvider, model: initialModel })] };
  }),
  event: (event, data) => set((state) => {
    if (event === "turn") {
      const provider = data.provider_kind;
      if (!provider || !TURN_PROVIDERS.has(provider)) return {};
      const last = state.messages.at(-1);
      const empty = last?.role === "assistant" && !last.content && !last.reasoning && !last.logs.length &&
        !last.diff && !last.files.length && !last.tasks?.length && !last.attachments.length && last.error == null && last.plan_id == null && last.debate_id == null;
      const model = data.model || "";
      const status = { ...state.status, provider_kind: provider, provider_name: data.provider_name || provider,
        model, role: data.role, idle_s: 0, last_activity: "" };
      if (data.same_message === true && last?.role === "assistant" && !empty &&
        last.provider === provider && last.model.trim() === model.trim()) {
        if (!last.content || last.content.endsWith("\n\n")) return { status };
        return { messages: [...state.messages.slice(0, -1), { ...last, content: last.content + "\n\n" }], status };
      }
      // A new turn starts a fresh reply: the placeholder's previous identity is dropped, never inferred from settings.
      const next = ChatMessageSchema.parse({ role: "assistant", content: "", provider, model });
      return { messages: empty ? [...state.messages.slice(0, -1), next] : [...state.messages, next], status };
    }
    if (event === "heartbeat") return { status: { ...state.status, ...data } };
    if (event === "permission_denied") return { denied: data.need ?? null, approval: null };
    if (event === "permission_request") return data.id ? { denied: null, approval: { id: data.id, command: data.command ?? "" } } : {};
    if (event === "tasks") return { tasks: data.tasks ?? [] };
    if (event === "task_snapshot") {
      const messages = [...state.messages];
      const last = messages.at(-1);
      if (last?.role === "assistant" && data.tasks) messages[messages.length - 1] = { ...last, tasks: data.tasks };
      return { tasks: data.tasks ?? state.tasks, messages };
    }
    // Live Tester cards are handled before any trailing-message update: a checker event never touches the
    // streaming worker's message, and a worker event never touches a card.
    if (event === "checker_activity") {
      return data.checker_activity ? { checkers: applyCheckerActivity(state.checkers, data.checker_activity) } : {};
    }
    if (event === "status") {
      const last = state.messages.at(-1);
      // The selected provider seeds the assistant identity; backend status may replace that prediction.
      const provider = data.provider_kind && last?.role === "assistant" && state.streaming ? data.provider_kind : undefined;
      // The model is stamped on the reply that is actually streaming; heartbeats never relabel it.
      const model = data.model && last?.role === "assistant" ? data.model : undefined;
      const messages = last && (provider || model)
        ? [...state.messages.slice(0, -1), { ...last, ...(provider ? { provider } : {}), ...(model ? { model } : {}) }]
        : state.messages;
      return { status: { ...state.status, ...data }, messages };
    }
    const messages = [...state.messages];
    const last = messages[messages.length - 1];
    if (!last) return {};
    const message = { ...last };
    if (event === "delta") message.content += data.text || "";
    if (event === "reasoning") message.reasoning += data.text || "";
    if (event === "log" || event === "memory") {
      message.log_offsets = [...(message.log_offsets ?? message.logs.map(() => message.content.length)), message.content.length];
    }
    if (event === "log") message.logs = [...message.logs, data.text || ""];
    if (event === "memory") message.logs = [...message.logs, [data.scope, data.status, data.action].filter(Boolean).join(" · ")];
    if (event === "diff") message.diff = data.text || "";
    if (event === "files") message.files = data.files || [];
    if (event === "undo") message.undo = data.undo;
    if (event === "checks") message.checks = { ok: Boolean(data.ok), unverified: Boolean(data.unverified), checks: data.checks || [] };
    if (event === "error") message.error = data.text;
    messages[messages.length - 1] = message;
    return { messages };
  }),
  // A row still waiting or busy when the stream ends will never move again (stopped, or the connection dropped).
  finish: (error = "") => set((state) => {
    const tasks = state.tasks.map(task => ["waiting", "coding", "checking", "fixwait", "fixing"].includes(task.state) ? { ...task, state: "stopped" } : task);
    return { streaming: false, approval: null, error, tasks, checkers: stopCheckers(state.checkers), retryingIndex: null,
      drawingBrief: (error || state.messages.at(-1)?.error) ? state.drawingBrief : undefined,
      messages: state.messages.map((message, index) => {
        if (index !== state.messages.length - 1 || message.role !== "assistant") return message;
        return { ...message, ...(tasks.length ? { tasks } : {}), ...(error ? { error } : {}) };
      }) };
  }),
  setDrawer: (drawer) => set({ drawer }),
});

export const useChatStore = create(createChatState);

// Save the live view before switching away. Each parked store has its own actions and receives
// subsequent stream events even when another chat is visible.
useChatStore.subscribe((state, previous) => {
  if (state.id !== previous.id) parkedChats.get(previous.id)?.setState(chatSnapshot(previous));
  if (state.selection !== previous.selection) clearChatPreview("");
  else if (state.id && !previous.id) {
    saveDraftPreview(state.id);
    if (state.cadLinked) rememberSolidcraftChat(state.id);
  }
  syncReplyPreview(state, previous);
});

function syncReplyPreview(state: ChatState, previous: ChatState) {
  if (!state.id || state.id !== previous.id || !previous.streaming || state.streaming) return;
  const reply = state.messages.findLast(message => message.role === "assistant");
  if (reply) openReplyPreview(state.id, reply.content);
}

function chatSnapshot({ id, messages, settings, streaming, status, error, tasks, checkers, queue, denied, approval, retryingIndex, drawingBrief, cadLinked }: ChatState) {
  return { id, messages, settings, streaming, status, error, tasks, checkers, queue, denied, approval, retryingIndex, drawingBrief, cadLinked };
}

export function trackRunningChat(id: string) {
  rememberActiveChat(id);
  const parked = createStore(createChatState);
  parked.subscribe(syncReplyPreview);
  parkedChats.set(id, parked);
  useChatStore.setState(state => {
    // Only a started conversation takes ownership. Attachments can assign an ID before the first send.
    if (!state.draftChatId) moveNewChatDraft(id, state.draftText);
    if (!state.settings.dev_chat) rememberRecentFolder(state.settings.folder);
    return {
      draftChatId: id,
      runningChats: [{
        id, title: state.messages.find(message => message.role === "user")?.content.trim().slice(0, 80) ?? "",
        folder: state.settings.folder, dev_chat: state.settings.dev_chat, updated_at: Date.now() / 1000,
      }, ...state.runningChats],
    };
  });
}

export function releaseRunningChat(id: string, outcome: ChatOutcome | "stopped") {
  if (!parkedChats.delete(id)) return;
  useChatStore.setState(state => ({
    runningChats: state.runningChats.filter(chat => chat.id !== id),
    unseenChatOutcomes: state.id === id || outcome === "stopped"
      ? state.unseenChatOutcomes
      : [...state.unseenChatOutcomes.filter(chat => chat.id !== id), { id, outcome }],
  }));
}

export function hasRunningChat(id?: string) {
  return id === undefined ? parkedChats.size > 0 : parkedChats.has(id);
}

export function chatStoreFor(id: string) {
  return useChatStore.getState().id === id ? useChatStore : parkedChats.get(id);
}

export function restoreRunningChat(id: string) {
  const store = chatStoreFor(id);
  if (!store || !hasRunningChat(id)) return false;
  rememberActiveChat(id);
  useChatStore.setState(state => ({
    ...chatSnapshot(store.getState()), drawer: false, initialized: true, selection: state.selection + 1,
    draftChatId: id, draftText: readComposerDraft(id),
  }));
  return true;
}

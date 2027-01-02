import { createStore, type StoreApi } from "zustand";

import type { History, Project } from "@/lib/cad/mscad";

export type CadDraft={request:string;command:unknown;token?:string;base?:Project;restored?:CadReview;repaired?:boolean;space?:"auto"|"manual"};
export type CadReview={token:string;request:string;doc:Project;focus:string;incomplete?:boolean;expected?:number[];expectedPart?:string;past?:Project[];future?:Project[]};
export type PreviewFile = { path: string; name: string; assembly?: boolean; project?: History; cadDraft?:CadDraft;
  galleryRestore?:{doc:Project;partial:boolean};
  sourcePath?: string;
  selectedId?:string; faceNote?:string; review?:CadReview; sessionRevision?:string;
  /** How far the last chat drawing is from its own size estimate, shown while that version is on screen. */
  miss?:{text:string;history?:History} };

/** Which drawing a chat reply belongs to, and how building it went. Keyed by the reply's CAD token. */
export type CadTurn={path:string;text?:string;failed?:boolean;saved?:boolean;looked?:boolean;repairAttempts?:number;
  stopped?:"cancel"|"switch"|"closed"|"chat"|"changed"};

export type ComponentPreviewSource = { folder: string; file: string; url: string };

type PreviewView = {
  turns: Record<string,CadTurn>;
  /** Only the running job owns this marker. Never restore it from chat history. */
  cadBuild?: {token:string;progress?:string};
  editingCadPath?: string;
  /** Tracks the source file behind the current component preview URL so Reload can rebuild it. */
  componentSource?: ComponentPreviewSource | null;
  files: PreviewFile[];
  active: string | null;
  open: boolean;
  url: string;
};

export type PreviewState = PreviewView & {
  openFile: (file: PreviewFile) => void;
  closeFile: (path: string) => void;
  setActive: (path: string | null) => void;
  setOpen: (open: boolean) => void;
  setUrl: (url: string) => void;
};

const emptyPreview: PreviewView = { turns: {}, files: [], active: null, open: false, url: "" };
const stores = new Map<string | null, StoreApi<PreviewState>>();
const openKey = (id: string | null) => id === null ? "ai-hub-preview-open" : `ai-hub-chat-preview-open:${id}`;
const turnsKey = (id: string | null) => `ai-hub-chat-cad-turns:${id ?? ""}`;
const urlKey = (id: string | null) => id === null ? "ai-hub-preview-url:" : `ai-hub-chat-preview-url:${id}`;

// null is the standalone Preview screen, while an empty id is the unsent chat.
export function previewStoreFor(id: string | null) {
  const existing = stores.get(id);
  if (existing) return existing;

  let initial = emptyPreview;
  if (id !== "") {
    try {
      initial = { ...emptyPreview, open: localStorage.getItem(openKey(id)) === "1", url: localStorage.getItem(urlKey(id)) ?? "",
        turns: JSON.parse(localStorage.getItem(turnsKey(id)) ?? "{}") };
    } catch { /* Storage unavailable. */ }
  }
  const store = createStore<PreviewState>((set) => ({
    ...initial,
    openFile: (file) => set((state) => {
      if (file.project && cadDeleted(file.path)) return state;
      const existing = state.files.find(item => item.path === file.path || item.sourcePath === file.path);
      return { files: existing ? state.files : [...state.files, file], active: existing?.path ?? file.path, open: true };
    }),
    closeFile: (path) => set((state) => {
      const index = state.files.findIndex((file) => file.path === path);
      if (index === -1) return state;
      const files = state.files.filter((file) => file.path !== path);
      const active = state.active === path ? (files[index - 1] ?? files[index])?.path ?? null : state.active;
      return { files, active };
    }),
    setActive: (active) => set({ active }),
    setOpen: (open) => set({ open }),
    setUrl: (url) => set({ url }),
  }));
  if (id !== "") store.subscribe((state, previous) => {
    try {
      if (state.open !== previous.open) localStorage.setItem(openKey(id), state.open ? "1" : "0");
      if (state.url !== previous.url) localStorage.setItem(urlKey(id), state.url);
      if (state.turns !== previous.turns) localStorage.setItem(turnsKey(id), JSON.stringify(state.turns));
    } catch { /* Storage unavailable. */ }
  });
  stores.set(id, store);
  return store;
}

export const cadDraftPath=(id:string,token:string)=>"mscad:v1:"+id+":"+token;
export const thumbKey = (path:string) => "mscad-thumb-z:" + path;
const deletedPrefix = "mscad-deleted:";
const deletedPaths = new Set<string>();
const deletionListeners = new Set<(path:string)=>void>();

export function cadDeleted(path:string) {
  if (deletedPaths.has(path)) return true;
  try { return localStorage.getItem(deletedPrefix + path) === "1"; }
  catch { return false; }
}

export function onCadDeleted(listener:(path:string)=>void) {
  deletionListeners.add(listener);
  return () => { deletionListeners.delete(listener); };
}

function closeDeletedDrawing(path:string) {
  deletedPaths.add(path);
  for (const [id, store] of stores) {
    store.getState().closeFile(path);
    // Retain only the mapping so an edit reply cannot replay as a separate drawing.
    const turns = { ...store.getState().turns };
    let changed = false;
    for (const [token, turn] of Object.entries(turns)) {
      if (turn.path === path) { turns[token] = { path }; changed = true; }
    }
    const token = path.split(":")[3];
    if (id && token && path === cadDraftPath(id, token)) {
      turns[token] = { path };
      changed = true;
    }
    if (changed) store.setState({ turns });
  }
  for (const listener of deletionListeners) listener(path);
}

export function forgetCadDrawing(path:string) {
  if (!path.startsWith("mscad:v1:")) throw Error("Đường dẫn bản vẽ không hợp lệ.");
  try {
    localStorage.removeItem(thumbKey(path));
    localStorage.removeItem("mscad-thumb:" + path);
    localStorage.removeItem(path);
    localStorage.setItem(deletedPrefix + path, "1");
  } finally {
    closeDeletedDrawing(path);
  }
}

if (typeof window !== "undefined") window.addEventListener?.("storage", event => {
  if (event.key?.startsWith(deletedPrefix + "mscad:v1:") && event.newValue === "1")
    closeDeletedDrawing(event.key.slice(deletedPrefix.length));
});

// Imported files need a private draft key for CAD sessions and autosave.
export function importCadTab(id: string | null, sourcePath: string, project: History) {
  const path = "mscad:v1:" + crypto.randomUUID();
  previewStoreFor(id).setState(state => ({
    files: state.files.map(file => file.path === sourcePath ? { ...file, sourcePath, path, project } : file),
    active: state.active === sourcePath ? path : state.active,
  }));
}

export function activeCad(id:string){
  const state=previewStoreFor(id).getState();
  return state.files.find(f=>f.path===state.active && f.project);
}

export function updateCadFile(id:string|null,path:string,patch:Partial<PreviewFile>){
  previewStoreFor(id).setState(state=>({
    files:state.files.map(f=>f.path===path?{...f,...patch}:f)
  }));
}

/** Every chat drawing starts with the same project name, so it goes by its first part instead. */
export const drawingName=({name,parts}:Project)=>name==="Thiết kế mới"&&parts.length?parts[0].name:name;

/** The drawing list and what it opens share one tab: the just-opened file takes the place of `from`. */
export function takeTab(id:string|null,from:string){
  previewStoreFor(id).setState(({files,active})=>{
    const next=files.find(f=>f.path===active);
    if(!next || next.path===from || !files.some(f=>f.path===from))return {};
    return {files:files.filter(f=>f!==next).map(f=>f.path===from?next:f)};
  });
}

export function recordCadTurn(id:string|null,token:string,turn:CadTurn){
  if(cadDeleted(turn.path))return;
  previewStoreFor(id).setState(state=>({turns:{...state.turns,[token]:{...state.turns[token],...turn}}}));
}

export function continueCad(id:string,base:PreviewFile,draft:CadDraft,selectedId?:string,faceNote?:string){
  const current=activeCad(id);
  if(!current?.project || current.path!==base.path || current.project!==base.project ||
    current.sessionRevision!==base.sessionRevision || current.cadDraft!==base.cadDraft || current.selectedId!==base.selectedId)
    throw Error("Dự án hoặc vùng chọn đã đổi. Hãy gửi lại yêu cầu CAD.");
  // The last proposal stays: the backend builds on it until a new one is staged.
  updateCadFile(id,base.path,{cadDraft:draft,selectedId,faceNote});
  if(draft.token)recordCadTurn(id,draft.token,{path:base.path});
  previewStoreFor(id).getState().setOpen(true);
}

export function blankCadHistory({current,past,future}:History){
  return !current.parts.length && !current.sketches?.length && !past.length && !future.length &&
    !current.sheet && !current.bindings?.length && !Object.keys(current.parameters??{}).length;
}

// An empty tab without a draft is reopened, so the backend can restore its pending proposal.
export function openCadFile(id:string|null,file:PreviewFile & {project:History}){
  const store=previewStoreFor(id);
  const existing=store.getState().files.find(f=>f.path===file.path);
  if(existing?.project && !existing.cadDraft && !existing.review?.incomplete && !existing.galleryRestore &&
      store.getState().editingCadPath!==file.path && blankCadHistory(existing.project)){
    store.getState().closeFile(file.path);
  }
  store.getState().openFile(file);
}

export function openCadDraft(id:string,token:string,draft:CadDraft,project:NonNullable<PreviewFile["project"]>){
  const path=cadDraftPath(id,token);
  const applied=project.current.parts.length>0 || project.past.length>0 || project.future.length>0;
  recordCadTurn(id,token,{path});
  openCadFile(id,{path,name:project.current.name+".mscad",project,cadDraft:applied?undefined:{...draft,token}});
}

export function clearChatPreview(id: string) {
  stores.delete(id);
  if (id) {
    try {
      localStorage.removeItem(openKey(id));
      localStorage.removeItem(urlKey(id));
      localStorage.removeItem(turnsKey(id));
    } catch { /* Storage unavailable. */ }
  }
}

export function saveDraftPreview(id: string) {
  const draft = stores.get("")?.getState();
  if (draft) {
    const { files, active, open, url } = draft;
    previewStoreFor(id).setState({ files, active, open, url });
    clearChatPreview("");
  }
}

/** An address the iframe may open: http(s) only, `host:port` and `/path` accepted as shorthand. */
export function safePreviewUrl(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  if (/^["']|^[a-zA-Z]:[\\/]|^\\\\/.test(text)) return null;
  const hasScheme = /^https?:\/\//i.test(text);
  const isHostPort = /^[\w.-]+:\d+/.test(text);
  const isRootPath = text.startsWith("/") && !text.startsWith("//");
  if (!hasScheme && !isHostPort && !isRootPath) return null;
  try {
    const url = new URL(isHostPort ? `http://${text}` : text, window.location.origin);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch { return null; }
}

export function openReplyPreview(id: string, reply: string) {
  const target = /^preview:\s*(\S+)\s*$/im.exec(reply)?.[1];
  if (!target || !safePreviewUrl(target)) return;
  // A reply opens the panel once per chat: a saved open state means the user has already seen it, so a closed panel stays closed.
  let seen = false;
  try { seen = localStorage.getItem(openKey(id)) !== null; } catch { /* Storage unavailable. */ }
  previewStoreFor(id).setState(seen ? { url: target } : { url: target, open: true });
}

import { createStore, type StoreApi } from "zustand";

export type CadDraft={request:string;command:unknown};
export type PreviewFile = { path: string; name: string; assembly?: boolean; project?: import("@/lib/cad/mscad").History; cadDraft?:CadDraft };

type PreviewView = {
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

const emptyPreview: PreviewView = { files: [], active: null, open: false, url: "" };
const stores = new Map<string | null, StoreApi<PreviewState>>();
const openKey = (id: string | null) => id === null ? "ai-hub-preview-open" : `ai-hub-chat-preview-open:${id}`;
const urlKey = (id: string | null) => id === null ? "ai-hub-preview-url:" : `ai-hub-chat-preview-url:${id}`;

// null is the standalone Preview screen, while an empty id is the unsent chat.
export function previewStoreFor(id: string | null) {
  const existing = stores.get(id);
  if (existing) return existing;

  let initial = emptyPreview;
  if (id !== "") {
    try {
      initial = { ...emptyPreview, open: localStorage.getItem(openKey(id)) === "1", url: localStorage.getItem(urlKey(id)) ?? "" };
    } catch { /* Storage unavailable. */ }
  }
  const store = createStore<PreviewState>((set) => ({
    ...initial,
    openFile: (file) => set((state) => ({
      files: state.files.some((item) => item.path === file.path) ? state.files : [...state.files, file],
      active: file.path,
      open: true,
    })),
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
    } catch { /* Storage unavailable. */ }
  });
  stores.set(id, store);
  return store;
}

export const cadDraftPath=(id:string,token:string)=>"mscad:v1:"+id+":"+token;

export function openCadDraft(id:string,token:string,draft:CadDraft,project:NonNullable<PreviewFile["project"]>){
  const store=previewStoreFor(id);
  const path=cadDraftPath(id,token);
  const existing=store.getState().files.find(f=>f.path===path);
  const applied=project.current.parts.length>0 || project.past.length>0 || project.future.length>0;
  if(existing?.project && !existing.cadDraft && !existing.project.current.parts.length &&
      !existing.project.past.length && !existing.project.future.length && !existing.project.current.sketches?.length){
    store.getState().closeFile(path);
  }
  store.getState().openFile({path,name:project.current.name+".mscad",project,cadDraft:applied?undefined:draft});
}

export function clearChatPreview(id: string) {
  stores.delete(id);
  if (id) {
    try {
      localStorage.removeItem(openKey(id));
      localStorage.removeItem(urlKey(id));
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

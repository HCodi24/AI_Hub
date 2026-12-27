import { createContext, useEffect, useState, type Dispatch, type SetStateAction } from "react";
import { previewStoreFor } from "./preview-file-store";

type Mode = "split" | "model" | "history" | "collapsed";
export const ModelWorkspace = createContext<{
  mode: Mode;
  inspectorSlot: HTMLDivElement | null;
  setMode: Dispatch<SetStateAction<Mode>>;
} | null>(null);

export function useModelWorkspace(chatId: string | null) {
  const [inspectorSlot, setInspectorSlot] = useState<HTMLDivElement | null>(null);
  const [mode, setMode] = useState<Mode>("split");
  const expanded = mode !== "split";
  useEffect(() => {
    if (!expanded) return;
    const exit = () => setMode("split");
    const desktop = window.matchMedia("(min-width: 768px)");
    const store = previewStoreFor(chatId);
    const unsubscribe = store.subscribe((next, prev) => {
      if (!next.open || next.active !== prev.active) exit();
    });
    const escape = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing) return;
      if (document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return;
      exit();
    };
    if (!store.getState().open || !store.getState().active || !desktop.matches) exit();
    desktop.addEventListener("change", exit);
    window.addEventListener("keydown", escape);
    return () => {
      unsubscribe();
      desktop.removeEventListener("change", exit);
      window.removeEventListener("keydown", escape);
    };
  }, [expanded, chatId]);
  return { mode, setMode, inspectorSlot, setInspectorSlot };
}

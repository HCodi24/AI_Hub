import { create } from "zustand";

const OPEN_KEY = "ai-hub-terminal-open";

export function readTerminalOpen(): boolean {
  try { return localStorage.getItem(OPEN_KEY) === "1"; }
  catch { return false; }
}

function writeTerminalOpen(open: boolean) {
  try { localStorage.setItem(OPEN_KEY, open ? "1" : "0"); }
  catch { /* storage unavailable: keep it in memory only */ }
}

export type QueuedTerminalCommand = { id: number; command: string };

let nextCommandId = 1;

export const useTerminalStore = create<{
  open: boolean;
  pending: QueuedTerminalCommand | null;
  setOpen(open: boolean): void;
  runCommand(command: string): void;
  consumePending(id: number): void;
}>((set) => ({
  open: false,
  pending: null,
  setOpen: (open) => {
    writeTerminalOpen(open);
    set({ open });
  },
  runCommand: (command) => {
    writeTerminalOpen(true);
    set({ open: true, pending: { id: nextCommandId++, command } });
  },
  consumePending: (id) => set((state) => (state.pending?.id === id ? { pending: null } : state)),
}));

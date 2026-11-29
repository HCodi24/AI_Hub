import { create } from "zustand";

export type PreviewFile = { path: string; name: string };

type PreviewFileState = {
  files: PreviewFile[];
  active: string | null;
  openFile: (file: PreviewFile) => void;
  closeFile: (path: string) => void;
  setActive: (path: string | null) => void;
};

export const usePreviewFileStore = create<PreviewFileState>((set) => ({
  files: [],
  active: null,
  openFile: (file) => set((state) => ({
    files: state.files.some((f) => f.path === file.path)
      ? state.files
      : [...state.files, file],
    active: file.path,
  })),
  closeFile: (path) => set((state) => {
    const idx = state.files.findIndex((f) => f.path === path);
    if (idx === -1) return state;
    const files = state.files.filter((f) => f.path !== path);
    const active = state.active === path
      ? (files[idx - 1] ?? files[idx])?.path ?? null
      : state.active;
    return { files, active };
  }),
  setActive: (active) => set({ active }),
}));

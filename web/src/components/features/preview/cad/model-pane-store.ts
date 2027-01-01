import { create } from "zustand";
import { persist } from "zustand/middleware";
import { ApiError } from "@/lib/http";
import { StepReferenceError } from "@/lib/cad/load-model";
import type { DisplayMode } from "@/lib/cad/model-viewer";
import { previewText as t } from "@/text/preview";

export const useAppearance = create<{ mode: DisplayMode; background: string; treeOpen?: boolean }>()(
  persist(() => ({ mode: "Original" as DisplayMode, background: "auto" }), { name: "mutis:cad-appearance" }),
);

export const useMotionQuality = create<{ keepSharp: boolean; toggle: () => void }>()(
  persist(set => ({
    keepSharp: false,
    toggle: () => set(state => ({ keepSharp: !state.keepSharp })),
  }), { name: "mutis:cad-motion-quality" }),
);

export type LoadState =
  | { status: "loading"; done?: number; total?: number; failed?: number }
  | { status: "cancelled" }
  | { status: "error"; message: string }
  | { status: "ready"; parts: number; size: [number, number, number]; unit: "mm" | null; brep: boolean };

export function loadErrorMessage(error: unknown) {
  if (error instanceof StepReferenceError) return error.message;
  if (error instanceof ApiError) {
    if (error.status === 404) return error.message || t.model.backendOutdated;
    return error.message;
  }
  if (error instanceof Error && /webgl/i.test(error.message)) return t.model.webglUnavailable;
  return t.model.loadFailed;
}

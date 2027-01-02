import { create } from "zustand";
import { componentPreviewApi } from "@/apis/component-preview.api";
import { useChatStore } from "@/components/features/chat/chat-store";
import { previewStoreFor } from "@/components/features/preview/preview-file-store";
import { notify } from "@/components/toast/toast";
import { previewText as t } from "@/text/preview";

export function normalizePreviewKey(file: string): string {
  return file.trim().replace(/\\/g, "/").toLowerCase();
}

export interface PreviewAuthorRun {
  file: string;
  controller: AbortController;
  providerId: string;
  model: string;
  startedAt: number;
}

interface PreviewAuthorState {
  running: Record<string, PreviewAuthorRun>;
  errors: Record<string, string>;
  setError: (file: string, message: string | null) => void;
}

export const usePreviewAuthorStore = create<PreviewAuthorState>((set) => ({
  running: {},
  errors: {},
  setError: (file, message) => {
    const key = normalizePreviewKey(file);
    set((state) => {
      const next = { ...state.errors };
      if (message) next[key] = message;
      else delete next[key];
      return { errors: next };
    });
  },
}));

const inflight = new Map<string, Promise<void>>();

export function isAuthoringFile(file: string): boolean {
  return Boolean(usePreviewAuthorStore.getState().running[normalizePreviewKey(file)]);
}

export function cancelAuthorPreview(file: string): void {
  const key = normalizePreviewKey(file);
  const run = usePreviewAuthorStore.getState().running[key];
  if (!run) return;
  run.controller.abort();
}

/** Has a hidden AI run write sample data for `file`, then shows the page in the preview panel of `storeId`. Deduplicates per file. */
export function authorPreview(file: string, storeId: string | null): Promise<void> {
  const key = normalizePreviewKey(file);
  const existing = inflight.get(key);
  if (existing) {
    notify(t.dataUiAlreadyRunning);
    return existing;
  }

  const { folder, provider_id, model } = useChatStore.getState().settings;
  const controller = new AbortController();
  const run: PreviewAuthorRun = {
    file,
    controller,
    providerId: provider_id,
    model,
    startedAt: Date.now(),
  };
  usePreviewAuthorStore.setState((state) => {
    const errors = { ...state.errors };
    delete errors[key];
    return { running: { ...state.running, [key]: run }, errors };
  });

  const job = (async () => {
    try {
      const built = await componentPreviewApi.author(folder, file, provider_id, model, controller.signal);
      previewStoreFor(storeId).setState({
        url: built.url,
        open: true,
        active: null,
        componentSource: { folder, file, url: built.url },
      });
    } catch (error) {
      if (error instanceof DOMException && error.name === "AbortError") {
        notify(t.dataUiCancelled);
        return;
      }
      const message = error instanceof Error ? error.message : t.invalid;
      usePreviewAuthorStore.getState().setError(file, message);
      throw error;
    } finally {
      inflight.delete(key);
      usePreviewAuthorStore.setState((state) => {
        const running = { ...state.running };
        delete running[key];
        return { running };
      });
    }
  })();

  inflight.set(key, job);
  return job;
}

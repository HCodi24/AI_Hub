import { componentPreviewApi } from "@/apis/component-preview.api";
import { useChatStore } from "@/components/features/chat/chat-store";
import { previewStoreFor } from "@/components/features/preview/preview-file-store";

/** Has a hidden AI run write sample data for `file`, then shows the page in the preview panel of `storeId`. */
export async function authorPreview(file: string, storeId: string | null): Promise<void> {
  const { folder, provider_id, model } = useChatStore.getState().settings;
  const built = await componentPreviewApi.author(folder, file, provider_id, model);
  previewStoreFor(storeId).setState({ url: `${window.location.origin}${built.url}`, open: true, active: null });
}

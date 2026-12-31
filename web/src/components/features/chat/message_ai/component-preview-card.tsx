import { Card } from "@/components/surface/surface";
import { useState } from "react";
import { componentPreviewApi } from "@/apis/component-preview.api";
import { Button } from "@/components/button/button";
import { previewTarget } from "@/lib/component-preview";
import { previewStoreFor } from "../../preview/preview-file-store";
import { previewText as t } from "@/text/preview";
import { chatText } from "@/text/chat";
import styles from "./component-preview-card.module.css";

type Status = { kind: "idle" } | { kind: "building" } | { kind: "done"; ms: number } | { kind: "error"; message: string };

/** A screen the AI wrote as a small entry: bundled on demand with the project's sources, then shown in the preview panel. */
export function ComponentPreviewCard({ entry, root, folder, chatId }: { entry: string; root: string; folder: string; chatId: string }) {
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const open = async () => {
    setStatus({ kind: "building" });
    try {
      const built = await componentPreviewApi.build(folder, entry, root);
      // The panel treats a localhost address like any dev server (same frame, same element picker).
      previewStoreFor(chatId).setState({ url: built.url, open: true, active: null });
      setStatus({ kind: "done", ms: built.ms });
      // Remember it for the file it shows, so the file viewer can render it again without an AI turn.
      const target = previewTarget(entry);
      if (target) void componentPreviewApi.save(folder, target, entry, root).catch(() => undefined);
    } catch (error) {
      setStatus({ kind: "error", message: error instanceof Error ? error.message : chatText.requestError });
    }
  };
  return (
    <Card className={styles.card}>
      <div className={styles.row}>
        <span className={styles.title}>{t.componentTitle}</span>
        <Button variant="primary" size="sm" disabled={status.kind === "building" || !folder} onClick={() => void open()}>
          {status.kind === "building" ? t.componentBuilding : t.componentOpen}
        </Button>
      </div>
      {!folder ? <p className={styles.note}>{t.componentNoFolder}</p> : null}
      {status.kind === "done" ? <p className={styles.note}>{t.componentDone(status.ms)}</p> : null}
      {status.kind === "error" ? <pre role="alert" className={styles.error}>{status.message}</pre> : null}
    </Card>
  );
}

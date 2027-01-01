import { useEffect, useRef } from "react";
import { Play } from "lucide-react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { devApi } from "@/apis/dev.api";
import { Button } from "@/components/button/button";
import { notify } from "@/components/toast/toast";
import { isComponentPreview } from "@/lib/component-preview";
import { previewText as t } from "@/text/preview";
import styles from "../preview-panel.module.css";

// Consecutive "not running" polls (~3s each) before the server counts as really down and the frame reloads on the next up.
const DOWN_POLLS_BEFORE_RELOAD = 3;

export function ServerStatus({
  address,
  folder,
  dev,
  onUp,
}: {
  address: URL | null;
  folder: string;
  dev: boolean;
  onUp: () => void;
}) {
  const client = useQueryClient();
  const hostname = address?.hostname;
  // A built screen is served by the app itself: there is no project server to report on or stop.
  const host = isComponentPreview(address)
    ? null
    : hostname === "localhost" ? "localhost"
    : hostname === "127.0.0.1" ? "ipv4"
    : hostname === "[::1]" ? "ipv6"
    : null;
  const port = Number(address?.port || (address?.protocol === "https:" ? 443 : 80));
  const own = !address || (port === 7880 && (host === "localhost" || host === "ipv4"));
  const managed = own ? dev : host !== null && folder !== "";
  const server = useQuery({
    queryKey: own && managed ? ["preview-server"] : ["preview-server", host, port],
    enabled: managed || host !== null,
    queryFn: ({ signal }) => own && managed
      ? devApi.previewServer(signal)
      : devApi.localPreviewStatus(port, host ?? "localhost", signal),
    refetchInterval: 3000,
  });
  const running = server.isError ? undefined : server.data?.running;
  const updatedAt = server.dataUpdatedAt;
  const downPolls = useRef(0);
  const countedAt = useRef(0);
  const wasDown = useRef(false);
  const run = useMutation({
    mutationFn: (action: "start" | "stop") => devApi.previewServerAction(action, own ? undefined : { port, folder }),
    onSuccess: data => {
      client.setQueryData(own ? ["preview-server"] : ["preview-server", host, port], data);
      // Stopping, or starting a stopped server, is deliberate: the next up must reload the frame.
      wasDown.current = true;
    },
    onError: error => notify(error instanceof Error ? error.message : t.invalid),
  });
  useEffect(() => {
    if (running === undefined) return;
    if (running) {
      if (wasDown.current) onUp();
      wasDown.current = false;
      downPolls.current = 0;
      return;
    }
    // One count per poll result, not per render.
    if (countedAt.current === updatedAt) return;
    countedAt.current = updatedAt;
    downPolls.current += 1;
    if (downPolls.current >= DOWN_POLLS_BEFORE_RELOAD) wasDown.current = true;
  }, [running, updatedAt, onUp]);
  if (!managed && !host) return null;
  const owned = server.data?.owned === true;
  const canStop = owned || running === true;
  const label = server.isError ? t.serverUnknown : running === undefined ? t.serverChecking
    : managed && owned && !running ? t.starting : running ? t.serverRunning : t.serverStopped;
  const hostLabel = address ? `${hostname}:${port}` : t.server(7880);
  const actionLabel = canStop ? t.stop : t.start;
  const title = managed ? `${hostLabel} · ${label} — ${actionLabel}` : `${hostLabel} · ${label} — ${t.serverControlUnavailable}`;
  return <>
    <span className="sr-only" role="status">{hostLabel} · {label}</span>
    <Button variant="plain" type="button" className={styles.serverBtn} data-on={running || undefined}
      aria-label={`${hostLabel} · ${label}. ${actionLabel}`} title={title}
      disabled={!managed || !server.data || run.isPending}
      onClick={() => run.mutate(canStop ? "stop" : "start")}>
      {canStop ? <span className={styles.stopIcon} data-running={running || undefined} /> : <Play size={13} fill="currentColor" />}
    </Button>
    <span className={`${styles.dot} ${styles.serverDot}`} data-on={running || undefined} title={`${hostLabel} · ${label}`} aria-hidden="true" />
  </>;
}

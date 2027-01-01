import { Input } from "@/components/input/input";
import { useCallback, useContext, useEffect, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { Box, ExternalLink, FlaskConical, Fullscreen, Minimize, Minus, Monitor, MousePointerClick, PanelRight, Play, Plus, RotateCw, Smartphone, Tablet, X } from "lucide-react";
import { z } from "zod";
import { useStore } from "zustand";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { configApi } from "@/apis/config.api";
import { devApi } from "@/apis/dev.api";
import { demoApi } from "@/apis/demo.api";
import { Button } from "@/components/button/button";
import { IconButton } from "@/components/icon-button/icon-button";
import { notify } from "@/components/toast/toast";
import { useChatStore } from "@/components/features/chat/chat-store";
import { useWebTestActive, useWebTestFrame } from "@/components/features/chat/web-test-view/web-test-view";
import { ApiError, http, parseResponse } from "@/lib/http";
import { MODEL_FILE } from "@/lib/cad/load-model";
import { registerLocalModel } from "@/lib/cad/local-model-cache";
import { ProjectList, ProjectPane, openProjectFile, projectsPath } from "../cad-editor/project-pane";
import { previewText as t } from "@/text/preview";
import { authorPreview } from "@/lib/preview-author";
import { isComponentPreview } from "@/lib/component-preview";
import { FilePane } from "./browser/file-pane";
import { ModelWorkspace } from "./cad/model-workspace";
import { previewStoreFor, safePreviewUrl } from "./preview-file-store";
import { PreviewTabs } from "./preview-tabs";
import styles from "./preview-panel.module.css";
import titlebar from "../chat/titlebar-toggle.module.css";

const WIDTH_KEY = "ai-hub-preview-width";
const MIN_WIDTH = 320;
const CHAT_MIN_WIDTH = 360;
const DEFAULT_WIDTH = 560;
const KEY_STEP = 24;
const ZOOM_KEY = "ai-hub-preview-zoom";
const ZOOM_STEPS = [0.25, 0.33, 0.5, 0.67, 0.75, 0.8, 0.9, 1, 1.1, 1.25, 1.5, 1.75, 2];
type ViewportMode = "desktop" | "tablet" | "mobile";
const VIEWPORTS: { id: ViewportMode; label: string; icon: typeof Monitor }[] = [
  { id: "desktop", label: t.viewportDesktop, icon: Monitor },
  { id: "tablet", label: t.viewportTablet, icon: Tablet },
  { id: "mobile", label: t.viewportMobile, icon: Smartphone },
];
// Consecutive "not running" polls (~3s each) before the server counts as really down and the frame reloads on the next up.
const DOWN_POLLS_BEFORE_RELOAD = 3;

const PickedSchema = z.object({ url: z.string(), selector: z.string(), text: z.string(), css: z.record(z.string(), z.string()), html: z.string() });
const PreviewProxySchema = z.object({ port: z.number().int().min(1).max(65535) });
const RegionSchema = z.object({
  kind: z.literal("region"), url: z.string(), width: z.number(), height: z.number(), total: z.number(),
  items: z.array(z.object({
    selector: z.string(), text: z.string(), css: z.record(z.string(), z.string()), html: z.string(),
    at: z.object({ left: z.number(), top: z.number(), width: z.number(), height: z.number() }),
  })),
});

const read = (key: string) => { try { return localStorage.getItem(key) ?? ""; } catch { return ""; } };
const write = (key: string, value: string) => { try { localStorage.setItem(key, value); } catch { /* storage unavailable: keep it in memory only */ } };

function parseLocalFileInput(raw: string, folder?: string): { path: string; name: string } | null {
  let cleaned = raw.trim();
  if (!cleaned) return null;
  if ((cleaned.startsWith('"') && cleaned.endsWith('"')) || (cleaned.startsWith("'") && cleaned.endsWith("'"))) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  if (/^file:\/\//i.test(cleaned)) {
    try {
      const parsed = new URL(cleaned);
      let pathname = decodeURIComponent(parsed.pathname);
      if (/^\/[a-zA-Z]:/.test(pathname)) pathname = pathname.slice(1);
      cleaned = pathname.replace(/\//g, "\\");
    } catch {
      return null;
    }
  }
  const isAbsWindows = /^[a-zA-Z]:[\\/]/.test(cleaned) || /^\\\\[^\\]/.test(cleaned);
  const isAbsPosix = cleaned.startsWith("/") && !cleaned.startsWith("//");
  if (isAbsWindows || isAbsPosix) {
    const name = cleaned.split(/[\\/]/).filter(Boolean).pop() || cleaned;
    return { path: cleaned, name };
  }
  if (folder && MODEL_FILE.test(cleaned) && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(cleaned)) {
    const sep = folder.includes("\\") ? "\\" : "/";
    const full = `${folder.replace(/[\\/]+$/, "")}${sep}${cleaned.replace(/^\.[\\/]/, "")}`;
    const name = cleaned.split(/[\\/]/).filter(Boolean).pop() || cleaned;
    return { path: full, name };
  }
  return null;
}

function demoSize(bytes: number) {
  const kb = bytes / 1024;
  if (kb >= 1024) return `${(kb / 1024).toFixed(1)} MB`;
  if (kb >= 1) return `${kb.toFixed(1)} KB`;
  return `${bytes} B`;
}

function ServerStatus({ address, folder, dev, onUp }: { address: URL | null; folder: string; dev: boolean; onUp: () => void }) {
  const client = useQueryClient();
  const hostname = address?.hostname;
  // A built screen is served by the app itself: there is no project server to report on or stop.
  const host = isComponentPreview(address) ? null : hostname === "localhost" ? "localhost" : hostname === "127.0.0.1" ? "ipv4" : hostname === "[::1]" ? "ipv6" : null;
  const port = Number(address?.port || (address?.protocol === "https:" ? 443 : 80));
  const own = !address || (port === 7880 && (host === "localhost" || host === "ipv4"));
  const managed = own ? dev : host !== null && folder !== "";
  const server = useQuery({
    queryKey: own && managed ? ["preview-server"] : ["preview-server", host, port],
    enabled: managed || host !== null,
    queryFn: ({ signal }) => own && managed ? devApi.previewServer(signal) : devApi.localPreviewStatus(port, host ?? "localhost", signal),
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

/** Preview of the page being edited. */
export function PreviewPanel({ standalone = false }: { standalone?: boolean }) {
  const { data: devStatus } = useQuery({
    queryKey: ["dev-status"],
    queryFn: ({ signal }) => devApi.status(signal),
  });
  const dev = devStatus?.dev === true;
  const folder = useChatStore(s => s.settings.folder);
  const chatId = useChatStore(s => s.id);
  const { files, active, open, url, editingCadPath, setOpen, setUrl, setActive, closeFile } = useStore(previewStoreFor(standalone ? null : chatId));
  const client = useQueryClient();
  const { data: demoFiles } = useQuery({
    queryKey: ["demo-files", folder],
    queryFn: ({ signal }) => demoApi.list(folder, signal),
    enabled: Boolean(folder),
    refetchOnWindowFocus: false,
  });
  useEffect(() => {
    if (!folder) return;
    const refreshDemoFiles = () => {
      void client.invalidateQueries({ queryKey: ["demo-files", folder], exact: true });
    };
    window.addEventListener("focus", refreshDemoFiles);
    return () => window.removeEventListener("focus", refreshDemoFiles);
  }, [client, folder]);
  useEffect(() => useChatStore.subscribe((state, previous) => {
    const finishedFolder = previous.settings.folder;
    if (previous.id === state.id && previous.streaming && !state.streaming && finishedFolder) {
      void client.invalidateQueries({ queryKey: ["demo-files", finishedFolder], exact: true });
    }
  }), [client]);
  const removeDemo = useMutation({
    mutationFn: ({ folder }: { folder: string; files: number }) => demoApi.remove(folder),
    onSuccess: async ({ skipped, ...remaining }, { folder, files }) => {
      const queryKey = ["demo-files", folder];
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData(queryKey, remaining);
      const removed = t.demoRemoved(Math.max(0, files - remaining.files));
      notify(skipped.length ? `${removed}. ${t.demoSkipped(skipped)}` : removed);
    },
    onError: error => notify(error instanceof Error ? error.message : t.demoRemoveError),
  });
  const [draft, setDraft] = useState(url);
  const [version, setVersion] = useState(0);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [availableWidth, setAvailableWidth] = useState(DEFAULT_WIDTH + CHAT_MIN_WIDTH);
  const [resizing, setResizing] = useState(false);
  const panel = useRef<HTMLElement>(null);
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const attachFrame = useCallback((element: HTMLIFrameElement | null) => {
    frame.current = element;
    setReady(false);
  }, []);
  const [picking, setPicking] = useState(false);
  const [pickingModel, setPickingModel] = useState(false);
  const [draggingModel, setDraggingModel] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [viewport, setViewport] = useState<ViewportMode>("desktop");
  // The test mode shows the chat's hidden /web-test browser in place of the iframe; frames are fetched only in this mode.
  const webTest = useWebTestActive();
  const [watchTest, setWatchTest] = useState(false);
  const testing = open && webTest && watchTest;
  const testFrame = useWebTestFrame(testing);
  const drag = useRef<{ x: number; width: number } | null>(null);
  // Let the preview grow until the chat reaches its minimum width, while preserving the preview minimum.
  const maxWidth = Math.max(MIN_WIDTH, availableWidth - CHAT_MIN_WIDTH);
  const panelWidth = Math.max(MIN_WIDTH, Math.min(width, maxWidth));
  useEffect(() => {
    const saved = Number(read(WIDTH_KEY));
    if (saved > 0) setWidth(saved);
    const savedZoom = Number(read(ZOOM_KEY));
    if (ZOOM_STEPS.includes(savedZoom)) setZoom(savedZoom);
  }, []);
  useEffect(() => {
    const aside = panel.current;
    const container = aside?.parentElement;
    if (!open || !aside || !container) return;
    const main = container.querySelector<HTMLElement>("#chat-main") ?? container.querySelector<HTMLElement>(":scope > main");
    if (!main) return;
    const measure = () => setAvailableWidth(main.offsetWidth + aside.offsetWidth);
    const observer = new ResizeObserver(measure);
    observer.observe(container);
    observer.observe(main);
    observer.observe(aside);
    measure();
    return () => observer.disconnect();
  }, [open]);
  useEffect(() => {
    if (url && parseLocalFileInput(url, folder)) {
      setUrl("");
      setDraft("");
      return;
    }
    setDraft(url);
  }, [url, folder, setUrl]);
  const safe = safePreviewUrl(url);
  const address = safe ? new URL(safe) : null;
  const targetPort = address && ["localhost", "127.0.0.1", "[::1]"].includes(address.hostname)
    ? address.port || (address.protocol === "https:" ? "443" : "80")
    : null;
  const proxy = useQuery({
    queryKey: ["preview-proxy", address?.origin],
    enabled: open && targetPort !== null,
    retry: false,
    queryFn: async ({ signal }) => parseResponse(PreviewProxySchema, await http.get(`/preview-proxy/open/${targetPort}`, signal)),
  });
  const proxyPort = targetPort !== null && proxy.isSuccess ? proxy.data.port : null;
  const src = proxyPort !== null && address
    ? `${window.location.protocol}//${window.location.hostname}:${proxyPort}${address.pathname}${address.search}${address.hash}`
    : safe;
  const pickerOrigin = proxyPort !== null && src ? new URL(src).origin : null;
  const pickerReady = ready && pickerOrigin !== null;
  // Picker messages come from the proxied preview frame.
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== pickerOrigin || !event.data) return;
      if (event.data.type === "mutis-picker-ready") setReady(true);
      else if (event.data.type === "mutis-pick-end") setPicking(false);
      else if (event.data.type === "mutis-picked") {
        setPicking(false);
        // The frame's own address is the proxy's random port: tell the AI the real one, or it writes the proxy port into `preview:`.
        const data = address && typeof event.data.data?.url === "string" ? { ...event.data.data, url: event.data.data.url.replace(pickerOrigin, address.origin) } : event.data.data;
        const region = RegionSchema.safeParse(data);
        const parsed = PickedSchema.safeParse(data);
        const detail = region.success ? { label: t.regionLabel(region.data.items.length, region.data.width, region.data.height), text: t.pickedRegion(region.data) }
          : parsed.success ? { label: parsed.data.selector, text: t.picked(parsed.data) } : null;
        if (detail) window.dispatchEvent(new CustomEvent("mutis-preview-selection", { detail }));
      }
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `address` follows the same url as pickerOrigin
  }, [pickerOrigin, address?.origin]);
  // An auto-built screen that needs data asks for it from its own error box. Only such a screen may ask: any other
  // page in the frame could name a file and start an AI run.
  const componentPage = isComponentPreview(address);
  useEffect(() => {
    const listen = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (!componentPage || event.source !== frame.current?.contentWindow || event.origin !== pickerOrigin || typeof data !== "object" || data === null) return;
      const { type, file } = data as { type?: unknown; file?: unknown };
      if (type !== "mutis-preview-need-data" || typeof file !== "string" || file.length > 1000 || /[\r\n`]/.test(file)) return;
      notify(t.dataUiStarted);
      authorPreview(file, standalone ? null : chatId)
        .then(() => notify(t.dataUiDone))
        .catch(error => notify(error instanceof Error ? error.message : t.invalid));
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [standalone, chatId, componentPage, pickerOrigin]);
  const pick = () => {
    const target = frame.current?.contentWindow;
    if (!target || !pickerOrigin) return;
    target.postMessage({ type: picking ? "mutis-pick-stop" : "mutis-pick-start" }, pickerOrigin);
    setPicking(!picking);
  };
  const zoomTo = (next: number) => { setZoom(next); write(ZOOM_KEY, String(next)); };
  const zoomBy = (direction: 1 | -1) => zoomTo(ZOOM_STEPS[Math.max(0, Math.min(ZOOM_STEPS.length - 1, ZOOM_STEPS.indexOf(zoom) + direction))]);
  const toggle = (next: boolean) => {
    setOpen(next);
    if (!next) setPicking(false);
  };
  const storeId = standalone ? null : chatId;
  const workspace = useContext(ModelWorkspace);
  const expanded = !!workspace && workspace.mode !== "split";
  const effectiveViewport: ViewportMode = expanded ? viewport : "desktop";
  const screenLabel = expanded ? "Thoát toàn màn hình (Esc)" : "Toàn màn hình";
  const openModelDialog = useCallback(async () => {
    if (pickingModel) return;
    setPickingModel(true);
    try {
      const picked = await configApi.pickCad();
      if (picked) previewStoreFor(storeId).getState().openFile(picked);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) notify(t.model.backendOutdated);
      else notify(error instanceof Error ? error.message : t.model.openModelFailed);
    } finally {
      setPickingModel(false);
    }
  }, [pickingModel, storeId]);
  const handleModelDrop = useCallback(async (files: File[]) => {
    for (const file of files.filter(f => /\.mscad$/i.test(f.name))) {
      try { await openProjectFile(storeId, file); }
      catch { notify("Không mở được dự án " + file.name); }
    }
    const models = files.filter((file) => MODEL_FILE.test(file.name));
    if (models.length === 0) return;
    for (const file of models) {
      try {
        const registered = await registerLocalModel(file);
        previewStoreFor(storeId).getState().openFile(registered);
      } catch (error) {
        notify(`${file.name}: ${error instanceof Error ? error.message : t.model.loadFailed}`);
      }
    }
  }, [storeId]);
  const resize = (next: number) => { const value = Math.max(MIN_WIDTH, Math.min(maxWidth, next)); setWidth(value); write(WIDTH_KEY, String(value)); };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const localFile = parseLocalFileInput(draft, folder);
    if (localFile) {
      previewStoreFor(storeId).getState().openFile(localFile);
      const cleanUrl = parseLocalFileInput(url, folder) ? "" : url;
      if (cleanUrl !== url) setUrl(cleanUrl);
      setDraft(cleanUrl);
      return;
    }
    setUrl(draft.trim());
    setVersion(v => v + 1);
  };
  return <>
    <IconButton data-glass="preview-toggle" className={titlebar.toggle} aria-label={open ? t.close : t.toggle} aria-expanded={open} onClick={() => toggle(!open)}><PanelRight size={18} /></IconButton>
    {open && <aside ref={panel} data-glass="preview-panel" className={styles.panel} aria-label={t.toggle} data-preview data-resizing={resizing || undefined} data-dragging={draggingModel || undefined}
      style={{ "--preview-width": `${panelWidth}px` } as CSSProperties}
      onDragOver={event => {
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        setDraggingModel(true);
      }}
      onDragLeave={event => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) {
          setDraggingModel(false);
        }
      }}
      onDrop={event => {
        if (!event.dataTransfer?.types.includes("Files")) return;
        event.preventDefault();
        setDraggingModel(false);
        void handleModelDrop(Array.from(event.dataTransfer.files));
      }}>
      <div className={styles.handle} role="separator" aria-orientation="vertical" aria-label={t.resize}
        aria-valuemin={MIN_WIDTH} aria-valuemax={maxWidth} aria-valuenow={panelWidth} tabIndex={0}
        onPointerDown={event => {
          if (event.button !== 0) return;
          event.preventDefault();
          event.currentTarget.setPointerCapture(event.pointerId);
          drag.current = { x: event.clientX, width: panelWidth };
          setResizing(true);
        }}
        onPointerMove={event => { if (drag.current) resize(drag.current.width - (event.clientX - drag.current.x)); }}
        onPointerUp={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
        onLostPointerCapture={() => { drag.current = null; setResizing(false); }}
        onKeyDown={event => {
          if (event.key === "ArrowLeft") { event.preventDefault(); resize(panelWidth + KEY_STEP); }
          else if (event.key === "ArrowRight") { event.preventDefault(); resize(panelWidth - KEY_STEP); }
        }} />
      <PreviewTabs files={files} active={active} setActive={setActive} closeFile={closeFile} onOpenModel={openModelDialog}
        onProject={() => previewStoreFor(storeId).getState().openFile({ path: projectsPath, name: "MSCAD" })}
        trailing={workspace && <IconButton type="button" size="sm" aria-label={screenLabel} title={screenLabel} aria-pressed={expanded}
          onClick={() => workspace.setMode(expanded ? "split" : "model")}>
          {expanded ? <Minimize size={15} /> : <Fullscreen size={15} />}
        </IconButton>} />
      <div className={styles.page} hidden={active !== null}>
        <form data-glass="preview-chrome" className={styles.bar} onSubmit={submit}>
          <div className={styles.address}>
            <ServerStatus key={address?.origin} address={address} folder={folder} dev={dev} onUp={() => setVersion(v => v + 1)} />
            <Input aria-label={t.url} value={draft} placeholder={t.placeholder} title={draft || t.urlExamples} onChange={event => setDraft(event.target.value)} spellCheck={false} />
            <IconButton type="submit" size="sm" className={styles.reload} aria-label={t.reload}><RotateCw size={16} /></IconButton>
          </div>
          {folder && demoFiles && demoFiles.files > 0 && <Button variant="plain" type="button" className={styles.demoChip}
            disabled={removeDemo.isPending}
            title={`${t.demoFiles(demoFiles.files, demoSize(demoFiles.bytes))}\n${demoFiles.dirs.map(dir => dir.path).join("\n")}\n${t.removeDemo}`}
            aria-label={`${t.removeDemo} (${t.demoFiles(demoFiles.files, demoSize(demoFiles.bytes))})`}
            onClick={() => removeDemo.mutate({ folder, files: demoFiles.files })}>
            <span>Demo {demoFiles.files}</span>
            <X size={12} aria-hidden="true" />
          </Button>}
          <div className={styles.barControls}>
            {expanded && <div className={styles.viewportSwitch} role="group" aria-label={t.viewportGroup}>
              {VIEWPORTS.map(item => {
                const Icon = item.icon;
                const selected = viewport === item.id;
                return <IconButton key={item.id} type="button" size="sm" className={styles.viewportBtn}
                  aria-label={item.label} title={item.label} aria-pressed={selected}
                  onClick={() => setViewport(item.id)}>
                  <Icon size={15} />
                </IconButton>;
              })}
            </div>}
            <div className={styles.zoom} role="group" aria-label={t.zoomReset}>
              <IconButton type="button" size="sm" className={styles.zoomBtn} aria-label={t.zoomOut} title={t.zoomOut} disabled={zoom <= ZOOM_STEPS[0]} onClick={() => zoomBy(-1)}><Minus size={14} /></IconButton>
              <Button variant="plain" type="button" className={styles.zoomValue} aria-label={t.zoomReset} title={t.zoomReset} onClick={() => zoomTo(1)}>{Math.round(zoom * 100)}%</Button>
              <IconButton type="button" size="sm" className={styles.zoomBtn} aria-label={t.zoomIn} title={t.zoomIn} disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} onClick={() => zoomBy(1)}><Plus size={14} /></IconButton>
            </div>
            <IconButton type="button" aria-label={t.openExternal} title={t.openExternal} disabled={!safe}
              onClick={() => { if (safe) window.open(safe, "_blank", "noopener,noreferrer"); }}>
              <ExternalLink size={16} />
            </IconButton>
            {webTest && <IconButton type="button" data-bar-mode="" aria-label={testing ? t.ownPage : t.testView} title={testing ? t.ownPage : t.testView}
              aria-pressed={testing} onClick={() => { setPicking(false); setWatchTest(!testing); }}><FlaskConical size={18} /></IconButton>}
            <IconButton type="button" data-bar-mode="" aria-label={t.pick} aria-pressed={picking} disabled={!pickerReady} title={pickerReady ? (picking ? t.picking : t.pick) : t.noPicker} onClick={pick}><MousePointerClick size={18} /></IconButton>
          </div>
        </form>
        {testing && testFrame?.url && <div data-glass="preview-chrome" className={styles.server} role="status">{t.testing(testFrame.url)}</div>}
        {testing ? <div className={styles.frameViewport}>
          {testFrame?.image
            // eslint-disable-next-line @next/next/no-img-element -- a live base64 frame, nothing for next/image to optimise
            ? <img className={styles.testImage} src={`data:image/jpeg;base64,${testFrame.image}`} alt={t.testAlt} />
            : <p className={styles.note}>{t.testIdle}</p>}
        </div>
        : safe && src ? <div className={styles.frameViewport} data-device={effectiveViewport}>
          <div className={styles.frameStage}>
            <iframe ref={attachFrame} key={`${src}|${version}`} onLoad={() => {
              setPicking(false);
              if (pickerOrigin) frame.current?.contentWindow?.postMessage({ type: "mutis-picker-ping" }, pickerOrigin);
            }} className={styles.frame} style={{ "--preview-zoom": zoom } as CSSProperties} src={src} title={t.toggle}
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals" />
          </div>
        </div>
          : <div className={styles.emptyState}>
            <p className={styles.note}>{url ? t.invalid : t.empty}</p>
            <div className={styles.emptyActions}>
              <Button size="sm" disabled={pickingModel} onClick={() => void openModelDialog()}>
                <Box size={15} aria-hidden="true" />
                {t.model.openModel}
              </Button>
              <span className={styles.dropSubhint}>{t.model.dropHint}</span>
            </div>
          </div>}
      </div>
      {/* Keep the viewer and its in-flight reader alive until the model tab closes. */}
      {files.map(file => file.path === projectsPath ? (
        file.path === active && <ProjectList key={file.path} storeId={storeId} />
      ) : file.project ? (
        <ProjectPane key={file.path} storeId={storeId} history={file.project} path={file.path} hidden={file.path !== active}
          waitingForEdit={editingCadPath===file.path} draft={file.cadDraft} />
      ) : (file.path === active || file.assembly || MODEL_FILE.test(file.path)) && (
        <FilePane key={file.path} path={file.path} assembly={file.assembly} hidden={file.path !== active}
          folder={folder} storeId={storeId} />
      ))}
      {draggingModel && <div className={styles.dropOverlay} aria-hidden="true"><span>{t.model.dropHint}</span></div>}
    </aside>}
  </>;
}

import { useCallback, useContext, useEffect, useId, useRef, useState, type CSSProperties, type FormEvent } from "react";
import { Box, Fullscreen, Minimize, PanelRight } from "lucide-react";
import { useStore } from "zustand";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { componentPreviewApi } from "@/apis/component-preview.api";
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
import { authorPreview, cancelAuthorPreview, isAuthoringFile, normalizePreviewKey, usePreviewAuthorStore } from "@/lib/preview-author";
import { isComponentPreview } from "@/lib/component-preview";
import { AuthorStatusPill } from "./browser/author-status-pill";
import { BrowserBar } from "./browser/browser-bar";
import { FilePane } from "./browser/file-pane";
import {
  CHAT_MIN_WIDTH,
  COLLAPSE_DEMO_WIDTH,
  COLLAPSE_SECONDARY_WIDTH,
  DEFAULT_WIDTH,
  KEY_STEP,
  MIN_WIDTH,
  PickedSchema,
  PreviewProxySchema,
  RegionSchema,
  WIDTH_KEY,
  ZOOM_KEY,
  ZOOM_STEPS,
  parseLocalFileInput,
  readStored,
  writeStored,
  type ViewportMode,
} from "./browser/preview-utils";
import { ModelWorkspace } from "./cad/model-workspace";
import { previewStoreFor, safePreviewUrl } from "./preview-file-store";
import { PreviewTabs } from "./preview-tabs";
import styles from "./preview-panel.module.css";
import titlebar from "../chat/titlebar-toggle.module.css";

function readAppTheme(): "light" | "dark" {
  if (typeof document === "undefined") return "light";
  const attr = document.documentElement.dataset.theme;
  if (attr === "light") return "light";
  if (attr === "dark") return "dark";
  if (typeof window !== "undefined" && window.matchMedia?.("(prefers-color-scheme: light)").matches) {
    return "light";
  }
  return "dark";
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
  const { files, active, open, url, componentSource, editingCadPath, setOpen, setUrl, setActive, closeFile } = useStore(previewStoreFor(standalone ? null : chatId));
  const authorRunning = usePreviewAuthorStore((s) => s.running);
  const authorErrors = usePreviewAuthorStore((s) => s.errors);
  const setAuthorError = usePreviewAuthorStore((s) => s.setError);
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
    mutationFn: ({ folder: targetFolder }: { folder: string; files: number }) => demoApi.remove(targetFolder),
    onSuccess: async ({ skipped, ...remaining }, { folder: targetFolder, files: beforeCount }) => {
      const queryKey = ["demo-files", targetFolder];
      await client.cancelQueries({ queryKey, exact: true });
      client.setQueryData(queryKey, remaining);
      const removed = t.demoRemoved(Math.max(0, beforeCount - remaining.files));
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
  const barRef = useRef<HTMLFormElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const moreMenuId = useId();
  const [barWidth, setBarWidth] = useState(DEFAULT_WIDTH);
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
  const [appTheme, setAppTheme] = useState<"light" | "dark">(readAppTheme);
  const [themeOverride, setThemeOverride] = useState<"light" | "dark" | null>(null);
  const previewTheme = themeOverride ?? appTheme;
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
    const sync = () => setAppTheme(readAppTheme());
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const media = window.matchMedia?.("(prefers-color-scheme: light)");
    media?.addEventListener?.("change", sync);
    return () => {
      observer.disconnect();
      media?.removeEventListener?.("change", sync);
    };
  }, []);

  useEffect(() => {
    const saved = Number(readStored(WIDTH_KEY));
    if (saved > 0) setWidth(saved);
    const savedZoom = Number(readStored(ZOOM_KEY));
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
    const bar = barRef.current;
    if (!open || !bar) return;
    const measure = () => {
      try {
        if (moreMenuRef.current?.matches(":popover-open")) moreMenuRef.current.hidePopover();
      } catch { /* popover unsupported or disconnected */ }
      const next = bar.offsetWidth;
      if (next > 0) setBarWidth(next);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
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
  const sendPreviewTheme = useCallback((theme: "light" | "dark") => {
    if (!componentPage || !pickerOrigin) return;
    frame.current?.contentWindow?.postMessage({ type: "mutis-preview-theme", theme }, pickerOrigin);
  }, [componentPage, pickerOrigin]);

  useEffect(() => {
    sendPreviewTheme(previewTheme);
  }, [previewTheme, sendPreviewTheme]);

  useEffect(() => {
    const listen = (event: MessageEvent) => {
      const data: unknown = event.data;
      if (!componentPage || event.source !== frame.current?.contentWindow || event.origin !== pickerOrigin || typeof data !== "object" || data === null) return;
      const { type, file } = data as { type?: unknown; file?: unknown };
      if (type === "mutis-preview-ready") {
        sendPreviewTheme(previewTheme);
        return;
      }
      if (type !== "mutis-preview-need-data" || typeof file !== "string" || file.length > 1000 || /[\r\n`]/.test(file)) return;
      if (isAuthoringFile(file)) {
        notify(t.dataUiAlreadyRunning);
        return;
      }
      notify(t.dataUiStarted);
      authorPreview(file, standalone ? null : chatId)
        .then(() => notify(t.dataUiDone))
        .catch(error => notify(error instanceof Error ? error.message : t.invalid));
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [standalone, chatId, componentPage, pickerOrigin, previewTheme, sendPreviewTheme]);

  const pick = () => {
    const target = frame.current?.contentWindow;
    if (!target || !pickerOrigin) return;
    target.postMessage({ type: picking ? "mutis-pick-stop" : "mutis-pick-start" }, pickerOrigin);
    setPicking(!picking);
  };
  const zoomTo = (next: number) => { setZoom(next); writeStored(ZOOM_KEY, String(next)); };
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

  const handleModelDrop = useCallback(async (dropped: File[]) => {
    for (const file of dropped.filter(f => /\.mscad$/i.test(f.name))) {
      try { await openProjectFile(storeId, file); }
      catch { notify("Không mở được dự án " + file.name); }
    }
    const models = dropped.filter(file => MODEL_FILE.test(file.name));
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

  const resize = (next: number) => {
    const value = Math.max(MIN_WIDTH, Math.min(maxWidth, next));
    setWidth(value);
    writeStored(WIDTH_KEY, String(value));
  };

  const [rebuildingComponent, setRebuildingComponent] = useState(false);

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
    const nextUrl = draft.trim();
    const source = previewStoreFor(storeId).getState().componentSource;
    if (source && nextUrl === url && url === source.url && isComponentPreview(address)) {
      if (rebuildingComponent) return;
      setRebuildingComponent(true);
      componentPreviewApi.buildForFile(source.folder, source.file)
        .then(built => {
          previewStoreFor(storeId).setState({
            url: built.url,
            componentSource: { ...source, url: built.url },
          });
          notify(t.componentRebuilt(built.ms));
        })
        .catch(error => notify(error instanceof Error ? error.message : t.invalid))
        .finally(() => setRebuildingComponent(false));
      return;
    }
    setUrl(nextUrl);
    setVersion(v => v + 1);
  };

  const hasDemo = Boolean(folder && demoFiles && demoFiles.files > 0);
  const activeComponentKey = componentSource?.file ? normalizePreviewKey(componentSource.file) : null;
  const activeAuthorRun =
    (activeComponentKey ? authorRunning[activeComponentKey] : undefined) ??
    (componentPage ? Object.values(authorRunning)[0] : undefined) ??
    null;
  const activeAuthorError =
    !activeAuthorRun && activeComponentKey && componentSource?.file && authorErrors[activeComponentKey]
      ? { file: componentSource.file, message: authorErrors[activeComponentKey] }
      : null;
  const collapseSecondary = barWidth < COLLAPSE_SECONDARY_WIDTH;
  const collapseDemo = barWidth < COLLAPSE_DEMO_WIDTH;
  const hideMoreMenu = () => {
    try {
      if (moreMenuRef.current?.matches(":popover-open")) moreMenuRef.current.hidePopover();
    } catch { /* popover unsupported or disconnected */ }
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
        <BrowserBar
          barRef={barRef}
          moreMenuRef={moreMenuRef}
          moreMenuId={moreMenuId}
          address={address}
          folder={folder}
          dev={dev}
          draft={draft}
          safe={safe}
          expanded={expanded}
          viewport={viewport}
          zoom={zoom}
          webTest={webTest}
          testing={testing}
          picking={picking}
          pickerReady={pickerReady}
          componentPage={componentPage}
          previewTheme={previewTheme}
          hasDemo={hasDemo}
          demoFiles={demoFiles}
          removingDemo={removeDemo.isPending}
          collapseSecondary={collapseSecondary}
          collapseDemo={collapseDemo}
          onSubmit={submit}
          onDraftChange={setDraft}
          onServerUp={() => setVersion(v => v + 1)}
          onRemoveDemo={() => { if (demoFiles) removeDemo.mutate({ folder, files: demoFiles.files }); }}
          onViewportChange={setViewport}
          onZoomBy={zoomBy}
          onZoomReset={() => zoomTo(1)}
          onToggleTest={() => { setPicking(false); setWatchTest(!testing); }}
          onPick={pick}
          onTogglePreviewTheme={() => setThemeOverride(previewTheme === "dark" ? "light" : "dark")}
          onHideMoreMenu={hideMoreMenu}
        />
        {testing && testFrame?.url && <div data-glass="preview-chrome" className={styles.server} role="status">{t.testing(testFrame.url)}</div>}
        {!testing && activeAuthorRun && (
          <div data-glass="preview-chrome" className={styles.authorBanner}>
            <span className={styles.authorBannerFile} title={activeAuthorRun.file}>
              {activeAuthorRun.file.split(/[/\\]/).pop() || activeAuthorRun.file}
            </span>
            <AuthorStatusPill run={activeAuthorRun} />
            <Button size="sm" title={t.dataUiBuilding} onClick={() => cancelAuthorPreview(activeAuthorRun.file)}>
              {t.dataUiCancel}
            </Button>
          </div>
        )}
        {!testing && activeAuthorError && (
          <div className={styles.authorErrorBanner} role="alert">
            <pre className={styles.authorErrorText}>{activeAuthorError.message}</pre>
            <Button size="sm" variant="ghost" onClick={() => setAuthorError(activeAuthorError.file, null)}>
              {t.previewErrorClose}
            </Button>
          </div>
        )}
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
              sendPreviewTheme(previewTheme);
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
          waitingForEdit={editingCadPath === file.path} draft={file.cadDraft} />
      ) : (file.path === active || file.assembly || MODEL_FILE.test(file.path)) && (
        <FilePane key={file.path} path={file.path} assembly={file.assembly} hidden={file.path !== active}
          folder={folder} storeId={storeId} />
      ))}
      {draggingModel && <div className={styles.dropOverlay} aria-hidden="true"><span>{t.model.dropHint}</span></div>}
    </aside>}
  </>;
}

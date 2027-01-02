"use client";

import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Eye, EyeOff, Focus, Send } from "lucide-react";
import { ModelWorkspace } from "./model-workspace";
import { ContextMenu } from "@/components/sidebar/context-menu";
import { configApi } from "@/apis/config.api";
import { stepCache } from "@/lib/cad/step-cache";
import { GeometryCache, type ProjectStream } from "@/lib/cad/geometry-cache";
import { useLiveBuild } from "../../cad-editor/live-build";
import { ModelReader, type LoadedModel, type ModelCache } from "@/lib/cad/load-model";
import { changeVisibility, filterGroups, isVisible, type Part, type StepGroup } from "@/lib/cad/assembly-parts";
import { type GroupControls } from "./assembly-tree";
import { ModelInspector, fmt } from "./model-inspector";
import { loadAssembly, loadProjectStream, loadSingleModel } from "./model-loader";
import { loadErrorMessage, useAppearance, useMotionQuality, type LoadState } from "./model-pane-store";
import { buildSelectionPayload, computePairMeasure } from "./model-selection";
import { ModelViewTools, renderModelToolbar } from "./model-toolbar";
import { ModelTreePanel } from "./model-tree-panel";
import { OrientationOverlay } from "./orientation-overlay";
import { Button } from "@/components/button/button";
import { Spinner } from "@/components/spinner/spinner";
import { notify } from "@/components/toast/toast";
import { isLocalModelPath } from "@/lib/cad/local-model-cache";
import type { ModelViewer, PickedFace, SectionAxis, ViewDirection, ViewPreset } from "@/lib/cad/model-viewer";
import { previewText as t } from "@/text/preview";
import styles from "./model-pane.module.css";

export { useAppearance };

export function ModelPane({ path, assembly = false, hidden: tabHidden = false, project, projectName, thumbnail, sketches, onSketch, decoded, onBack, outline, swatch, onJointPick, onPartSelect, warnings, exportBlocked, previewing, focusIssue, groupControls, cadTools, cadSettings, historyTools }: {
  cadTools?: ReactNode;
  cadSettings?: ReactNode;
  historyTools?: ReactNode;
  groupControls?: GroupControls;
  focusIssue?: { id: string };
  previewing?: boolean;
  exportBlocked?: boolean;
  projectName?: string;
  decoded?: GeometryCache;
  /** Leaves a drawing for the drawing list, from the start of the view bar. */
  onBack?: () => void;
  outline?: (id: string) => ReactNode;
  swatch?: (id: string) => ReactNode;
  onJointPick?: (picks: { part: string; point: number[] }[]) => void;
  onPartSelect?: (id: string) => void;
  warnings?: string[];
  /** null while opening MSCAD, undefined for standalone model files. */
  path: string; assembly?: boolean; hidden?: boolean; project?: ProjectStream | null;
  thumbnail?: { current: HTMLCanvasElement | null };
  sketches?: import("@/lib/cad/mscad").Sketch[];
  onSketch?: (face: NonNullable<ReturnType<ModelViewer["sketchFace"]>>) => void;
}) {
  const workspace = useContext(ModelWorkspace);
  const live = useLiveBuild();
  const expanded = workspace && workspace.mode !== "split";
  const [groups, setGroups] = useState<StepGroup[]>([]);
  const [treeOpen, setTreeOpen] = useState(() => useAppearance.getState().treeOpen ?? true);
  const [exportOpen, setExportOpen] = useState(false);
  const warningCount = warnings?.length ?? 0;
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const [isolated, setIsolated] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const parts = useMemo(() => groups.flatMap(group => group.parts), [groups]);
  const filtered = useMemo(() => filterGroups(groups, query), [groups, query]);
  const chosen = parts.find(part => part.id === selected);
  const solo = parts.find(part => part.id === isolated);
  const visible = (part: Part) => isVisible(part, hidden, solo);
  const cardsRef = useRef<HTMLDivElement>(null);
  const [reveal, setReveal] = useState<Part | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<ModelViewer | null>(null);
  const fallback = project?.fallback;

  useEffect(() => {
    if (!focusIssue) return;
    setTreeOpen(true);
    if (fallback?.part.id === focusIssue.id) {
      const index = groups.at(-1)?.parts[0]?.index;
      if (index !== undefined) viewerRef.current?.zoomToPart(index);
    } else {
      const index = project?.items.findIndex(item => item.part.id === focusIssue.id);
      const target = index !== undefined ? groups[index]?.parts[0] : undefined;
      if (!target) return;
      setIsolated(null);
      setHidden(previous => changeVisibility(previous, [target], true));
      setQuery("");
      setSelected(target.id);
      setReveal(target);
      viewerRef.current?.zoomToPart(target.index);
    }
  }, [focusIssue, groups, fallback, project]);

  const [orientation, setOrientation] = useState<ReturnType<ModelViewer["beginOrientation"]>>();
  const previewCanvas = useRef<HTMLCanvasElement>(null);
  const [previewDirection, setPreviewDirection] = useState<ViewDirection>([1, 1, 1]);
  useEffect(() => {
    if (!orientation || tabHidden) return;
    const frame = requestAnimationFrame(() => {
      if (previewCanvas.current) viewerRef.current?.previewOrientation(previewDirection, previewCanvas.current);
    });
    return () => cancelAnimationFrame(frame);
  }, [orientation, previewDirection, tabHidden]);

  const pointerDown = useRef<{ x: number; y: number; button: number; id: number } | null>(null);
  const [sendMenu, setSendMenu] = useState<{ x: number; y: number; selection: PickedFace[]; mesh?: number } | null>(null);
  const menuPart = sendMenu?.mesh === undefined ? undefined : parts[sendMenu.mesh];

  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [edges, setEdges] = useState(true);
  const { keepSharp, toggle: toggleSharp } = useMotionQuality();
  const { mode, background } = useAppearance();
  const [measureMode, setMeasureMode] = useState(false);
  const [tool, setTool] = useState<"section" | "explode" | null>(null);
  const [axis, setAxis] = useState<SectionAxis>("x");
  const [cut, setCut] = useState(50);
  const [reverse, setReverse] = useState(false);
  const [spread, setSpread] = useState(0);
  const [byGroup, setByGroup] = useState(true);
  const exploded = tool === "explode" && spread > 0;
  const [picked, setPicked] = useState<PickedFace[]>([]);
  const [reloadKey, setReloadKey] = useState(0);

  const cancelRef = useRef<AbortController | null>(null);
  const cacheRef = useRef<ModelCache | undefined>(undefined);
  const edgesRef = useRef(edges);
  edgesRef.current = edges;

  useEffect(() => () => {
    viewerRef.current?.dispose();
    viewerRef.current = null;
  }, [path]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if (project === null) {
      setState({ status: "loading" });
      setGroups([]);
      setPicked([]);
      return;
    }
    const initialWidth = host.clientWidth;
    const controller = new AbortController();
    const { signal } = controller;
    cancelRef.current = controller;
    const prefix = assembly ? path.replace(/[\\/]$/, "") + (path.includes("\\") ? "\\" : "/")
      : path.slice(0, Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\")) + 1);
    const reader = new ModelReader(cacheRef.current, isLocalModelPath(path) || !prefix
      ? undefined : name => configApi.readModel(prefix + name, signal), stepCache);
    cacheRef.current = undefined;
    let localViewer: ModelViewer | null = null;
    const release = () => {
      localViewer?.dispose();
      if (viewerRef.current === localViewer) viewerRef.current = null;
      localViewer = null;
    };
    signal.addEventListener("abort", reader.dispose, { once: true });
    signal.addEventListener("abort", release, { once: true });

    setState({ status: "loading", done: 0, total: project?.total });
    setOrientation(undefined);
    setTool(null);
    setSpread(0);
    setPicked([]);
    setGroups([]);
    setReveal(null);
    setQuery("");

    (async () => {
      try {
        const { ModelViewer: ViewerClass } = await import("@/lib/cad/model-viewer");
        signal.throwIfAborted();
        if (project && viewerRef.current) {
          localViewer = viewerRef.current;
          localViewer.resetProject();
        } else localViewer = new ViewerClass(host);
        viewerRef.current = localViewer;
        // A project is an MSCAD drawing: Z up. Model files keep the viewer's own orientation.
        if (project) localViewer.setZUp();
        localViewer.setLoading(true);
        localViewer.setKeepSharp(useMotionQuality.getState().keepSharp);
        localViewer.setEdges(edgesRef.current);
        localViewer.setDisplayMode(useAppearance.getState().mode);
        let partsCount: number;
        let unit: LoadedModel["unit"] = "mm";
        let brep = true;
        if (project) {
          const result = await loadProjectStream(project, signal, reader, localViewer, decoded, setState);
          partsCount = result.parts;
          setGroups(result.groups);
        } else if (assembly) {
          const result = await loadAssembly(path, signal, reader, localViewer, setState);
          signal.throwIfAborted();
          if (!result.count) {
            release();
            setState({ status: "error", message: result.groups.find(group => group.error)?.error ?? (result.groups.length
              ? "Không đọc được các file STEP trong thư mục."
              : "Không tìm thấy file .step hoặc .stp ngay trong thư mục này.") });
            return;
          }
          partsCount = result.count;
          setGroups(result.groups);
        } else {
          const result = await loadSingleModel(path, signal, reader, localViewer);
          if ("error" in result) {
            release();
            setState({ status: "error", message: result.error });
            return;
          }
          if (result.groups.length) setGroups(result.groups);
          partsCount = result.parts;
          unit = result.unit;
          brep = result.brep;
        }
        setTreeOpen(project?.total === 0 || (useAppearance.getState().treeOpen ?? (Boolean(project) || (host.clientWidth || initialWidth) >= 620)));
        if (sketches) localViewer.showSketches(sketches);
        if (project?.fallback?.sketch) localViewer.showSketches([project.fallback.sketch], 0xe04732);
        if (project?.missingRegions.length) localViewer.showMissingRegions(project.missingRegions);
        localViewer.setLoading(false);
        if (thumbnail && project && !project.fallback && project.items.length === project.total) {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 256;
          localViewer.previewOrientation([1, 1, 1], canvas);
          thumbnail.current = canvas;
        }
        cacheRef.current = reader.cache;
        const dims = localViewer.box.isEmpty()
          ? ([0, 0, 0] as [number, number, number])
          : ([
              localViewer.box.max.x - localViewer.box.min.x,
              localViewer.box.max.y - localViewer.box.min.y,
              localViewer.box.max.z - localViewer.box.min.z,
            ] as [number, number, number]);
        setState({ status: "ready", parts: partsCount, size: dims, unit, brep });
      } catch (error) {
        if (signal.aborted) return;
        release();
        setState({ status: "error", message: loadErrorMessage(error) });
      } finally {
        reader.dispose();
      }
    })();

    return () => {
      // A different stream in the same project reuses this viewer. Explicit cancel still releases it.
      if (project) signal.removeEventListener("abort", release);
      controller.abort();
    };
  }, [path, reloadKey, assembly, project, thumbnail, sketches, decoded]);

  useEffect(() => { viewerRef.current?.setKeepSharp(keepSharp); }, [keepSharp]);
  useEffect(() => { viewerRef.current?.setDisplayMode(mode); }, [mode]);
  useEffect(() => { viewerRef.current?.setEdges(edges); }, [edges]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    viewer.highlight(picked);
    viewer.setMeasureLine(picked.length === 2 ? picked[0].point : null, picked.length === 2 ? picked[1].point : null);
  }, [picked]);

  useEffect(() => {
    if (state.status !== "ready" || !parts.length) return;
    const viewer = viewerRef.current;
    const shown = (part: Part) => isVisible(part, hidden, solo);
    for (const part of parts) viewer?.setPartVisible(part.index, shown(part));
    setPicked(current => current.some(face => !shown(parts[face.mesh]))
      ? current.filter(face => shown(parts[face.mesh])) : current);
    viewer?.selectPart(chosen && shown(chosen) ? chosen.index : null);
    if (chosen && !shown(chosen)) setSelected(null);
  }, [parts, hidden, solo, state.status, chosen]);

  useEffect(() => {
    if (!reveal || !treeOpen) return;
    const row = cardsRef.current?.querySelector<HTMLElement>(`[data-index="${reveal.index}"]`);
    let group = row?.closest("details");
    while (group) {
      group.open = true;
      group = group.parentElement?.closest("details");
    }
    row?.scrollIntoView({ block: "nearest", inline: "nearest" });
    setReveal(null);
  }, [reveal, treeOpen]);

  const [treeMenu, setTreeMenu] = useState<{ x: number; y: number; label: string; items: Part[] } | null>(null);
  useEffect(() => setTreeMenu(null), [parts, tabHidden, treeOpen]);
  const openMenu = (event: React.MouseEvent, label: string, items: Part[]) => {
    if (!items.length) return;
    event.preventDefault();
    event.stopPropagation();
    const { left, bottom } = event.currentTarget.getBoundingClientRect();
    const keyboard = !event.clientX && !event.clientY;
    setTreeMenu({ x: keyboard ? left : event.clientX, y: keyboard ? bottom : event.clientY, label, items });
  };
  const showTarget = treeMenu && !treeMenu.items.every(visible);
  const toggleParts = (items: Part[], show: boolean) => {
    setIsolated(null);
    setHidden(changeVisibility(hidden, items, show));
  };

  const selectPart = (part: Part) => {
    if (!visible(part)) toggleParts([part], true);
    if (part.partId) onPartSelect?.(part.partId);
    setSelected(!part.partId && chosen === part ? null : part.id);
  };

  const setView = (preset: ViewPreset) => viewerRef.current?.setView(preset);
  const openOrientation = () => {
    setSendMenu(null);
    setPreviewDirection([1, 1, 1]);
    setOrientation(viewerRef.current?.beginOrientation());
  };
  const closeOrientation = (direction?: ViewDirection) => {
    orientation?.finish(direction);
    setOrientation(undefined);
    hostRef.current?.focus({ preventScroll: true });
  };

  useEffect(() => {
    if (tabHidden || exportOpen || state.status !== "ready") {
      orientation?.finish();
      if (orientation) setOrientation(undefined);
      return;
    }
    const host = hostRef.current;
    if (!host) return;
    const keydown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      const target = event.target;
      if (!(target instanceof HTMLElement)) return;
      const space = event.code === "Space";
      if (orientation) {
        if (!host.parentElement?.contains(target) && target !== document.body) return;
        if (event.key !== "Escape" && (!space || target.closest("button, select"))) return;
      } else if (!space || pointerDown.current || (target !== host && !(target === document.body && host.matches(":hover")))) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      if (orientation) {
        orientation.finish();
        setOrientation(undefined);
        host.focus({ preventScroll: true });
      } else {
        setSendMenu(null);
        setPreviewDirection([1, 1, 1]);
        setOrientation(viewerRef.current?.beginOrientation());
      }
    };
    window.addEventListener("keydown", keydown, true);
    return () => window.removeEventListener("keydown", keydown, true);
  }, [orientation, tabHidden, exportOpen, state.status]);

  const clusters = useMemo(() => {
    const buckets = new Map<string, number[]>();
    for (const group of groups) {
      for (const part of group.parts) {
        const key = group.partName ? part.ancestors[0]?.id ?? group.file :
          groups.length > 1 ? group.file : part.ancestors.at(-1)?.id ?? "";
        const list = buckets.get(key) ?? [];
        list.push(part.index);
        buckets.set(key, list);
      }
    }
    return Array.from(buckets.values());
  }, [groups]);

  useEffect(() => {
    if (state.status !== "ready") return;
    viewerRef.current?.setSection(tool === "section" ? axis : null, cut, reverse);
  }, [state.status, tool, axis, cut, reverse]);

  useEffect(() => {
    if (state.status !== "ready") return;
    const units = byGroup && clusters.length > 1 ? clusters :
      Array.from({ length: state.parts }, (_, index) => [index]);
    viewerRef.current?.setExplosion(tool === "explode" ? spread : 0, units);
  }, [state, clusters, byGroup, tool, spread]);

  const changeTool = (next: typeof tool) => {
    setPicked([]);
    setMeasureMode(false);
    setTool(next);
    setCut(50);
    setReverse(false);
    setSpread(next === "explode" ? 30 : 0);
  };

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.currentTarget.focus({ preventScroll: true });
    pointerDown.current = event.isPrimary
      ? { x: event.clientX, y: event.clientY, button: event.button, id: event.pointerId }
      : null;
  };

  const onPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerDown.current;
    if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) pointerDown.current = null;
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerDown.current;
    pointerDown.current = null;
    if (!start || start.id !== event.pointerId || start.button !== event.button || ![0, 2].includes(event.button)) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) return;
    const viewer = viewerRef.current;
    if (!viewer || previewing || fallback || state.status !== "ready") return;
    const hit = viewer.pick(event.clientX, event.clientY);
    // Ctrl/⌘ collects faces, to act on several parts at once.
    const add = event.ctrlKey || event.metaKey;
    // Exploded views suppress the measurement inspector but still allow joint picks.
    if (exploded) {
      const part = hit && parts[hit.mesh]?.partId;
      onJointPick?.(hit && part ? [{ part, point: hit.point.toArray() }] : []);
    }
    if (event.button === 2) {
      if (!hit) {
        if (solo || hidden.size) setSendMenu({ x: event.clientX, y: event.clientY, selection: picked });
        return;
      }
      if (exploded) return;
      const selection = picked.length > 1 && picked.some(face => face.mesh === hit.mesh && face.face === hit.face)
        ? picked : [hit];
      setSelected(parts[hit.mesh]?.id ?? null);
      setPicked(selection);
      setSendMenu({ x: event.clientX, y: event.clientY, selection, mesh: hit.mesh });
      return;
    }
    if (!hit) {
      if (!event.shiftKey && !add) {
        setPicked([]);
        setSelected(null);
      }
      return;
    }
    const part = parts[hit.mesh];
    if (part) {
      setSelected(part.id);
      if (!measureMode && !event.shiftKey && !add) {
        if (part.partId) onPartSelect?.(part.partId);
        if (!filtered.some(({ matches }) => matches.includes(part))) setQuery("");
        setTreeOpen(true);
        setReveal(part);
      }
    }
    if (exploded) return;
    if (add) {
      setPicked(current => {
        const rest = current.filter(face => face.mesh !== hit.mesh || face.face !== hit.face);
        return rest.length < current.length ? rest : [...current, hit];
      });
      return;
    }
    if (measureMode || event.shiftKey) {
      setPicked(current => (current.length === 1 ? [current[0], hit] : [hit]));
      return;
    }
    setPicked(current =>
      current.length === 1 && current[0].mesh === hit.mesh && current[0].face === hit.face ? [] : [hit],
    );
  };

  const unit = state.status === "ready" && state.unit ? state.unit : "";
  const pairMeasure = useMemo(() => computePairMeasure(picked), [picked]);

  const sendToChat = () => {
    if (picked.length === 0) return;
    const detail = buildSelectionPayload({ path, unit, state, picked, pairMeasure, project, groups });
    window.dispatchEvent(new CustomEvent("mutis-preview-selection", { detail }));
    notify(t.model.sentToChat);
  };

  const single = picked.length === 1 ? picked[0] : null;
  useEffect(() => {
    onJointPick?.(measureMode || exploded ? [] : picked.flatMap(face => {
      const part = parts[face.mesh]?.partId;
      return part ? [{ part, point: face.point.toArray() }] : [];
    }));
  }, [picked, parts, measureMode, exploded, onJointPick]);
  const loadingProject = project !== undefined && state.status === "loading";
  const emptyProject = !!project && state.status === "ready" && !state.parts;
  const unitSuffix = unit ? ` ${unit}` : "";

  return (
    <div className={styles.wrap}>
      <div className={`${styles.stage} ${styles.backdrop}`} data-background={background}>
        {(loadingProject || (state.status === "ready" && (groups.length > 0 || warningCount > 0))) && (
          <ModelTreePanel
            path={path}
            project={project}
            projectName={projectName}
            loadingProject={loadingProject}
            emptyProject={emptyProject}
            readyParts={state.status === "ready" ? state.parts : undefined}
            groups={groups}
            filtered={filtered}
            parts={parts}
            chosen={chosen}
            solo={solo}
            hasFallback={!!fallback}
            treeOpen={treeOpen}
            onToggleTree={() => {
              setTreeOpen(!treeOpen);
              useAppearance.setState({ treeOpen: !treeOpen });
            }}
            exportOpen={exportOpen}
            setExportOpen={setExportOpen}
            exportBlocked={exportBlocked}
            warnings={warnings}
            tabHidden={tabHidden}
            hostRef={hostRef}
            cardsRef={cardsRef}
            query={query}
            setQuery={setQuery}
            visible={visible}
            toggleParts={toggleParts}
            setIsolated={setIsolated}
            selectPart={selectPart}
            openMenu={openMenu}
            onZoomToPart={(index) => {
              viewerRef.current?.zoomToPart(index);
              if (hostRef.current && hostRef.current.clientWidth < 620) setTreeOpen(false);
            }}
            outline={outline}
            swatch={swatch}
            groupControls={groupControls}
          />
        )}
        <div
          ref={hostRef}
          tabIndex={0}
          aria-label="Mô hình 3D · Space để chọn hướng nhìn"
          aria-keyshortcuts="Space"
          className={`${styles.canvasHost} ${measureMode ? styles.canvasHostMeasure : ""}`}
          style={project && !live && state.status === "loading" ? { visibility: "hidden" } : undefined}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerCancel={() => { pointerDown.current = null; }}
          onPointerUp={onPointerUp}
          onContextMenu={event => event.preventDefault()}
          onWheel={() => setSendMenu(null)}
        />
        {orientation && (
          <OrientationOverlay
            orientation={orientation}
            previewDirection={previewDirection}
            setPreviewDirection={setPreviewDirection}
            previewCanvas={previewCanvas}
            onClose={closeOrientation}
          />
        )}
        {!tabHidden && treeOpen && treeMenu && (
          <ContextMenu x={treeMenu.x} y={treeMenu.y} label={treeMenu.label} onClose={() => setTreeMenu(null)}
            items={[{
              id: "visibility", label: (showTarget ? "Hiện " : "Ẩn ") + treeMenu.label,
              icon: showTarget ? <Eye size={16} /> : <EyeOff size={16} />,
              onSelect: () => toggleParts(treeMenu.items, !!showTarget),
            }]} />
        )}
        {!tabHidden && sendMenu?.selection === picked && (
          <ContextMenu x={sendMenu.x} y={sendMenu.y} label={menuPart?.name ?? "Hiển thị vật thể"}
            onClose={() => setSendMenu(null)}
            items={[
              ...(sendMenu.mesh !== undefined ? [
                { id: "send-to-chat", label: t.model.sendToChat, icon: <Send size={15} />, onSelect: sendToChat },
              ] : []),
              ...(menuPart ? [
                { id: "hide", label: "Ẩn vật thể", icon: <EyeOff size={16} />, onSelect: () => toggleParts([menuPart], false) },
              ] : []),
              ...(solo ? [
                { id: "restore", label: "Khôi phục hiển thị", icon: <Focus size={16} />, onSelect: () => setIsolated(null) },
              ] : menuPart ? [
                { id: "isolate", label: "Chỉ hiện vật thể này", icon: <Focus size={16} />, onSelect: () => setIsolated(menuPart.id) },
              ] : []),
              ...(hidden.size ? [
                { id: "show-all", label: "Hiện tất cả", icon: <Eye size={16} />, onSelect: () => toggleParts(parts, true) },
              ] : []),
            ]} />
        )}

        {renderModelToolbar({
          state,
          project,
          loadingProject,
          emptyProject,
          previewing,
          hasFallback: !!fallback,
          exploded,
          mode,
          background,
          edges,
          keepSharp,
          measureMode,
          tool,
          onBack,
          cadTools,
          cadSettings,
          historyTools,
          onSetView: setView,
          onChangeMode: nextMode => useAppearance.setState({ mode: nextMode }),
          onChangeBackground: nextBg => useAppearance.setState({ background: nextBg }),
          onOpenOrientation: openOrientation,
          onToggleEdges: () => setEdges(v => !v),
          onToggleSharp: toggleSharp,
          onToggleMeasure: () => { setMeasureMode(v => !v); setPicked([]); },
          onChangeTool: changeTool,
          onReload: () => setReloadKey(k => k + 1),
        })}
        {tool && state.status === "ready" && (
          <ModelViewTools
            tool={tool}
            axis={axis}
            cut={cut}
            reverse={reverse}
            spread={spread}
            byGroup={byGroup}
            clusterCount={clusters.length}
            onChangeAxis={a => { setAxis(a); setPicked([]); }}
            onToggleReverse={() => { setReverse(v => !v); setPicked([]); }}
            onToggleByGroup={() => setByGroup(v => !v)}
            onChangeCut={value => { setPicked([]); setCut(value); }}
            onChangeSpread={value => { setPicked([]); setMeasureMode(false); setSpread(value); }}
            onChangeTool={changeTool}
          />
        )}

        {state.status === "loading" && !previewing && (
          <div className={styles.progress}>
            <Spinner inline />
            <span role="status">{project === null ? "Đang mở bản vẽ…" : project?.total ? `Đang dựng ${state.done ?? 0}/${project.total} chi tiết…` : state.total
              ? `${state.done}/${state.total} file · ${Math.floor(100 * (state.done ?? 0) / state.total)}%${state.failed ? ` · ${state.failed} lỗi` : ""}`
              : "Đang tải…"}</span>
            {project !== null && <Button size="sm" onClick={() => {
              cancelRef.current?.abort();
              setState({ status: "cancelled" });
            }}>Hủy</Button>}
          </div>
        )}

        {state.status === "cancelled" && (
          <div className={styles.progress}>
            Đã hủy tải
            <Button size="sm" onClick={() => setReloadKey(k => k + 1)}>Tải lại</Button>
          </div>
        )}

        {state.status === "error" && (
          <div className={styles.overlay}>
            <div className={styles.errorCard} role="alert">{state.message}</div>
          </div>
        )}

        {emptyProject && project?.total === 0 && !sketches?.some(s => s.strokes.length) && (
          <div className={styles.hud}>Chọn Sketch hoặc Tạo khối trên thanh công cụ phía trên.</div>
        )}
        {state.status === "ready" && !emptyProject && (
          <div className={styles.hud}>
            <span className={styles.dims}>
              {fallback ? fallback.part.name : <>≈ {fmt(state.size[0])} × {fmt(state.size[1])} × {fmt(state.size[2])}{unitSuffix} · {t.model.parts(state.parts)}</>}
            </span>
            <span className={styles.hint}>{exploded ? "Tạm khóa đo khi tách cụm · Xuất STEP giữ vị trí gốc"
              : tool === "section" ? "Chỉ cắt để xem · Đo toàn mặt và xuất hình gốc"
              : measureMode ? t.model.measureHint : t.model.hint}</span>
          </div>
        )}
      </div>

      {!tabHidden && picked.length > 0 && (
        <ModelInspector
          single={single}
          pairMeasure={pairMeasure}
          unit={unit}
          unitSuffix={unitSuffix}
          expanded={expanded}
          spread={spread}
          canSketch={!!onSketch}
          onSketchFace={(face) => {
            const target = viewerRef.current?.sketchFace(face);
            if (target) onSketch?.(target);
          }}
          onSendToChat={sendToChat}
          onClear={() => setPicked([])}
        />
      )}
    </div>
  );
}

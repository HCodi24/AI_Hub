"use client";

import { Input } from "@/components/input/input";
import { Toolbar } from "@/components/surface/surface";
import { useContext, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Compass, Fullscreen, Minimize, MoreHorizontal } from "lucide-react";
import { ModelWorkspace } from "./model-workspace";
import { ContextMenu } from "@/components/sidebar/context-menu";
import { Dropdown } from "@/components/select/select";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { AlertTriangle, Box, ChevronRight, Download, Eye, EyeOff, Focus, Layers, Maximize2, PanelLeft, RotateCw, Ruler, ScanEye, Scissors, Send, X, ZoomIn } from "lucide-react";
import { CadFileIcon } from "@/components/icons/cad-file-icon";
import { configApi } from "@/apis/config.api";
import { stepCache } from "@/lib/cad/step-cache";
import { GeometryCache, decodeParts, type ProjectStream } from "@/lib/cad/geometry-cache";
import { useLiveBuild } from "../cad-editor/live-build";
import { stepConcurrency } from "@/lib/cad/load-model";
import { ModelReader, StepReferenceError, stepPlaneGap, type LoadedModel, type ModelCache } from "@/lib/cad/load-model";
import { changeVisibility, filterGroups, isVisible, partsFor, type Part, type StepGroup } from "@/lib/cad/assembly-parts";
import { StepExportDialog } from "./step-export-dialog";
import { AssemblyTree, SinglePartRow, type GroupControls } from "./assembly-tree";
import { Button } from "@/components/button/button";
import { IconButton } from "@/components/icon-button/icon-button";
import { Spinner } from "@/components/spinner/spinner";
import { notify } from "@/components/toast/toast";
import { ApiError } from "@/lib/http";
import { getLocalModelBytes, isLocalModelPath, localModelDisplayName } from "@/lib/cad/local-model-cache";
import type { DisplayMode, ModelViewer, PickedFace, SectionAxis, ViewDirection, ViewPreset } from "@/lib/cad/model-viewer";
import { previewText as t } from "@/text/preview";
import styles from "./model-pane.module.css";

export const useAppearance = create<{ mode: DisplayMode; background: string; treeOpen?: boolean }>()(
  persist(() => ({ mode: "Original" as DisplayMode, background: "auto" }), { name: "mutis:cad-appearance" }),
);

const useMotionQuality = create<{ keepSharp: boolean; toggle: () => void }>()(
  persist(set => ({
    keepSharp: false,
    toggle: () => set(state => ({ keepSharp: !state.keepSharp })),
  }), { name: "mutis:cad-motion-quality" }),
);

type LoadState =
  | { status: "loading"; done?: number; total?: number; failed?: number }
  | { status: "cancelled" }
  | { status: "error"; message: string }
  | { status: "ready"; parts: number; size: [number, number, number]; unit: "mm" | null; brep: boolean };

const fmt = (value: number) => Number(value.toFixed(2)).toString();
const fmtNormal = (value: number) => Number((Math.abs(value) < 1e-4 ? 0 : value).toFixed(3)).toString();

function loadErrorMessage(error: unknown) {
  if (error instanceof StepReferenceError) return error.message;
  if (error instanceof ApiError) {
    if (error.status === 404) return error.message || t.model.backendOutdated;
    return error.message;
  }
  if (error instanceof Error && /webgl/i.test(error.message)) return t.model.webglUnavailable;
  return t.model.loadFailed;
}

async function loadAssembly(folder: string, signal: AbortSignal, reader: ModelReader, viewer: ModelViewer,
  progress: (state: LoadState) => void) {
  const files = (await configApi.listDir(folder, signal))
    .filter(entry => !entry.dir && /\.ste?p$/i.test(entry.name));
  const groups: StepGroup[] = [];
  const referenced = new Set<string>();
  const prefix = folder.replace(/[\\/]$/, "") + (folder.includes("\\") ? "\\" : "/");
  let failed = 0, count = 0;
  const report = () => progress({ status: "loading", done: groups.length, total: files.length, failed });
  const read = (file: string) => configApi.readModel(prefix + file, signal, true);
  const skip = (file: string) => referenced.has(file.toLowerCase());
  signal.throwIfAborted();
  report();
  for await (const { file, model, error } of reader.loadFolder(files, read, skip, signal)) {
    const group: StepGroup = { file, parts: [], error };
    if (!skip(file) && model?.meshes.length) {
      for (const name of model.references ?? []) referenced.add(name.toLowerCase());
      group.source = model.source;
      group.meshes = model.meshes;
      group.parts = partsFor(file, model.meshes, count);
      count += group.parts.length;
      await viewer.append(model, signal, file);
    } else if (!skip(file)) failed++;
    groups.push(group);
    report();
  }
  // A master may appear after its children in directory order.
  const roots = groups.filter(group => !referenced.has(group.file.toLowerCase()));
  const removed = new Set(groups.filter(group => referenced.has(group.file.toLowerCase()))
    .flatMap(group => group.parts.map(part => part.index)));
  if (removed.size) {
    viewer.removeParts(removed);
    count = 0;
    for (const group of roots) for (const part of group.parts) part.index = count++;
  }
  return { groups: roots, count };
}

function SelectionCard({ children }: { children: ReactNode }) {
  const workspace = useContext(ModelWorkspace);
  const card = <div className={styles.inspector}>{children}</div>;
  if (!workspace || workspace.mode === "split") return card;
  return workspace.inspectorSlot && createPortal(card, workspace.inspectorSlot);
}

function focusSelector(node: HTMLDivElement | null) {
  node?.focus({ preventScroll: true });
}

const quickDirections: ViewDirection[] = [[0, 0, 1], [0, 0, -1], [-1, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0]];

function directionName([x, y, z]: ViewDirection) {
  return [z && (z > 0 ? "Trước" : "Sau"), x && (x > 0 ? "Phải" : "Trái"), y && (y > 0 ? "Trên" : "Dưới")].filter(Boolean).join(" · ");
}

function DisplayTools({ mode, background, detail, measure, section, reload, fullscreen, cad }: {
  cad?: boolean;
  mode: ReactNode; background: ReactNode; detail: ReactNode; measure: ReactNode;
  section: ReactNode; reload: ReactNode; fullscreen: ReactNode;
}) {
  const space = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const menuId = useId();
  const [width, setWidth] = useState(470);
  useEffect(() => {
    const observer = new ResizeObserver(([entry]) => {
      menu.current?.hidePopover();
      setWidth(entry.contentRect.width);
    });
    observer.observe(space.current!);
    return () => observer.disconnect();
  }, []);

  // Measure only the space left after the view controls have collapsed.
  const compact = cad || width < 470;
  const hideMode = width < 350;
  const hideDetail = width < 240;
  const hideSection = width < 180;
  const hideMeasure = width < 120;
  return <div className={styles.toolSpace} ref={space}>
    <div data-glass="preview-chrome" className={styles.pillGroup} role="group" aria-label={t.model.measure}>
      {!hideMode && mode}
      {!compact && background}
      {!hideMode && <span className={styles.divider} aria-hidden="true" />}
      {!hideDetail && detail}
      {!hideMeasure && measure}
      {!hideSection && section}
      {!hideMeasure && <span className={styles.divider} aria-hidden="true" />}
      {compact ? <IconButton className={styles.reloadBtn} aria-label={cad ? "Tùy chọn hiển thị" : "Thêm công cụ"} popoverTarget={menuId}
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (menu.current) {
            menu.current.style.top = rect.bottom + 6 + "px";
            menu.current.style.right = Math.max(4, Math.min(window.innerWidth - rect.right, window.innerWidth - 200)) + "px";
            menu.current.style.maxHeight = Math.max(0, window.innerHeight - rect.bottom - 10) + "px";
          }
        }}><MoreHorizontal size={16} /></IconButton> : reload}
      {fullscreen}
    </div>
    {compact && <div id={menuId} ref={menu} popover="auto" className={styles.toolMenu}
      onClick={event => { if ((event.target as Element).closest("button")) menu.current?.hidePopover(); }}>
      {hideMode && mode}
      {background}
      {hideDetail && detail}
      {hideMeasure && measure}
      {hideSection && section}
      {reload}
    </div>}
  </div>;
}

export function ModelPane({ path, assembly = false, hidden: tabHidden = false, project, projectName, thumbnail, sketches, onSketch, decoded, onBack, outline, onPartSelect, warnings, exportBlocked, previewing, focusIssue, groupControls, cadTools, historyTools }: {
  cadTools?: ReactNode;
  historyTools?: ReactNode;
  groupControls?:GroupControls;
  focusIssue?:{id:string};
  previewing?: boolean;
  exportBlocked?: boolean;
  projectName?: string;
  decoded?: GeometryCache;
  /** Leaves a drawing for the drawing list, from the start of the view bar. */
  onBack?: () => void;
  outline?: (id:string)=>ReactNode;
  onPartSelect?: (id:string)=>void;
  warnings?: string[];
  /** null while opening MSCAD, undefined for standalone model files. */
  path: string; assembly?: boolean; hidden?: boolean; project?: ProjectStream|null;
  thumbnail?: { current: HTMLCanvasElement | null };
  sketches?: import("@/lib/cad/mscad").Sketch[];
  onSketch?: (face: NonNullable<ReturnType<ModelViewer["sketchFace"]>>) => void;
}) {
  const workspace = useContext(ModelWorkspace);
  const live=useLiveBuild();
  const expanded = workspace && workspace.mode !== "split";
  const screenLabel = expanded ? "Thoát toàn màn hình (Esc)" : "Toàn màn hình";
  const [groups, setGroups] = useState<StepGroup[]>([]);
  const [treeOpen, setTreeOpen] = useState(()=>useAppearance.getState().treeOpen??true);
  const [exportOpen, setExportOpen] = useState(false);
  const [warningOpen, setWarningOpen] = useState(false);
  const warningMenuId = useId();
  const warningMenuRef = useRef<HTMLDivElement>(null);
  const warningBtnRef = useRef<HTMLButtonElement>(null);
  const warningCount = warnings?.length ?? 0;
  useEffect(() => {
    const el = warningMenuRef.current;
    if ((tabHidden || !warningCount) && el?.matches(":popover-open")) el.hidePopover();
  }, [tabHidden, warningCount]);
  useEffect(() => {
    if (!warningOpen || !hostRef.current) return;
    let first = true;
    const observer = new ResizeObserver(() => {
      if (first) { first = false; return; }
      if (warningMenuRef.current?.matches(":popover-open")) warningMenuRef.current.hidePopover();
    });
    observer.observe(hostRef.current);
    return () => observer.disconnect();
  }, [warningOpen]);
  const positionWarningPopover = () => {
    const btn = warningBtnRef.current;
    const el = warningMenuRef.current;
    if (!btn || !el) return;
    const rect = btn.getBoundingClientRect();
    const popWidth = Math.min(360, window.innerWidth - 16);
    const spaceRight = window.innerWidth - rect.right - 16;
    if (spaceRight >= Math.min(260, popWidth)) {
      const top = Math.max(8, Math.min(rect.top, window.innerHeight - 180));
      el.style.left = `${rect.right + 8}px`;
      el.style.top = `${top}px`;
      el.style.maxWidth = `${Math.min(360, spaceRight)}px`;
      el.style.maxHeight = `${Math.max(140, window.innerHeight - top - 12)}px`;
    } else {
      const top = Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 200));
      el.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - popWidth - 8))}px`;
      el.style.top = `${top}px`;
      el.style.maxWidth = `${popWidth}px`;
      el.style.maxHeight = `${Math.max(140, window.innerHeight - top - 12)}px`;
    }
  };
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
  const setBranchesOpen = (open: boolean) => {
    cardsRef.current?.querySelectorAll("details").forEach(branch => { branch.open = open; });
  };
  const [reveal, setReveal] = useState<Part | null>(null);
  const hostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<ModelViewer | null>(null);
  const fallback=project?.fallback;
  useEffect(()=>{
    if(!focusIssue)return;
    setTreeOpen(true);
    if(fallback?.part.id===focusIssue.id){
      const index=groups.at(-1)?.parts[0]?.index;
      if(index!==undefined)viewerRef.current?.zoomToPart(index);
    }else{
      const index=project?.items.findIndex(item=>item.part.id===focusIssue.id);
      const target=index!==undefined?groups[index]?.parts[0]:undefined;
      if(!target)return;
      setIsolated(null);
      setHidden(previous=>changeVisibility(previous,[target],true));
      setQuery("");
      setSelected(target.id);
      setReveal(target);
      viewerRef.current?.zoomToPart(target.index);
    }
  },[focusIssue,groups,fallback,project]);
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

  useEffect(()=>()=>{
    viewerRef.current?.dispose();
    viewerRef.current=null;
  },[path]);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    if(project===null){
      setState({status:"loading"});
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

    setState({ status: "loading",done:0,total:project?.total });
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
        let parts: number;
        let unit: LoadedModel["unit"] = "mm";
        let brep = true;
        if (project) {
          const list: StepGroup[] = [];
          let nextProgress=0;
          parts = 0;
          const memory=(navigator as Navigator & {deviceMemory?:number}).deviceMemory;
          const width=stepConcurrency(project.total,navigator.hardwareConcurrency||2,memory);
          const lanes=Array.from({length:width},(_,i)=>i?new ModelReader():reader);
          const dispose=()=>lanes.slice(1).forEach(lane=>lane.dispose());
          signal.addEventListener("abort",dispose,{once:true});
          const {Color}=await import("three");
          const cache=decoded??new GeometryCache();
          try {
            for await(const batch of project.batches(signal)){
              const stream=decodeParts(batch.map(p=>p.solid),width,cache,(solid,i)=>{
                const bytes=Object.assign(new Uint8Array(solid.step.slice(0)),{nativePacket:solid.packet.slice(0)});
                return lanes[i].read(bytes,"part.step",false);
              },signal);
              let index=0;
              for await(const model of stream) {
                const {part,solid,treePath}=batch[index++];
                const file = part.name + "-" + part.id.slice(0, 8) + ".step";
                signal.throwIfAborted();
                const rgb = new Color(part.color);
                const meshes = model.meshes.map(mesh => ({ ...mesh, name: part.name, color: [rgb.r, rgb.g, rgb.b] as [number,number,number] }));
                const pathLabels = treePath ?? (part.folder ? [part.folder] : []);
                list.push({ file, partName: part.name, source: new Uint8Array(solid.step), meshes, parts: partsFor(file, meshes, parts, pathLabels, !!part.group && !!treePath).map(p=>({...p,partId:part.id})) });
                parts += meshes.length;
                await localViewer.append({ ...model, meshes }, signal, file);
                signal.throwIfAborted();
                const now=performance.now();
                if(now>=nextProgress || list.length===project.total){
                  setState({status:"loading",done:list.length,total:project.total});
                  nextProgress=now+16;
                }
              }
            }
            signal.throwIfAborted();
          } finally {signal.removeEventListener("abort",dispose);dispose();}
          setGroups(list);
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
          parts = result.count;
          setGroups(result.groups);
        } else {
          const bytes = isLocalModelPath(path) ? getLocalModelBytes(path) : await configApi.readModel(path, signal, true);
          signal.throwIfAborted();
          if (!bytes) {
            release();
            setState({ status: "error", message: t.model.localExpired });
            return;
          }
          const model = await reader.load(bytes, path);
          signal.throwIfAborted();
          parts = model.meshes.length;
          if (!parts) {
            release();
            setState({ status: "error", message: t.model.empty });
            return;
          }
          if ((parts > 1 || model.references?.length || model.meshes[0].ancestors?.length) && /\.ste?p$/i.test(path)) {
            const file = localModelDisplayName(path);
            setGroups([{ file, source: model.source, meshes: model.meshes, parts: partsFor(file, model.meshes, 0) }]);
          }
          unit = model.unit;
          brep = model.brep;
          await localViewer.append(model, signal);
          signal.throwIfAborted();
        }
        setTreeOpen(project?.total===0 || (useAppearance.getState().treeOpen ?? (Boolean(project) || (host.clientWidth || initialWidth) >= 620)));
        if (sketches) localViewer.showSketches(sketches);
        if(project?.fallback?.sketch)localViewer.showSketches([project.fallback.sketch],0xe04732);
        if(project?.missingRegions.length)localViewer.showMissingRegions(project.missingRegions);
        localViewer.setLoading(false);
        if (thumbnail && project && !project.fallback && project.items.length===project.total) {
          const canvas = document.createElement("canvas");
          canvas.width = canvas.height = 256;
          localViewer.previewOrientation([1,1,1],canvas);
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
        setState({ status: "ready", parts, size: dims, unit, brep });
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
      if(project)signal.removeEventListener("abort",release);
      controller.abort();
    };
  }, [path, reloadKey, assembly, project, thumbnail, sketches, decoded]);

  useEffect(() => {
    viewerRef.current?.setKeepSharp(keepSharp);
  }, [keepSharp]);

  useEffect(() => {
    viewerRef.current?.setDisplayMode(mode);
  }, [mode]);

  useEffect(() => {
    viewerRef.current?.setEdges(edges);
  }, [edges]);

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
    if(part.partId)onPartSelect?.(part.partId);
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
      if (orientation) closeOrientation();
      else openOrientation();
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
    if (event.button === 2) {
      if (!hit) {
        if (solo || hidden.size) setSendMenu({ x: event.clientX, y: event.clientY, selection: picked });
        return;
      }
      if (exploded) return;
      const selection = picked.length === 2 && picked.some(face => face.mesh === hit.mesh && face.face === hit.face)
        ? picked : [hit];
      setSelected(parts[hit.mesh]?.id ?? null);
      setPicked(selection);
      setSendMenu({ x: event.clientX, y: event.clientY, selection, mesh: hit.mesh });
      return;
    }
    if (!hit) {
      if (!event.shiftKey) {
        setPicked([]);
        setSelected(null);
      }
      return;
    }
    const part = parts[hit.mesh];
    if (part) {
      setSelected(part.id);
      if (!measureMode && !event.shiftKey) {
        if(part.partId)onPartSelect?.(part.partId);
        if (!filtered.some(({ matches }) => matches.includes(part))) setQuery("");
        setTreeOpen(true);
        setReveal(part);
      }
    }
    if (exploded) return;
    if (measureMode || event.shiftKey) {
      setPicked((current) => (current.length === 1 ? [current[0], hit] : [hit]));
      return;
    }
    setPicked((current) =>
      current.length === 1 && current[0].mesh === hit.mesh && current[0].face === hit.face ? [] : [hit],
    );
  };

  const unit = state.status === "ready" && state.unit ? state.unit : "";

  const pairMeasure = useMemo(() => {
    if (picked.length !== 2) return null;
    const [a, b] = picked;
    const dist = a.point.distanceTo(b.point);
    const dx = Math.abs(b.point.x - a.point.x);
    const dy = Math.abs(b.point.y - a.point.y);
    const dz = Math.abs(b.point.z - a.point.z);
    const gap = stepPlaneGap(a.surface, b.surface);
    const parallel = a.normal && b.normal && Math.abs(a.normal.dot(b.normal)) > 0.999999;
    const planeDist = gap ?? (parallel && a.normal && !(a.surface?.plane && b.surface?.plane)
      ? Math.abs(b.point.clone().sub(a.point).dot(a.normal)) : null);
    return { dist, dx, dy, dz, planeDist, analytic: gap !== null };
  }, [picked]);

  const sendToChat = () => {
    if (picked.length === 0) return;
    const isLocal = isLocalModelPath(path);
    const fileName = localModelDisplayName(path);
    const suffix = unit ? ` ${unit}` : "";
    const lines = [`Mô hình 3D: ${isLocal ? fileName : path}`];
    lines.push("- B-Rep: tính từ hình học STEP. Dấu ≈: gần đúng theo lưới hiển thị.");
    if (state.status === "ready") {
      lines.push(`- Kích thước tổng: ≈ ${fmt(state.size[0])} × ${fmt(state.size[1])} × ${fmt(state.size[2])}${suffix} (${state.parts} chi tiết)`);
    }
    picked.forEach((face, idx) => {
      const part=project?.items[groups.findIndex(g=>g.parts.some(p=>p.index===face.mesh))]?.part;
      if(part) lines.push("- Part ID: "+part.id);
      const label = t.model.faceLabel(face.brep, face.face);
      const normalText = face.normal
        ? `pháp tuyến (${fmtNormal(face.normal.x)}, ${fmtNormal(face.normal.y)}, ${fmtNormal(face.normal.z)})`
        : t.model.curved;
      lines.push(
        `- Lựa chọn ${idx + 1}: ${face.part} · ${label}${face.surface ? " · STEP #" + face.surface.id : ""} · diện tích ${face.surface?.area != null ? "B-Rep " : "≈ "}${fmt(face.area)}${unit ? ` ${unit}²` : ""} · ≈ ${normalText} · điểm ≈ (${fmt(face.point.x)}, ${fmt(face.point.y)}, ${fmt(face.point.z)})`,
      );
      if (face.surface?.diameter) lines.push(`- Đường kính B-Rep: Ø${fmt(face.surface.diameter)}${suffix}`);
    });
    if (pairMeasure) {
      lines.push(`- Khoảng cách giữa 2 điểm: ≈ ${fmt(pairMeasure.dist)}${suffix} (ΔX ${fmt(pairMeasure.dx)}, ΔY ${fmt(pairMeasure.dy)}, ΔZ ${fmt(pairMeasure.dz)})`);
      if (pairMeasure.planeDist !== null) {
        lines.push(`- Khoảng cách vuông góc giữa 2 mặt song song: ${pairMeasure.analytic ? "B-Rep " : "≈ "}${fmt(pairMeasure.planeDist)}${suffix}`);
      }
    }
    const label = picked.length === 2 && pairMeasure
      ? `${fileName} · Đo ${pairMeasure.analytic ? "" : "≈ "}${fmt(pairMeasure.planeDist ?? pairMeasure.dist)}${suffix}`
      : `${fileName} · ${t.model.faceLabel(picked[0].brep, picked[0].face)}`;
    window.dispatchEvent(new CustomEvent("mutis-preview-selection", { detail: { label, text: lines.join("\n") } }));
    notify(t.model.sentToChat);
  };

  const single = picked.length === 1 ? picked[0] : null;
  const loadingProject=project!==undefined && state.status==="loading";
  const emptyProject=!!project && state.status==="ready" && !state.parts;
  const unitSuffix = unit ? ` ${unit}` : "";

  return (
    <div className={styles.wrap}>
      <div className={`${styles.stage} ${styles.backdrop}`} data-background={background}>
        {(loadingProject || (state.status === "ready" && (groups.length > 0 || warningCount > 0))) && (
          <aside className={styles.tree} aria-label={project!==undefined?"Chi tiết MSCAD":"Cấu trúc cụm STEP"}>
            <Button variant="plain" type="button" disabled={loadingProject} aria-expanded={treeOpen} title={treeOpen ? "Thu gọn danh sách chi tiết" : "Mở danh sách chi tiết"}
              aria-label={treeOpen ? "Thu gọn danh sách chi tiết" : "Mở danh sách chi tiết"}
              onClick={() => {
                setTreeOpen(!treeOpen);
                useAppearance.setState({ treeOpen: !treeOpen });
              }}>
              <PanelLeft size={16} />
              {treeOpen && <>Chi tiết · {fallback?`${project!.items.length-1} + 1 tạm`:state.status==="ready"?state.parts:project?.total??"…"}</>}
              {groups.some(g => !g.parts.length) && <span className={styles.warning} title="Có file lỗi">!</span>}
            </Button>
            {!emptyProject && <Button variant="plain" type="button" className={styles.exportStep} disabled={loadingProject || exportBlocked} onClick={() => setExportOpen(true)}
              aria-label="Xuất STEP" title={exportBlocked?"Hoàn tất bản nháp trước khi xuất STEP":"Xuất STEP"}>
              <Download size={16} />
              {treeOpen && "Xuất STEP"}
            </Button>}
            {!loadingProject && warningCount > 0 && (
              <>
                <Button variant="plain"
                  type="button"
                  ref={warningBtnRef}
                  className={styles.warningBtn}
                  popoverTarget={warningMenuId}
                  aria-expanded={warningOpen}
                  aria-label={`Cảnh báo tham chiếu (${warningCount})`}
                  title={`Cảnh báo tham chiếu (${warningCount}) · Không chặn lưu hoặc xuất`}
                  onClick={positionWarningPopover}
                >
                  <AlertTriangle size={16} aria-hidden="true" />
                  {treeOpen ? (
                    <>
                      <span>Cảnh báo tham chiếu</span>
                      <span className={styles.warningCount}>{warningCount}</span>
                    </>
                  ) : (
                    <span className={styles.warningBadge} aria-hidden="true">{warningCount}</span>
                  )}
                </Button>
                <div
                  id={warningMenuId}
                  ref={warningMenuRef}
                  popover="auto"
                  className={styles.warningPopover}
                  role="region"
                  aria-label="Cảnh báo tham chiếu"
                  onToggle={event => setWarningOpen(event.currentTarget.matches(":popover-open"))}
                >
                  <div className={styles.warningHeader}>
                    <span className={styles.warningTitle}>
                      <AlertTriangle size={14} aria-hidden="true" />
                      Cảnh báo tham chiếu ({warningCount})
                    </span>
                    <Button variant="plain"
                      type="button"
                      className={styles.warningClose}
                      aria-label="Đóng cảnh báo"
                      title="Đóng"
                      onClick={() => warningMenuRef.current?.hidePopover()}
                    >
                      <X size={14} />
                    </Button>
                  </div>
                  <p className={styles.warningNote}>Không chặn lưu hoặc xuất STEP.</p>
                  <ul className={styles.warningList}>
                    {warnings!.map((warning, i) => <li key={i}>{warning}</li>)}
                  </ul>
                </div>
              </>
            )}
            {!loadingProject && !exportBlocked && exportOpen && <StepExportDialog groups={groups} visible={visible}
              initialName={project ? projectName || "Bản vẽ" : localModelDisplayName(path)}
              close={() => setExportOpen(false)} />}
            {treeOpen && !loadingProject && !emptyProject && <div className={styles.tools}>
              <Input type="search" value={query} onChange={e => setQuery(e.target.value)}
                aria-label="Tìm cụm, file hoặc chi tiết" placeholder="Tìm cụm hoặc chi tiết…" />
              <div className={styles.actions}>
                <Button variant="plain" type="button" title="Hiện tất cả" aria-label="Hiện tất cả" onClick={() => toggleParts(parts, true)}><Eye size={16}/></Button>
                <Button variant="plain" type="button" title="Ẩn tất cả" aria-label="Ẩn tất cả" onClick={() => toggleParts(parts, false)}><EyeOff size={16}/></Button>
                <Button variant="plain" type="button" disabled={!chosen && !solo} aria-pressed={!!solo}
                  onClick={() => setIsolated(solo ? null : chosen?.id ?? null)}>
                  <Focus size={15}/>{solo ? "Khôi phục" : "Cô lập"}
                </Button>
                <Button variant="plain" type="button" disabled={!chosen} title="Phóng tới chi tiết" aria-label="Phóng tới chi tiết"
                  onClick={() => {
                    if (!chosen) return;
                    viewerRef.current?.zoomToPart(chosen.index);
                    if (hostRef.current && hostRef.current.clientWidth < 620) setTreeOpen(false);
                  }}><ZoomIn size={16}/></Button>
              </div>
              {project && (outline || parts.some(p => p.ancestors.length)) && <div className={styles.branchActions}>
                <Button variant="plain" type="button" onClick={() => setBranchesOpen(true)}>Mở tất cả</Button>
                <Button variant="plain" type="button" onClick={() => setBranchesOpen(false)}>Thu gọn tất cả</Button>
              </div>}
            </div>}
            <div className={styles.cards} ref={cardsRef} hidden={!treeOpen}>
              {!filtered.length ? <p>Không tìm thấy chi tiết.</p> :
              project ? <AssemblyTree project openMenu={openMenu} outline={outline} groupControls={groupControls} parts={parts} matches={query.trim() ? filtered.flatMap(g => g.matches) : parts}
                chosen={chosen} visible={visible} toggle={toggleParts} select={selectPart} /> :
              filtered.map(({ group, matches }) => {
                const items = group.parts;
                if (items.length === 1) return <SinglePartRow key={group.file} file={group.file} label={group.file}
                  part={items[0]} openMenu={openMenu} chosen={chosen} visible={visible} toggle={toggleParts} select={selectPart} />;
                const show = !items.every(visible);
                const action = (show ? "Hiện cả nhóm " : "Ẩn cả nhóm ") + group.file;
                return (
                  <div className={styles.fileGroup} key={group.file}>
                    <details open key={query.trim() ? "filtered" : "all"}>
                      <summary title={group.file} aria-haspopup={items.length ? "menu" : undefined}
                        onContextMenu={e => openMenu(e, group.file, items)}>
                        <CadFileIcon kind="step" size={20} aria-hidden="true" />
                        <span>{group.file}</span>
                        <ChevronRight size={14} aria-hidden="true" />
                      </summary>
                      {!items.length && <div className={styles.warning}>{group.error ?? "Không đọc được file"}</div>}
                      <AssemblyTree openMenu={openMenu} parts={items} matches={matches} chosen={chosen} visible={visible} toggle={toggleParts}
                        select={selectPart} />
                    </details>
                    {!!items.length && <Button variant="plain" type="button" className={styles.groupToggle} title={action}
                      aria-label={action} onClick={() => toggleParts(items, show)}>
                      {show ? <EyeOff size={15}/> : <Eye size={15}/>}
                    </Button>}
                  </div>
                );
              })}
            </div>
          </aside>
        )}
        <div
          ref={hostRef}
          tabIndex={0}
          aria-label="Mô hình 3D · Space để chọn hướng nhìn"
          aria-keyshortcuts="Space"
          className={`${styles.canvasHost} ${measureMode ? styles.canvasHostMeasure : ""}`}
          style={project && !live && state.status==="loading"?{visibility:"hidden"}:undefined}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerCancel={() => { pointerDown.current = null; }}
          onPointerUp={onPointerUp}
          onContextMenu={event => event.preventDefault()}
          onWheel={() => setSendMenu(null)}
        />
        {orientation && (
          <div className={styles.orientation} role="dialog" aria-label="Chọn hướng nhìn"
            tabIndex={-1} ref={focusSelector}>
            <svg viewBox="-2 -2 4 4" aria-hidden="true" onClick={event => {
              if (event.target === event.currentTarget) closeOrientation();
            }}>
              {orientation.faces.filter(face => face.visible).sort((a, b) => Number(b.wing) - Number(a.wing)).map(({ points, direction, wing }) => (
                <polygon key={direction.join()} points={points} data-wing={wing} data-axes={direction.filter(Boolean).length} onClick={() => closeOrientation(direction)}
                  onPointerEnter={() => setPreviewDirection(direction)}>
                  <title>{directionName(direction)}</title>
                </polygon>
              ))}
            </svg>
            <div className={styles.viewPreview}>
              <strong>{directionName(previewDirection)}</strong>
              <canvas ref={previewCanvas} width={512} height={512} aria-label="Xem trước hướng nhìn" />
              <span>Bấm vào mặt để đổi hướng nhìn</span>
            </div>
            <div className={styles.viewPalette}>
              <div>
                <strong>Hướng nhìn</strong>
                <Button variant="plain" type="button" className={styles.chipBtn} title="Đóng (Esc)" aria-label="Đóng (Esc)" onClick={() => closeOrientation()}><X size={16} /></Button>
              </div>
              <div>
                {quickDirections.map(direction => (
                  <Button variant="plain" type="button" key={direction.join()} className={styles.chipBtn} onPointerEnter={() => setPreviewDirection(direction)}
                    onFocus={() => setPreviewDirection(direction)} onClick={() => closeOrientation(direction)}>{directionName(direction)}</Button>
                ))}
                <Button variant="plain" type="button" className={styles.chipBtn} onPointerEnter={() => setPreviewDirection([1, 1, 1])}
                  onFocus={() => setPreviewDirection([1, 1, 1])} onClick={() => closeOrientation([1, 1, 1])}>Đẳng trục</Button>
              </div>
              <Dropdown aria-label="Tất cả hướng nhìn" defaultValue="" onChange={event => closeOrientation(orientation.faces[Number(event.target.value)].direction)}>
                <option disabled value="">Tất cả 26 hướng</option>
                {orientation.faces.map(({ direction }, index) => <option key={index} value={index}>{directionName(direction)}</option>)}
              </Dropdown>
            </div>
          </div>
        )}
        {!tabHidden && treeOpen && treeMenu && (
          <ContextMenu x={treeMenu.x} y={treeMenu.y} label={treeMenu.label} onClose={() => setTreeMenu(null)}
            items={[{
              id: "visibility", label: (showTarget ? "Hiện " : "Ẩn ") + treeMenu.label,
              icon: showTarget ? <Eye size={16}/> : <EyeOff size={16}/>,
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
                { id: "hide", label: "Ẩn vật thể", icon: <EyeOff size={16}/>, onSelect: () => toggleParts([menuPart], false) },
              ] : []),
              ...(solo ? [
                { id: "restore", label: "Khôi phục hiển thị", icon: <Focus size={16}/>, onSelect: () => setIsolated(null) },
              ] : menuPart ? [
                { id: "isolate", label: "Chỉ hiện vật thể này", icon: <Focus size={16}/>, onSelect: () => setIsolated(menuPart.id) },
              ] : []),
              ...(hidden.size ? [
                { id: "show-all", label: "Hiện tất cả", icon: <Eye size={16}/>, onSelect: () => toggleParts(parts, true) },
              ] : []),
            ]} />
        )}

        <Toolbar className={styles.floatingBar} data-cad={!!cadTools || undefined}>
          <div data-glass="preview-chrome" className={styles.pillGroup} role="group" aria-label={t.model.fit}>
            {onBack && <>
              <Button variant="plain" type="button" className={styles.chipBtn} title="Về danh sách MSCAD" aria-label="Về danh sách MSCAD" onClick={onBack}>
                {/* eslint-disable-next-line @next/next/no-img-element -- the small app mark, as in the sidebar */}
                <img src="/app/brand/mutis-logo.svg" width={16} height={16} alt="" />
              </Button>
              <span className={styles.divider} data-collapse="fit" aria-hidden="true" />
            </>}
            {historyTools}
            <Button variant="plain" type="button" className={styles.chipBtn} data-collapse={onBack ? "fit" : undefined} title={t.model.fit} onClick={() => setView("iso")}>
              <Maximize2 size={13} aria-hidden="true" />
              <span>{t.model.fit}</span>
            </Button>
            <span className={styles.divider} data-collapse="compass" aria-hidden="true" />
            <Button variant="plain" type="button" className={styles.chipBtn} data-collapse="views" onClick={() => setView("top")}>{t.model.top}</Button>
            <Button variant="plain" type="button" className={styles.chipBtn} data-collapse="views" onClick={() => setView("front")}>{t.model.front}</Button>
            <Button variant="plain" type="button" className={styles.chipBtn} data-collapse="views" onClick={() => setView("right")}>{t.model.right}</Button>
            <Button variant="plain" type="button" className={styles.chipBtn} data-collapse="compass" title="Hướng nhìn (Space)" aria-label="Hướng nhìn (Space)"
              disabled={state.status !== "ready"} onClick={openOrientation}><Compass size={15} /></Button>
          </div>

          {cadTools}
          <DisplayTools cad={!!cadTools}
            mode={
              <Dropdown className={styles.displaySelect} value={mode} title="Chế độ hiển thị" aria-label="Chế độ hiển thị"
                onChange={event => useAppearance.setState({ mode: event.target.value as DisplayMode })}>
                <option>Original</option>
                <option>CAD</option>
                <option>Studio</option>
              </Dropdown>}
            background={
              <Dropdown className={styles.displaySelect} value={background} title="Nền mô hình" aria-label="Nền mô hình"
                onChange={event => useAppearance.setState({ background: event.target.value })}>
                <option value="auto">Nền tự động</option>
                <option value="light">Nền sáng</option>
                <option value="dark">Nền tối</option>
                <option value="gradient">Nền chuyển sắc</option>
              </Dropdown>}
            detail={<>
              <Button variant="plain"
                type="button"
                className={styles.chipBtn}
                aria-pressed={edges}
                title={t.model.edgesTitle}
                onClick={() => setEdges((v) => !v)}
              >
                <Box size={13} aria-hidden="true" />
                <span>{t.model.edges}</span>
              </Button>
              <Button variant="plain" type="button" className={styles.chipBtn} aria-pressed={keepSharp}
                aria-label={t.model.keepSharpTitle} title={t.model.keepSharpTitle} onClick={toggleSharp}>
                <ScanEye size={14} aria-hidden="true" />
                <span>{t.model.keepSharp}</span>
              </Button>
            </>}
            measure={
              <Button variant="plain"
                type="button"
                className={styles.chipBtn}
                aria-pressed={measureMode}
                disabled={loadingProject || emptyProject || previewing || !!fallback || exploded}
                title={t.model.measureTitle}
                onClick={() => {
                  setMeasureMode((v) => !v);
                  setPicked([]);
                }}
              >
                <Ruler size={13} aria-hidden="true" />
                <span>{t.model.measure}</span>
              </Button>}
            section={(state.status === "ready" || loadingProject) && <>
              <Button variant="plain" type="button" disabled={loadingProject || emptyProject} className={styles.chipBtn} aria-pressed={tool === "section"}
                title="Mặt cắt hiển thị" onClick={() => changeTool(tool === "section" ? null : "section")}>
                <Scissors size={13} /> <span>Cắt</span>
              </Button>
              {(state.status==="ready"?state.parts>1:(project?.total??0)>1) && <Button variant="plain" type="button" disabled={loadingProject} className={styles.chipBtn} aria-pressed={tool === "explode"}
                title="Tách cụm để xem" onClick={() => changeTool(tool === "explode" ? null : "explode")}>
                <Layers size={13} /> <span>Tách</span>
              </Button>}
            </>}
            reload={<Button variant="plain"
              type="button"
              className={`${styles.chipBtn} ${styles.reloadBtn}`}
              aria-label={t.model.reload}
              title={t.model.reload}
              onClick={() => setReloadKey((k) => k + 1)}
            >
              <RotateCw size={14} aria-hidden="true" /><span>Tải lại</span>
            </Button>}
            fullscreen={workspace && <IconButton type="button" size="sm" className={styles.reloadBtn}
              aria-label={screenLabel} title={screenLabel}
              onClick={() => workspace.setMode(expanded ? "split" : "model")}>
              {expanded ? <Minimize size={16} /> : <Fullscreen size={16} />}
            </IconButton>}
          />
        </Toolbar>
        {tool && state.status === "ready" && (
          <div data-glass="preview-chrome" className={styles.viewTools} role="group" aria-label={tool === "section" ? "Mặt cắt" : "Tách cụm"}>
            {tool === "section" ? <>
              {(["x", "y", "z"] as const).map(a => (
                <Button variant="plain" key={a} type="button" className={styles.chipBtn} aria-pressed={axis === a}
                  onClick={() => { setAxis(a); setPicked([]); }}>{a.toUpperCase()}</Button>
              ))}
              <Button variant="plain" type="button" className={styles.chipBtn} aria-pressed={reverse}
                onClick={() => { setReverse(!reverse); setPicked([]); }}>Đảo hướng</Button>
            </> : clusters.length > 1 && (
              <Button variant="plain" type="button" className={styles.chipBtn} aria-pressed={byGroup}
                onClick={() => setByGroup(!byGroup)}>Theo nhóm</Button>
            )}
            <label>
              <Input type="range" min={0} max={100} value={tool === "section" ? cut : spread}
                aria-label={tool === "section" ? "Vị trí mặt cắt" : "Mức tách cụm"}
                onChange={event => {
                  setPicked([]);
                  if (tool === "section") setCut(event.target.valueAsNumber);
                  else { setMeasureMode(false); setSpread(event.target.valueAsNumber); }
                }} />
              <output>{tool === "section" ? cut : spread}%</output>
            </label>
            <Button variant="plain" type="button" className={styles.chipBtn} onClick={() => changeTool(null)}>Hoàn nguyên</Button>
          </div>
        )}

        {state.status === "loading" && !previewing && (
          <div className={styles.progress}>
            <Spinner inline />
            <span role="status">{project===null?"Đang mở bản vẽ…":project?.total?`Đang dựng ${state.done??0}/${project.total} chi tiết…`:state.total
              ? `${state.done}/${state.total} file · ${Math.floor(100 * (state.done ?? 0) / state.total)}%${state.failed ? ` · ${state.failed} lỗi` : ""}`
              : "Đang tải…"}</span>
            {project!==null && <Button size="sm" onClick={() => {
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

        {emptyProject && project?.total===0 && !sketches?.some(s=>s.strokes.length) && (
          <div className={styles.hud}>Chọn Sketch hoặc Tạo khối trên thanh công cụ phía trên.</div>
        )}
        {state.status === "ready" && !emptyProject && (
          <div className={styles.hud}>
            <span className={styles.dims}>
              {fallback?fallback.part.name:<>≈ {fmt(state.size[0])} × {fmt(state.size[1])} × {fmt(state.size[2])}{unitSuffix} · {t.model.parts(state.parts)}</>}
            </span>
            <span className={styles.hint}>{exploded ? "Tạm khóa đo khi tách cụm · Xuất STEP giữ vị trí gốc"
              : tool === "section" ? "Chỉ cắt để xem · Đo toàn mặt và xuất hình gốc"
              : measureMode ? t.model.measureHint : t.model.hint}</span>
          </div>
        )}
      </div>

      {!tabHidden && picked.length > 0 && (
        <SelectionCard>
          <div className={styles.inspectorMeta}>
            {single && (
              <>
                <span className={styles.inspectorTitle} title={single.part}>
                  {single.surface?.diameter && <>Ø{fmt(single.surface.diameter)}{unitSuffix} · B-Rep · </>}
                  {expanded ? <>{t.model.faceLabel(single.brep, single.face)} · {single.part}</>
                    : <>{single.part} · {t.model.faceLabel(single.brep, single.face)}</>}
                </span>
                <span className={styles.inspectorDetail}>
                  {t.model.area((single.surface?.area != null ? "" : "≈ ") + fmt(single.area), unit)}
                  {single.surface?.area != null && " (B-Rep)"} ·{" "}
                  {single.normal
                    ? t.model.normal(fmtNormal(single.normal.x), fmtNormal(single.normal.y), fmtNormal(single.normal.z))
                    : t.model.curved}
                  {" · ≈ "}
                  {fmt(single.size.x)} × {fmt(single.size.y)} × {fmt(single.size.z)}{unitSuffix}
                </span>
              </>
            )}
            {pairMeasure && (
              <>
                <span className={styles.inspectorTitle}>
                  {pairMeasure.planeDist !== null
                    ? t.model.planeDistance((pairMeasure.analytic ? "" : "≈ ") + fmt(pairMeasure.planeDist), unit) + (pairMeasure.analytic ? " (B-Rep)" : "")
                    : t.model.distance("≈ " + fmt(pairMeasure.dist), unit)}
                </span>
                <span className={styles.inspectorDetail}>
                  {pairMeasure.planeDist !== null && `${t.model.distance("≈ " + fmt(pairMeasure.dist), unit)} · `}
                  ≈ ΔX {fmt(pairMeasure.dx)} · ΔY {fmt(pairMeasure.dy)} · ΔZ {fmt(pairMeasure.dz)}{unitSuffix}
                </span>
              </>
            )}
          </div>
          <div className={styles.inspectorActions}>
            {onSketch && single?.normal && single.brep && !spread && <Button size="sm" onClick={() => {
              const face=viewerRef.current?.sketchFace(single);
              if (face) onSketch(face);
            }}>Vẽ trên mặt</Button>}
            {expanded ? <IconButton type="button" size="sm" onClick={sendToChat}
              aria-label={t.model.sendToChat} title={t.model.sendToChat}>
              <Send size={15} />
            </IconButton> : <Button size="sm" onClick={sendToChat}>
              <Send size={13} aria-hidden="true" /> {t.model.sendToChat}
            </Button>}
            <IconButton
              type="button"
              size="sm"
              aria-label={t.model.clearPick}
              title={t.model.clearPick}
              onClick={() => setPicked([])}
            >
              <X size={14} />
            </IconButton>
          </div>
        </SelectionCard>
      )}
    </div>
  );
}

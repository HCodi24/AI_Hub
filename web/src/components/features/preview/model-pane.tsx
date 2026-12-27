"use client";

import { useContext, useEffect, useMemo, useRef, useState } from "react";
import { Fullscreen, Minimize } from "lucide-react";
import { ModelWorkspace } from "./model-workspace";
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { Box, ChevronRight, Download, Eye, EyeOff, Focus, Layers, Maximize2, PanelLeft, RotateCw, Ruler, ScanEye, Scissors, Send, X, ZoomIn } from "lucide-react";
import { CadFileIcon } from "@/components/icons/cad-file-icon";
import { configApi } from "@/apis/config.api";
import { stepCache } from "@/lib/cad/step-cache";
import { ModelReader, StepReferenceError, stepPlaneGap, type LoadedModel, type ModelCache } from "@/lib/cad/load-model";
import { changeVisibility, filterGroups, isVisible, partsFor, type Part, type StepGroup } from "@/lib/cad/assembly-parts";
import { StepExportDialog } from "./step-export-dialog";
import { AssemblyTree, SinglePartRow } from "./assembly-tree";
import { Button } from "@/components/button/button";
import { IconButton } from "@/components/icon-button/icon-button";
import { Spinner } from "@/components/spinner/spinner";
import { notify } from "@/components/toast/toast";
import { ApiError } from "@/lib/http";
import { getLocalModelBytes, isLocalModelPath, localModelDisplayName } from "@/lib/cad/local-model-cache";
import type { ModelViewer, PickedFace, SectionAxis, ViewPreset } from "@/lib/cad/model-viewer";
import { previewText as t } from "@/text/preview";
import styles from "./model-pane.module.css";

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
  const read = (file: string) => configApi.readModel(prefix + file, signal);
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

export function ModelPane({ path, assembly = false }: { path: string; assembly?: boolean }) {
  const workspace = useContext(ModelWorkspace);
  const expanded = workspace && workspace.mode !== "split";
  const screenLabel = expanded ? "Thoát toàn màn hình (Esc)" : "Toàn màn hình";
  const [groups, setGroups] = useState<StepGroup[]>([]);
  const [treeOpen, setTreeOpen] = useState(true);
  const [exportOpen, setExportOpen] = useState(false);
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
  const pointerDown = useRef<{ x: number; y: number; button: number } | null>(null);

  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [edges, setEdges] = useState(true);
  const { keepSharp, toggle: toggleSharp } = useMotionQuality();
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

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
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

    setState({ status: "loading" });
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
        localViewer = new ViewerClass(host);
        viewerRef.current = localViewer;
        localViewer.setLoading(true);
        localViewer.setKeepSharp(useMotionQuality.getState().keepSharp);
        localViewer.setEdges(edgesRef.current);
        let parts: number;
        let unit: LoadedModel["unit"] = "mm";
        let brep = true;
        if (assembly) {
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
          setTreeOpen((host.clientWidth || initialWidth) >= 620);
        } else {
          const bytes = isLocalModelPath(path) ? getLocalModelBytes(path) : await configApi.readModel(path, signal);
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
            setTreeOpen((host.clientWidth || initialWidth) >= 620);
          }
          unit = model.unit;
          brep = model.brep;
          await localViewer.append(model, signal);
          signal.throwIfAborted();
        }
        localViewer.setLoading(false);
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
      controller.abort();
    };
  }, [path, reloadKey, assembly]);

  useEffect(() => {
    viewerRef.current?.setKeepSharp(keepSharp);
  }, [keepSharp]);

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

  const toggleParts = (items: Part[], show: boolean) => {
    setIsolated(null);
    setHidden(changeVisibility(hidden, items, show));
  };

  const selectPart = (part: Part) => {
    if (!visible(part)) toggleParts([part], true);
    setSelected(chosen === part ? null : part.id);
  };

  const setView = (preset: ViewPreset) => viewerRef.current?.setView(preset);

  const clusters = useMemo(() => {
    const buckets = new Map<string, number[]>();
    for (const group of groups) {
      for (const part of group.parts) {
        const key = groups.length > 1 ? group.file : part.ancestors.at(-1)?.id ?? "";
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
    pointerDown.current = { x: event.clientX, y: event.clientY, button: event.button };
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerDown.current;
    pointerDown.current = null;
    if (!start || start.button !== 0 || event.button !== 0) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) return;
    const viewer = viewerRef.current;
    if (!viewer || state.status !== "ready") return;
    const hit = viewer.pick(event.clientX, event.clientY);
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
  const unitSuffix = unit ? ` ${unit}` : "";

  return (
    <div className={styles.wrap}>
      <div className={styles.stage}>
        {state.status === "ready" && groups.length > 0 && (
          <aside className={styles.tree} aria-label="Cấu trúc cụm STEP">
            <button type="button" aria-expanded={treeOpen} title={treeOpen ? "Thu gọn danh sách chi tiết" : "Mở danh sách chi tiết"}
              aria-label={treeOpen ? "Thu gọn danh sách chi tiết" : "Mở danh sách chi tiết"}
              onClick={() => setTreeOpen(!treeOpen)}>
              <PanelLeft size={16} />
              {treeOpen && <>Chi tiết · {state.parts}</>}
              {groups.some(g => !g.parts.length) && <span className={styles.warning} title="Có file lỗi">!</span>}
            </button>
            <button type="button" className={styles.exportStep} onClick={() => setExportOpen(true)}
              aria-label="Xuất STEP" title="Xuất STEP">
              <Download size={16} />
              {treeOpen && "Xuất STEP"}
            </button>
            {exportOpen && <StepExportDialog groups={groups} visible={visible}
              initialName={localModelDisplayName(path).replace(/\.ste?p$/i, "") || "Assembly"}
              close={() => setExportOpen(false)} />}
            {treeOpen && <div className={styles.tools}>
              <input type="search" value={query} onChange={e => setQuery(e.target.value)}
                aria-label="Tìm file hoặc chi tiết" placeholder="Tìm file hoặc chi tiết…" />
              <div className={styles.actions}>
                <button type="button" title="Hiện tất cả" aria-label="Hiện tất cả" onClick={() => toggleParts(parts, true)}><Eye size={16}/></button>
                <button type="button" title="Ẩn tất cả" aria-label="Ẩn tất cả" onClick={() => toggleParts(parts, false)}><EyeOff size={16}/></button>
                <button type="button" disabled={!chosen && !solo} aria-pressed={!!solo}
                  onClick={() => setIsolated(solo ? null : chosen?.id ?? null)}>
                  <Focus size={15}/>{solo ? "Khôi phục" : "Cô lập"}
                </button>
                <button type="button" disabled={!chosen} title="Phóng tới chi tiết" aria-label="Phóng tới chi tiết"
                  onClick={() => {
                    if (!chosen) return;
                    viewerRef.current?.zoomToPart(chosen.index);
                    if (hostRef.current && hostRef.current.clientWidth < 620) setTreeOpen(false);
                  }}><ZoomIn size={16}/></button>
              </div>
            </div>}
            <div className={styles.cards} ref={cardsRef} hidden={!treeOpen}>
              {!filtered.length && <p>Không tìm thấy chi tiết.</p>}
              {filtered.map(({ group, matches }) => {
                const items = group.parts;
                if (items.length === 1) return <SinglePartRow key={group.file} file={group.file} label={group.file}
                  part={items[0]} chosen={chosen} visible={visible} toggle={toggleParts} select={selectPart} />;
                const show = !items.every(visible);
                const action = (show ? "Hiện cả nhóm " : "Ẩn cả nhóm ") + group.file;
                return (
                  <div className={styles.fileGroup} key={group.file}>
                    <details open key={query.trim() ? "filtered" : "all"}>
                      <summary title={group.file}>
                        <CadFileIcon kind="step" size={20} aria-hidden="true" />
                        <span>{group.file}</span>
                        <ChevronRight size={14} aria-hidden="true" />
                      </summary>
                      {!items.length && <div className={styles.warning}>{group.error ?? "Không đọc được file"}</div>}
                      <AssemblyTree parts={items} matches={matches} chosen={chosen} visible={visible} toggle={toggleParts}
                        select={selectPart} />
                    </details>
                    {!!items.length && <button type="button" className={styles.groupToggle} title={action}
                      aria-label={action} onClick={() => toggleParts(items, show)}>
                      {show ? <EyeOff size={15}/> : <Eye size={15}/>}
                    </button>}
                  </div>
                );
              })}
            </div>
          </aside>
        )}
        <div
          ref={hostRef}
          className={`${styles.canvasHost} ${measureMode ? styles.canvasHostMeasure : ""}`}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
        />

        <div className={styles.floatingBar}>
          <div data-glass="preview-chrome" className={styles.pillGroup} role="group" aria-label={t.model.fit}>
            <button type="button" className={styles.chipBtn} title={t.model.fit} onClick={() => setView("iso")}>
              <Maximize2 size={13} aria-hidden="true" />
              <span>{t.model.fit}</span>
            </button>
            <span className={styles.divider} aria-hidden="true" />
            <button type="button" className={styles.chipBtn} onClick={() => setView("top")}>{t.model.top}</button>
            <button type="button" className={styles.chipBtn} onClick={() => setView("front")}>{t.model.front}</button>
            <button type="button" className={styles.chipBtn} onClick={() => setView("right")}>{t.model.right}</button>
          </div>

          <div data-glass="preview-chrome" className={styles.pillGroup} role="group" aria-label={t.model.measure}>
            <button
              type="button"
              className={styles.chipBtn}
              aria-pressed={edges}
              title={t.model.edgesTitle}
              onClick={() => setEdges((v) => !v)}
            >
              <Box size={13} aria-hidden="true" />
              <span>{t.model.edges}</span>
            </button>
            <button type="button" className={styles.chipBtn} aria-pressed={keepSharp}
              aria-label={t.model.keepSharpTitle} title={t.model.keepSharpTitle} onClick={toggleSharp}>
              <ScanEye size={14} aria-hidden="true" />
              <span className={styles.sharpLabel}>{t.model.keepSharp}</span>
            </button>
            <button
              type="button"
              className={styles.chipBtn}
              aria-pressed={measureMode}
              disabled={exploded}
              title={t.model.measureTitle}
              onClick={() => {
                setMeasureMode((v) => !v);
                setPicked([]);
              }}
            >
              <Ruler size={13} aria-hidden="true" />
              <span>{t.model.measure}</span>
            </button>
            {state.status === "ready" && <>
              <button type="button" className={styles.chipBtn} aria-pressed={tool === "section"}
                title="Mặt cắt hiển thị" onClick={() => changeTool(tool === "section" ? null : "section")}>
                <Scissors size={13} /> Cắt
              </button>
              {state.parts > 1 && <button type="button" className={styles.chipBtn} aria-pressed={tool === "explode"}
                title="Tách cụm để xem" onClick={() => changeTool(tool === "explode" ? null : "explode")}>
                <Layers size={13} /> Tách
              </button>}
            </>}
            <span className={styles.divider} aria-hidden="true" />
            <IconButton
              type="button"
              size="sm"
              className={styles.reloadBtn}
              aria-label={t.model.reload}
              title={t.model.reload}
              onClick={() => setReloadKey((k) => k + 1)}
            >
              <RotateCw size={14} />
            </IconButton>
            {workspace && <IconButton type="button" size="sm" className={styles.reloadBtn}
              aria-label={screenLabel} title={screenLabel}
              onClick={() => workspace.setMode(expanded ? "split" : "model")}>
              {expanded ? <Minimize size={16} /> : <Fullscreen size={16} />}
            </IconButton>}
          </div>
          {tool && state.status === "ready" && (
            <div className={styles.viewTools} role="group" aria-label={tool === "section" ? "Mặt cắt" : "Tách cụm"}>
              {tool === "section" ? <>
                {(["x", "y", "z"] as const).map(a => (
                  <button key={a} type="button" className={styles.chipBtn} aria-pressed={axis === a}
                    onClick={() => { setAxis(a); setPicked([]); }}>{a.toUpperCase()}</button>
                ))}
                <button type="button" className={styles.chipBtn} aria-pressed={reverse}
                  onClick={() => { setReverse(!reverse); setPicked([]); }}>Đảo hướng</button>
              </> : clusters.length > 1 && (
                <button type="button" className={styles.chipBtn} aria-pressed={byGroup}
                  onClick={() => setByGroup(!byGroup)}>Theo nhóm</button>
              )}
              <label>
                <input type="range" min={0} max={100} value={tool === "section" ? cut : spread}
                  aria-label={tool === "section" ? "Vị trí mặt cắt" : "Mức tách cụm"}
                  onChange={event => {
                    setPicked([]);
                    if (tool === "section") setCut(event.target.valueAsNumber);
                    else { setMeasureMode(false); setSpread(event.target.valueAsNumber); }
                  }} />
                <output>{tool === "section" ? cut : spread}%</output>
              </label>
              <button type="button" className={styles.chipBtn} onClick={() => changeTool(null)}>Hoàn nguyên</button>
            </div>
          )}
        </div>

        {state.status === "loading" && (
          <div className={styles.progress}>
            <Spinner inline />
            <span role="status">{state.total
              ? `${state.done}/${state.total} file · ${Math.floor(100 * (state.done ?? 0) / state.total)}%${state.failed ? ` · ${state.failed} lỗi` : ""}`
              : "Đang tải…"}</span>
            <Button size="sm" onClick={() => {
              cancelRef.current?.abort();
              setState({ status: "cancelled" });
            }}>Hủy</Button>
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

        {state.status === "ready" && (
          <div className={styles.hud}>
            <span className={styles.dims}>
              ≈ {fmt(state.size[0])} × {fmt(state.size[1])} × {fmt(state.size[2])}{unitSuffix} · {t.model.parts(state.parts)}
            </span>
            <span className={styles.hint}>{exploded ? "Tạm khóa đo khi tách cụm · Xuất STEP giữ vị trí gốc"
              : tool === "section" ? "Chỉ cắt để xem · Đo toàn mặt và xuất hình gốc"
              : measureMode ? t.model.measureHint : t.model.hint}</span>
          </div>
        )}
      </div>

      {picked.length > 0 && (
        <div className={styles.inspector}>
          <div className={styles.inspectorMeta}>
            {single && (
              <>
                <span className={styles.inspectorTitle}>
                  {single.surface?.diameter && <>Ø{fmt(single.surface.diameter)}{unitSuffix} · B-Rep · </>}
                  {single.part} · {t.model.faceLabel(single.brep, single.face)}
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
            <Button size="sm" onClick={sendToChat}>
              <Send size={13} aria-hidden="true" /> {t.model.sendToChat}
            </Button>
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
        </div>
      )}
    </div>
  );
}

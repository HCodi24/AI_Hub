"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Box, Maximize2, RotateCw, Ruler, Send, X } from "lucide-react";
import { configApi } from "@/apis/config.api";
import { Button } from "@/components/button/button";
import { IconButton } from "@/components/icon-button/icon-button";
import { notify } from "@/components/toast/toast";
import { ApiError } from "@/lib/http";
import { getLocalModelBytes, isLocalModelPath, localModelDisplayName } from "@/lib/cad/local-model-cache";
import type { ModelViewer, PickedFace, ViewPreset } from "@/lib/cad/model-viewer";
import { previewText as t } from "@/text/preview";
import styles from "./model-pane.module.css";

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; parts: number; size: [number, number, number]; unit: "mm" | null; brep: boolean };

const fmt = (value: number) => Number(value.toFixed(2)).toString();
const fmtNormal = (value: number) => Number((Math.abs(value) < 1e-4 ? 0 : value).toFixed(3)).toString();

function loadErrorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 404) return error.message || t.model.backendOutdated;
    return error.message;
  }
  if (error instanceof Error && /webgl/i.test(error.message)) return t.model.webglUnavailable;
  return t.model.loadFailed;
}

export function ModelPane({ path }: { path: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewerRef = useRef<ModelViewer | null>(null);
  const pointerDown = useRef<{ x: number; y: number; button: number } | null>(null);

  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [edges, setEdges] = useState(true);
  const [measureMode, setMeasureMode] = useState(false);
  const [picked, setPicked] = useState<PickedFace[]>([]);
  const [reloadKey, setReloadKey] = useState(0);

  const edgesRef = useRef(edges);
  edgesRef.current = edges;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    let active = true;
    const controller = new AbortController();
    let localViewer: ModelViewer | null = null;

    setState({ status: "loading" });
    setPicked([]);

    (async () => {
      try {
        let bytes: Uint8Array;
        if (isLocalModelPath(path)) {
          const cached = getLocalModelBytes(path);
          if (!cached) {
            setState({ status: "error", message: t.model.localExpired });
            return;
          }
          bytes = cached;
        } else {
          bytes = await configApi.readModel(path, controller.signal);
        }
        if (!active) return;
        const [{ loadModel }, { ModelViewer: ViewerClass }] = await Promise.all([
          import("@/lib/cad/load-model"),
          import("@/lib/cad/model-viewer"),
        ]);
        if (!active) return;
        const model = await loadModel(bytes, path);
        if (!active) return;
        if (model.meshes.length === 0) {
          setState({ status: "error", message: t.model.empty });
          return;
        }
        localViewer = new ViewerClass(host);
        localViewer.show(model);
        localViewer.setEdges(edgesRef.current);
        viewerRef.current = localViewer;
        const dims = localViewer.box.isEmpty()
          ? ([0, 0, 0] as [number, number, number])
          : ([
              localViewer.box.max.x - localViewer.box.min.x,
              localViewer.box.max.y - localViewer.box.min.y,
              localViewer.box.max.z - localViewer.box.min.z,
            ] as [number, number, number]);
        setState({ status: "ready", parts: model.meshes.length, size: dims, unit: model.unit, brep: model.brep });
      } catch (error) {
        if (!active || (error instanceof DOMException && error.name === "AbortError")) return;
        setState({ status: "error", message: loadErrorMessage(error) });
      }
    })();

    return () => {
      active = false;
      controller.abort();
      if (localViewer) {
        localViewer.dispose();
        if (viewerRef.current === localViewer) viewerRef.current = null;
      }
    };
  }, [path, reloadKey]);

  useEffect(() => {
    viewerRef.current?.setEdges(edges);
  }, [edges]);

  useEffect(() => {
    const viewer = viewerRef.current;
    if (!viewer) return;
    viewer.highlight(picked);
    viewer.setMeasureLine(picked.length === 2 ? picked[0].point : null, picked.length === 2 ? picked[1].point : null);
  }, [picked]);

  const setView = (preset: ViewPreset) => viewerRef.current?.setView(preset);

  const onPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    pointerDown.current = { x: event.clientX, y: event.clientY, button: event.button };
  };

  const onPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    const start = pointerDown.current;
    pointerDown.current = null;
    if (!start || start.button !== 0 || event.button !== 0) return;
    if (Math.hypot(event.clientX - start.x, event.clientY - start.y) >= 5) return;
    const viewer = viewerRef.current;
    if (!viewer) return;
    const hit = viewer.pick(event.clientX, event.clientY);
    if (!hit) {
      if (!event.shiftKey) setPicked([]);
      return;
    }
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
    const parallel = a.normal && b.normal && Math.abs(a.normal.dot(b.normal)) > 0.999;
    const planeDist = parallel && a.normal ? Math.abs(b.point.clone().sub(a.point).dot(a.normal)) : null;
    return { dist, dx, dy, dz, planeDist };
  }, [picked]);

  const sendToChat = () => {
    if (picked.length === 0) return;
    const isLocal = isLocalModelPath(path);
    const fileName = localModelDisplayName(path);
    const suffix = unit ? ` ${unit}` : "";
    const lines = [`Mô hình 3D: ${isLocal ? fileName : path}`];
    if (state.status === "ready") {
      lines.push(`- Kích thước tổng: ${fmt(state.size[0])} × ${fmt(state.size[1])} × ${fmt(state.size[2])}${suffix} (${state.parts} chi tiết)`);
    }
    picked.forEach((face, idx) => {
      const label = t.model.faceLabel(face.brep, face.face);
      const normalText = face.normal
        ? `pháp tuyến (${fmtNormal(face.normal.x)}, ${fmtNormal(face.normal.y)}, ${fmtNormal(face.normal.z)})`
        : t.model.curved;
      lines.push(
        `- Lựa chọn ${idx + 1}: ${face.part} · ${label} · diện tích ${fmt(face.area)}${unit ? ` ${unit}²` : ""} · ${normalText} · điểm (${fmt(face.point.x)}, ${fmt(face.point.y)}, ${fmt(face.point.z)})`,
      );
    });
    if (pairMeasure) {
      lines.push(`- Khoảng cách giữa 2 điểm: ${fmt(pairMeasure.dist)}${suffix} (ΔX ${fmt(pairMeasure.dx)}, ΔY ${fmt(pairMeasure.dy)}, ΔZ ${fmt(pairMeasure.dz)})`);
      if (pairMeasure.planeDist !== null) {
        lines.push(`- Khoảng cách vuông góc giữa 2 mặt song song: ${fmt(pairMeasure.planeDist)}${suffix}`);
      }
    }
    const label = picked.length === 2 && pairMeasure
      ? `${fileName} · Đo ${fmt(pairMeasure.planeDist ?? pairMeasure.dist)}${suffix}`
      : `${fileName} · ${t.model.faceLabel(picked[0].brep, picked[0].face)}`;
    window.dispatchEvent(new CustomEvent("mutis-preview-selection", { detail: { label, text: lines.join("\n") } }));
    notify(t.model.sentToChat);
  };

  const single = picked.length === 1 ? picked[0] : null;
  const unitSuffix = unit ? ` ${unit}` : "";

  return (
    <div className={styles.wrap}>
      <div data-glass="preview-chrome" className={styles.toolbar}>
        <div className={styles.group}>
          <button type="button" className={styles.chipBtn} title={t.model.fit} onClick={() => setView("iso")}>
            <Maximize2 size={13} aria-hidden="true" />
            <span>{t.model.fit}</span>
          </button>
          <button type="button" className={styles.chipBtn} onClick={() => setView("top")}>{t.model.top}</button>
          <button type="button" className={styles.chipBtn} onClick={() => setView("front")}>{t.model.front}</button>
          <button type="button" className={styles.chipBtn} onClick={() => setView("right")}>{t.model.right}</button>
        </div>
        <span className={styles.divider} aria-hidden="true" />
        <div className={styles.group}>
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
          <button
            type="button"
            className={styles.chipBtn}
            aria-pressed={measureMode}
            title={t.model.measureTitle}
            onClick={() => {
              setMeasureMode((v) => !v);
              setPicked([]);
            }}
          >
            <Ruler size={13} aria-hidden="true" />
            <span>{t.model.measure}</span>
          </button>
        </div>
        <span className={styles.spacer} />
        <IconButton
          type="button"
          size="sm"
          aria-label={t.model.reload}
          title={t.model.reload}
          onClick={() => setReloadKey((k) => k + 1)}
        >
          <RotateCw size={15} />
        </IconButton>
      </div>

      <div className={styles.stage}>
        <div
          ref={hostRef}
          className={`${styles.canvasHost} ${measureMode ? styles.canvasHostMeasure : ""}`}
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
        />

        {state.status === "loading" && (
          <div className={styles.overlay}>
            <div className={styles.statusCard} role="status">{t.model.loading}</div>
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
              {fmt(state.size[0])} × {fmt(state.size[1])} × {fmt(state.size[2])}{unitSuffix} · {t.model.parts(state.parts)}
            </span>
            <span className={styles.hint}>{measureMode ? t.model.measureHint : t.model.hint}</span>
          </div>
        )}
      </div>

      {picked.length > 0 && (
        <div className={styles.inspector}>
          <div className={styles.inspectorMeta}>
            {single && (
              <>
                <span className={styles.inspectorTitle}>
                  {single.part} · {t.model.faceLabel(single.brep, single.face)}
                </span>
                <span className={styles.inspectorDetail}>
                  {t.model.area(fmt(single.area), unit)} ·{" "}
                  {single.normal
                    ? t.model.normal(fmtNormal(single.normal.x), fmtNormal(single.normal.y), fmtNormal(single.normal.z))
                    : t.model.curved}
                  {" · "}
                  {fmt(single.size.x)} × {fmt(single.size.y)} × {fmt(single.size.z)}{unitSuffix}
                </span>
              </>
            )}
            {pairMeasure && (
              <>
                <span className={styles.inspectorTitle}>
                  {pairMeasure.planeDist !== null
                    ? t.model.planeDistance(fmt(pairMeasure.planeDist), unit)
                    : t.model.distance(fmt(pairMeasure.dist), unit)}
                </span>
                <span className={styles.inspectorDetail}>
                  {pairMeasure.planeDist !== null && `${t.model.distance(fmt(pairMeasure.dist), unit)} · `}
                  ΔX {fmt(pairMeasure.dx)} · ΔY {fmt(pairMeasure.dy)} · ΔZ {fmt(pairMeasure.dz)}{unitSuffix}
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

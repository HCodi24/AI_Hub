import { DialogSurface } from "@/components/surface/surface";
import { Button } from "@/components/button/button";
import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, X } from "lucide-react";
import { markdownHtml } from "@/lib/markdown";
import { chatText } from "@/text/chat";
import styles from "./image-lightbox.module.css";

export type LightboxItem =
  | { id: string; kind: "image"; src: string; name: string; externalUrl?: string }
  | { id: string; kind: "svg"; content: string; name: string };

type ViewState = { scale: number; x: number; y: number };
type Size = { w: number; h: number };

const INITIAL_VIEW: ViewState = { scale: 1, x: 0, y: 0 };
const MIN_SCALE = 1;
const MAX_SCALE = 8;
/** Smooth exponential wheel sensitivity (~20% per standard 100px mouse notch). */
const WHEEL_ZOOM_SPEED = 0.0018;
/** Delay after the last wheel tick before committing layout size for crisp full-res rasterization. */
const COMMIT_DELAY_MS = 120;
/** Cap committed layout dimension so 800% zoom stays sharp (even on HiDPI) without excessive GPU tile memory. */
const MAX_COMMIT_DIM = 4096;
const STAGE_MARGIN_X = 96;
const STAGE_MARGIN_Y = 48;

function clamp(value: number, min: number, max: number) {
  return Math.min(Math.max(value, min), max);
}

/** Top-layer modal viewer with 60fps cursor-anchored wheel zoom, drag pan, and crisp post-zoom rasterization. */
export function ImageLightbox({ items, initialIndex, onClose }: { items: LightboxItem[]; initialIndex: number; onClose: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const mediaRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<{ pointerId: number; startX: number; startY: number; originX: number; originY: number; moved: boolean } | null>(null);
  const suppressBackdropClose = useRef(false);

  const [index, setIndex] = useState(() => Math.min(Math.max(0, initialIndex), Math.max(0, items.length - 1)));
  const [view, setView] = useState<ViewState>(INITIAL_VIEW);
  const [committedScale, setCommittedScale] = useState(1);
  const [dragging, setDragging] = useState(false);
  const [stageSize, setStageSize] = useState<Size>({ w: 0, h: 0 });
  const [naturalSize, setNaturalSize] = useState<Size | null>(null);

  const safeIndex = items.length ? Math.min(index, items.length - 1) : 0;
  const item = items[safeIndex];
  const multiple = items.length > 1;
  const zoomed = view.scale > 1.001;
  const t = chatText.imagePreview;

  const resetView = useCallback(() => {
    setView(INITIAL_VIEW);
    setCommittedScale(1);
  }, []);

  const baseSize = useMemo<Size | null>(() => {
    if (!stageSize.w || !stageSize.h) return null;
    const availW = Math.max(120, stageSize.w - (stageSize.w <= 767 ? 32 : STAGE_MARGIN_X));
    const availH = Math.max(120, stageSize.h - (stageSize.w <= 767 ? 24 : STAGE_MARGIN_Y));
    if (item?.kind === "svg") {
      return { w: Math.min(720, availW), h: Math.min(540, availH) };
    }
    if (!naturalSize || !naturalSize.w || !naturalSize.h) return null;
    const fit = Math.min(1, availW / naturalSize.w, availH / naturalSize.h);
    return { w: naturalSize.w * fit, h: naturalSize.h * fit };
  }, [item?.kind, naturalSize, stageSize.h, stageSize.w]);

  const clampPan = useCallback((x: number, y: number, scale: number): ViewState => {
    if (scale <= MIN_SCALE + 0.001) return INITIAL_VIEW;
    const stage = stageRef.current;
    if (!stage) return { scale, x, y };
    const refW = baseSize?.w ?? (mediaRef.current ? mediaRef.current.offsetWidth / committedScale : 0);
    const refH = baseSize?.h ?? (mediaRef.current ? mediaRef.current.offsetHeight / committedScale : 0);
    if (!refW || !refH) return { scale, x, y };
    const maxX = Math.max(0, (refW * scale - stage.clientWidth) / 2);
    const maxY = Math.max(0, (refH * scale - stage.clientHeight) / 2);
    return { scale, x: clamp(x, -maxX, maxX), y: clamp(y, -maxY, maxY) };
  }, [baseSize, committedScale]);

  useEffect(() => {
    const targetScale = view.scale <= MIN_SCALE + 0.001
      ? 1
      : baseSize && baseSize.w && baseSize.h
        ? Math.min(view.scale, Math.max(1, MAX_COMMIT_DIM / Math.max(baseSize.w, baseSize.h)))
        : view.scale;
    if (Math.abs(targetScale - committedScale) < 0.001) return;
    const timer = window.setTimeout(() => {
      setCommittedScale(targetScale);
    }, COMMIT_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [baseSize, committedScale, view.scale]);

  useEffect(() => {
    const dialog = ref.current;
    const previous = document.activeElement;
    dialog?.showModal();
    return () => {
      dialog?.close();
      if (previous instanceof HTMLElement) previous.focus();
    };
  }, []);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const update = () => setStageSize({ w: stage.clientWidth, h: stage.clientHeight });
    update();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", update);
      return () => window.removeEventListener("resize", update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const img = imgRef.current;
    if (item?.kind === "image" && img && img.complete && img.naturalWidth > 0 && img.naturalHeight > 0) {
      setNaturalSize({ w: img.naturalWidth, h: img.naturalHeight });
    } else {
      setNaturalSize(null);
    }
  }, [item?.id, item?.kind]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (multiple && event.key === "ArrowLeft") {
        event.preventDefault();
        resetView();
        setIndex(current => (current - 1 + items.length) % items.length);
      } else if (multiple && event.key === "ArrowRight") {
        event.preventDefault();
        resetView();
        setIndex(current => (current + 1) % items.length);
      } else if (event.key === "0") {
        resetView();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [multiple, items.length, resetView]);

  useEffect(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      // Normalize line/page wheel modes to pixels and clamp extreme spikes.
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? stage.clientHeight : 1;
      const delta = clamp(event.deltaY * unit, -240, 240);
      if (delta === 0) return;

      const rect = stage.getBoundingClientRect();
      const pointerX = event.clientX - (rect.left + rect.width / 2);
      const pointerY = event.clientY - (rect.top + rect.height / 2);
      const factor = Math.exp(-delta * WHEEL_ZOOM_SPEED);

      setView(current => {
        const nextScale = clamp(current.scale * factor, MIN_SCALE, MAX_SCALE);
        if (nextScale <= MIN_SCALE + 0.001) return INITIAL_VIEW;
        const ratio = nextScale / current.scale;
        const nextX = pointerX - (pointerX - current.x) * ratio;
        const nextY = pointerY - (pointerY - current.y) * ratio;
        return clampPan(nextX, nextY, nextScale);
      });
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => stage.removeEventListener("wheel", onWheel);
  }, [clampPan]);

  if (!item) return null;

  const title = item.name || t.fallbackTitle;
  const liveScale = view.scale / committedScale;
  const step = (delta: number) => {
    resetView();
    setIndex(current => (current + delta + items.length) % items.length);
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!zoomed || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      originX: view.x,
      originY: view.y,
      moved: false,
    };
    setDragging(true);
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const dx = event.clientX - drag.startX;
    const dy = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(dx, dy) > 4) drag.moved = true;
    setView(current => clampPan(drag.originX + dx, drag.originY + dy, current.scale));
  };

  const finishDrag = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (drag.moved) suppressBackdropClose.current = true;
    dragRef.current = null;
    setDragging(false);
    if (event.currentTarget.hasPointerCapture(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const committedWidth = baseSize ? baseSize.w * committedScale : undefined;
  const committedHeight = baseSize ? baseSize.h * committedScale : undefined;

  return <DialogSurface
    ref={ref}
    className={styles.dialog}
    aria-label={title}
    onCancel={event => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      onClose();
    }}
  >
    <div className={styles.frame}>
      <header className={styles.header}>
        <div className={styles.titleGroup}>
          <span className={styles.title} title={title}>{title}</span>
          {multiple && <span className={styles.counter}>{safeIndex + 1} / {items.length}</span>}
        </div>
        <div className={styles.actions}>
          {zoomed && <Button variant="plain"
            type="button"
            className={styles.zoomBadge}
            aria-label={t.resetZoom}
            title={t.resetZoom}
            onClick={resetView}
          >
            {Math.round(view.scale * 100)}%
          </Button>}
          {item.kind === "image" && item.externalUrl && <a
            className={styles.iconBtn}
            href={item.externalUrl}
            target="_blank"
            rel="noreferrer"
            aria-label={t.openNewTab}
            title={t.openNewTab}
          >
            <ExternalLink size={18} aria-hidden="true" />
          </a>}
          <Button variant="plain"
            type="button"
            className={styles.iconBtn}
            aria-label={t.close}
            title={t.close}
            onClick={onClose}
          >
            <X size={20} aria-hidden="true" />
          </Button>
        </div>
      </header>
      <div
        ref={stageRef}
        className={styles.stage}
        onClick={event => {
          if (suppressBackdropClose.current) {
            suppressBackdropClose.current = false;
            return;
          }
          if (event.target === event.currentTarget) onClose();
        }}
      >
        {multiple && <Button variant="plain"
          type="button"
          className={`${styles.navBtn} ${styles.prevBtn}`}
          aria-label={t.previous}
          title={t.previous}
          onClick={() => step(-1)}
        >
          <ChevronLeft size={22} aria-hidden="true" />
        </Button>}
        <div
          ref={mediaRef}
          className={styles.media}
          data-zoomed={zoomed || undefined}
          data-dragging={dragging || undefined}
          style={{ transform: `translate3d(calc(-50% + ${view.x}px), calc(-50% + ${view.y}px), 0) scale(${liveScale})` }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          onDoubleClick={() => { if (zoomed) resetView(); }}
        >
          {item.kind === "svg"
            ? <div
              className={styles.svgWrap}
              style={committedWidth && committedHeight ? { width: committedWidth, height: committedHeight } : undefined}
              dangerouslySetInnerHTML={{ __html: markdownHtml(item.content) }}
            />
            // eslint-disable-next-line @next/next/no-img-element -- local uploaded or data-url preview image
            : <img
              ref={imgRef}
              className={styles.image}
              data-sized={committedWidth ? "true" : undefined}
              style={committedWidth && committedHeight ? { width: committedWidth, height: committedHeight } : undefined}
              src={item.src}
              alt={title}
              draggable={false}
              onLoad={event => {
                const { naturalWidth: w, naturalHeight: h } = event.currentTarget;
                if (w > 0 && h > 0) setNaturalSize({ w, h });
              }}
            />}
        </div>
        {multiple && <Button variant="plain"
          type="button"
          className={`${styles.navBtn} ${styles.nextBtn}`}
          aria-label={t.next}
          title={t.next}
          onClick={() => step(1)}
        >
          <ChevronRight size={22} aria-hidden="true" />
        </Button>}
      </div>
    </div>
  </DialogSurface>;
}

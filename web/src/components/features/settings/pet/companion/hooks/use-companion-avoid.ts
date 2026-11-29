'use client';

import { useEffect, useRef, useState } from 'react';
import { companionReact } from '../companion-store';

const OVERLAY_SELECTOR =
  '[data-glass="overlay"]:not([data-companion-ignore]), [data-companion-dodge-only]:not([data-companion-ignore])';
const DODGE_ONLY_ATTR = 'data-companion-dodge-only';
const PET_FALLBACK_WIDTH = 56;
const CLEARANCE_PX = 8;
const COLUMN_TOP_MARGIN_PX = 8;
const MIN_OVERLAP_RATIO = 0.3;
const DODGE_ONLY_MIN_OVERLAP_RATIO = 0.03;
const MIN_VISIBLE_OPACITY = 0.05;
const SVG_VIEWBOX_SIZE = 64;
const PET_RENDER_SIZE = 56;
// In companion-art.tsx (viewBox 0 0 64 64), the cloud-head crown sits at y ≈ 11.2
// (top-left lobe cy=19.2, ry=8); with the strain crouch it sits at y ≈ 13 (the arms
// rotate sideways/up around the shoulders and do not rise above the crown), so the
// reach above petRect.top is ≈ -11px at 56px render size.
const STRAIN_TOP_VIEWBOX_Y = 13;
const LIFT_HAND_REACH_PX = Math.round(
  -STRAIN_TOP_VIEWBOX_Y * (PET_RENDER_SIZE / SVG_VIEWBOX_SIZE),
);
const LIFT_GAP_PX = 2;
const LIFT_STEP_DURATION_S = 1.4;
const LIFT_STEP_COUNT = 5;
const PUSH_UP_TRANSITION = `translate ${LIFT_STEP_DURATION_S}s steps(${LIFT_STEP_COUNT}, jump-end)`;
const FALL_TRANSITION = 'translate 0.45s cubic-bezier(0.55, 0.05, 0.9, 0.4)';
const FALL_RESTORE_FALLBACK_MS = 600;
const MID_RISE_UPDATE_THRESHOLD_PX = 2;

export interface UseCompanionAvoidOptions {
  stripRef: { current: HTMLElement | null };
  petRef: { current: HTMLElement | null };
  x: number;
  moveTo: (targetX: number) => void;
  disabled: boolean;
}

interface RectBox {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
  height: number;
}

interface PushedOverlay {
  shift: number;
  prevTranslate: string;
  prevTransition: string;
}

interface PendingRestore {
  prevTranslate: string;
  prevTransition: string;
  cancel: () => void;
}

function isDodgeOnlyOverlay(el: HTMLElement): boolean {
  return el.hasAttribute(DODGE_ONLY_ATTR);
}

function isVisibleOverlay(el: HTMLElement): boolean {
  if (el.hasAttribute('hidden')) return false;
  if (el.closest('details:not([open])')) return false;
  const style = window.getComputedStyle(el);
  if (
    style.display === 'none' ||
    style.visibility === 'hidden' ||
    style.visibility === 'collapse'
  ) {
    return false;
  }
  if (Number.parseFloat(style.opacity) < MIN_VISIBLE_OPACITY) return false;
  const rect = el.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0;
}

function getAppliedShift(el: HTMLElement, fallbackShift: number): number {
  const raw = window.getComputedStyle(el).translate;
  if (!raw) return fallbackShift;
  if (raw === 'none') return 0;
  const parts = raw.trim().split(/\s+/);
  if (parts.length === 1) return 0;
  const parsed = Number.parseFloat(parts[1]);
  return Number.isFinite(parsed) ? parsed : fallbackShift;
}

function getUnshiftedRect(rect: DOMRect, appliedShift: number): RectBox {
  return {
    left: rect.left,
    right: rect.right,
    top: rect.top - appliedShift,
    bottom: rect.bottom - appliedShift,
    width: rect.width,
    height: rect.height,
  };
}

function overlapRatio(petRect: RectBox, overlayRect: RectBox): number {
  const petArea = petRect.width * petRect.height;
  if (petArea <= 0) return 0;
  const interWidth =
    Math.min(petRect.right, overlayRect.right) - Math.max(petRect.left, overlayRect.left);
  const interHeight =
    Math.min(petRect.bottom, overlayRect.bottom) - Math.max(petRect.top, overlayRect.top);
  if (interWidth <= 0 || interHeight <= 0) return 0;
  return (interWidth * interHeight) / petArea;
}

function computePushDy(overlay: HTMLElement, unshiftedRect: RectBox, petRect: DOMRect): number {
  const targetBottom = petRect.top - LIFT_HAND_REACH_PX - LIFT_GAP_PX;
  const rawDy = -(unshiftedRect.bottom - targetBottom);
  const columnTop = overlay.closest('main')?.getBoundingClientRect().top ?? 0;
  const minTop = columnTop + COLUMN_TOP_MARGIN_PX;
  const minAllowedDy = Math.min(0, minTop - unshiftedRect.top);
  const clampedDy = Math.min(0, Math.max(Math.floor(rawDy), Math.ceil(minAllowedDy)));
  return clampedDy === 0 ? 0 : clampedDy;
}

function pushOverlay(
  el: HTMLElement,
  dy: number,
  pushed: Map<HTMLElement, PushedOverlay>,
  pendingRestores: Map<HTMLElement, PendingRestore>,
): void {
  if (isDodgeOnlyOverlay(el)) return;
  const pending = pendingRestores.get(el);
  if (pending) {
    pending.cancel();
    pendingRestores.delete(el);
  }

  const existing = pushed.get(el);
  if (!existing) {
    pushed.set(el, {
      shift: dy,
      prevTranslate: pending ? pending.prevTranslate : el.style.translate,
      prevTransition: pending ? pending.prevTransition : el.style.transition,
    });
    el.style.transition = PUSH_UP_TRANSITION;
    el.style.translate = `0 ${dy}px`;
    return;
  }
  if (existing.shift !== dy) {
    existing.shift = dy;
    el.style.transition = PUSH_UP_TRANSITION;
    el.style.translate = `0 ${dy}px`;
  }
}

function releaseOverlay(
  el: HTMLElement,
  pushed: Map<HTMLElement, PushedOverlay>,
  pendingRestores: Map<HTMLElement, PendingRestore>,
  animateFall: boolean,
): void {
  const entry = pushed.get(el);
  if (!entry) return;
  pushed.delete(el);

  const existingPending = pendingRestores.get(el);
  if (existingPending) {
    existingPending.cancel();
    pendingRestores.delete(el);
  }

  if (!animateFall) {
    el.style.translate = entry.prevTranslate;
    el.style.transition = entry.prevTransition;
    return;
  }

  el.style.transition = FALL_TRANSITION;
  el.style.translate = entry.prevTranslate;

  let finished = false;
  let timerId: number | null = null;

  const cleanupListeners = () => {
    el.removeEventListener('transitionend', onTransitionEnd);
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };

  const finishRestore = () => {
    if (finished) return;
    finished = true;
    cleanupListeners();
    if (pendingRestores.get(el) === restoreRecord) {
      pendingRestores.delete(el);
    }
    el.style.transition = entry.prevTransition;
  };

  const onTransitionEnd = (event: TransitionEvent) => {
    if (event.target !== el) return;
    if (event.propertyName === 'translate' || event.propertyName === '') {
      finishRestore();
    }
  };

  const restoreRecord: PendingRestore = {
    prevTranslate: entry.prevTranslate,
    prevTransition: entry.prevTransition,
    cancel: () => {
      if (finished) return;
      finished = true;
      cleanupListeners();
    },
  };

  pendingRestores.set(el, restoreRecord);
  el.addEventListener('transitionend', onTransitionEnd);
  timerId = window.setTimeout(finishRestore, FALL_RESTORE_FALLBACK_MS);
}

function releaseAllPushed(
  pushed: Map<HTMLElement, PushedOverlay>,
  pendingRestores: Map<HTMLElement, PendingRestore>,
): void {
  for (const el of Array.from(pushed.keys())) {
    releaseOverlay(el, pushed, pendingRestores, false);
  }
  for (const [el, pending] of Array.from(pendingRestores.entries())) {
    pending.cancel();
    pendingRestores.delete(el);
    el.style.translate = pending.prevTranslate;
    el.style.transition = pending.prevTransition;
  }
}

/**
 * Watches visible overlay panels (`[data-glass="overlay"]:not([data-companion-ignore])`) and dodges the companion pet
 * horizontally out of the way when a new overlay covers it. When neither side of the strip
 * has room, pushes the overlapping overlay upward via CSS `translate` instead of moving the pet,
 * releasing it with a gravity fall once the overlap clears and returning whether the pet is
 * currently holding at least one overlay up.
 */
export function useCompanionAvoid({
  stripRef,
  petRef,
  x,
  moveTo,
  disabled,
}: UseCompanionAvoidOptions): boolean {
  const [lifting, setLifting] = useState(false);
  const xRef = useRef(x);
  const moveToRef = useRef(moveTo);
  const overlappingOverlaysRef = useRef<Set<HTMLElement>>(new Set());
  const pushedOverlaysRef = useRef<Map<HTMLElement, PushedOverlay>>(new Map());
  const pendingRestoresRef = useRef<Map<HTMLElement, PendingRestore>>(new Map());

  useEffect(() => {
    xRef.current = x;
  }, [x]);

  useEffect(() => {
    moveToRef.current = moveTo;
  }, [moveTo]);

  useEffect(() => {
    const pushed = pushedOverlaysRef.current;
    const pendingRestores = pendingRestoresRef.current;
    const tracked = overlappingOverlaysRef.current;

    const syncLifting = () => {
      const next = pushed.size > 0;
      setLifting((prev) => (prev === next ? prev : next));
    };

    if (disabled) {
      releaseAllPushed(pushed, pendingRestores);
      tracked.clear();
      setLifting((prev) => (prev ? false : prev));
      return;
    }

    if (typeof window === 'undefined' || typeof document === 'undefined' || !document.body) {
      return;
    }

    const stripEl = stripRef.current;
    const petEl = petRef.current;
    if (!stripEl || !petEl) return;

    let rafId: number | null = null;
    let seeded = false;

    const checkOverlap = () => {
      const isInitialSeed = !seeded;
      seeded = true;

      const stripRect = stripEl.getBoundingClientRect();
      const petRect = petEl.getBoundingClientRect();
      if (stripRect.width <= 0 || petRect.width <= 0 || petRect.height <= 0) {
        releaseAllPushed(pushed, pendingRestores);
        tracked.clear();
        syncLifting();
        return;
      }

      const overlays = document.querySelectorAll<HTMLElement>(OVERLAY_SELECTOR);
      const currentOverlapping = new Map<HTMLElement, RectBox>();

      for (const overlay of overlays) {
        if (overlay === petEl || overlay === stripEl || overlay.contains(petEl)) continue;
        if (!isVisibleOverlay(overlay)) continue;
        const rect = overlay.getBoundingClientRect();
        const pushedEntry = pushed.get(overlay);
        const appliedShift =
          pushedEntry || pendingRestores.has(overlay)
            ? getAppliedShift(overlay, pushedEntry ? pushedEntry.shift : 0)
            : 0;
        const unshiftedRect = getUnshiftedRect(rect, appliedShift);
        const minOverlapRatio = isDodgeOnlyOverlay(overlay)
          ? DODGE_ONLY_MIN_OVERLAP_RATIO
          : MIN_OVERLAP_RATIO;
        if (overlapRatio(petRect, unshiftedRect) >= minOverlapRatio) {
          currentOverlapping.set(overlay, unshiftedRect);
        }
      }

      for (const overlay of Array.from(pushed.keys())) {
        if (!currentOverlapping.has(overlay)) {
          const stillVisible = overlay.isConnected && isVisibleOverlay(overlay);
          releaseOverlay(overlay, pushed, pendingRestores, stillVisible);
        }
      }
      syncLifting();

      if (isInitialSeed) {
        tracked.clear();
        for (const overlay of currentOverlapping.keys()) {
          tracked.add(overlay);
        }
        return;
      }

      for (const overlay of Array.from(tracked)) {
        if (!currentOverlapping.has(overlay)) {
          tracked.delete(overlay);
        }
      }

      const newlyOverlapping: Array<[HTMLElement, RectBox]> = [];
      for (const [overlay, unshiftedRect] of currentOverlapping.entries()) {
        if (!tracked.has(overlay)) {
          tracked.add(overlay);
          newlyOverlapping.push([overlay, unshiftedRect]);
        }
      }

      if (newlyOverlapping.length === 0) {
        for (const [overlay, existing] of Array.from(pushed.entries())) {
          const unshiftedRect = currentOverlapping.get(overlay);
          if (!unshiftedRect) continue;
          const dy = computePushDy(overlay, unshiftedRect, petRect);
          if (dy < 0 && Math.abs(existing.shift - dy) >= MID_RISE_UPDATE_THRESHOLD_PX) {
            pushOverlay(overlay, dy, pushed, pendingRestores);
          }
        }
        return;
      }

      const intersecting = Array.from(currentOverlapping.values());
      const petWidth = petRect.width > 0 ? petRect.width : PET_FALLBACK_WIDTH;
      const maxX = Math.max(0, stripRect.width - petWidth);
      const currentX = xRef.current;

      const panelLeft = Math.min(...intersecting.map((r) => r.left)) - stripRect.left;
      const panelRight = Math.max(...intersecting.map((r) => r.right)) - stripRect.left;

      const leftFits = panelLeft - petWidth >= 0;
      const leftX = leftFits
        ? Math.max(0, Math.floor(panelLeft - petWidth - CLEARANCE_PX))
        : null;

      const rightFits = panelRight + petWidth <= stripRect.width;
      const rightX = rightFits
        ? Math.min(maxX, Math.ceil(panelRight + CLEARANCE_PX))
        : null;

      if (leftX !== null || rightX !== null) {
        let targetX: number;
        if (leftX !== null && rightX !== null) {
          targetX =
            Math.abs(leftX - currentX) <= Math.abs(rightX - currentX) ? leftX : rightX;
        } else if (leftX !== null) {
          targetX = leftX;
        } else {
          targetX = rightX as number;
        }
        moveToRef.current(targetX);
      } else {
        const pushableNewly = newlyOverlapping.filter(([overlay]) => !isDodgeOnlyOverlay(overlay));
        if (pushableNewly.length === 0) {
          const leftSpace = panelLeft - CLEARANCE_PX;
          const rightSpace = stripRect.width - panelRight - CLEARANCE_PX;
          const clampedLeftX = Math.max(
            0,
            Math.min(maxX, Math.floor(panelLeft - petWidth - CLEARANCE_PX)),
          );
          const clampedRightX = Math.max(
            0,
            Math.min(maxX, Math.ceil(panelRight + CLEARANCE_PX)),
          );
          let targetX: number;
          if (leftSpace > rightSpace) {
            targetX = clampedLeftX;
          } else if (rightSpace > leftSpace) {
            targetX = clampedRightX;
          } else {
            targetX =
              Math.abs(clampedLeftX - currentX) <= Math.abs(clampedRightX - currentX)
                ? clampedLeftX
                : clampedRightX;
          }
          moveToRef.current(targetX);
        } else {
          for (const [overlay, unshiftedRect] of pushableNewly) {
            const dy = computePushDy(overlay, unshiftedRect, petRect);
            if (dy < 0) {
              pushOverlay(overlay, dy, pushed, pendingRestores);
            }
          }
          syncLifting();
        }
      }

      companionReact('squeezed');
    };

    const scheduleCheck = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        checkOverlap();
      });
    };

    const mutationObserver = new MutationObserver(scheduleCheck);
    mutationObserver.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['open', 'data-positioned', 'class', 'style', 'data-companion-dodge-only'],
    });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(scheduleCheck);
      resizeObserver.observe(stripEl);
    }

    window.addEventListener('resize', scheduleCheck);
    document.addEventListener('toggle', scheduleCheck, true);
    document.addEventListener('transitionend', scheduleCheck, true);
    document.addEventListener('animationend', scheduleCheck, true);

    scheduleCheck();

    return () => {
      mutationObserver.disconnect();
      resizeObserver?.disconnect();
      window.removeEventListener('resize', scheduleCheck);
      document.removeEventListener('toggle', scheduleCheck, true);
      document.removeEventListener('transitionend', scheduleCheck, true);
      document.removeEventListener('animationend', scheduleCheck, true);
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      releaseAllPushed(pushed, pendingRestores);
      setLifting((prev) => (prev ? false : prev));
    };
  }, [stripRef, petRef, disabled]);

  return lifting;
}

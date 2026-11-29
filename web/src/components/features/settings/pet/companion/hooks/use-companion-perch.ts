'use client';

import { useEffect, useRef, useState } from 'react';
import { useCompanion } from '../companion-store';

const PERCH_SELECTOR = '[data-companion-perch]';
const TEXT_SELECTOR = '[data-companion-text]';
const TEXT_GAP_PX = 8;
const TEXT_MIN_RECT_PX = 1;
const TEXT_VERTICAL_OVERLAP_MIN_PX = 2;
const SECTION_RIGHT_MARGIN_PX = 4;
const PERCH_FEET_OFFSET_PX = 2;
const CLIMB_SPEED_PX_PER_S = 60;
const CLIMB_MIN_DURATION_S = 0.8;
const CLIMB_MAX_DURATION_S = 2.5;
const CLIMB_EASE = 'steps(8, jump-end)';
const CLIMB_FALLBACK_BUFFER_MS = 200;
const FALL_DURATION_S = 0.45;
const FALL_EASE = 'cubic-bezier(0.55, 0.05, 0.9, 0.4)';
const FALL_FALLBACK_MS = 600;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

export type CompanionPerchPhase = 'ground' | 'climbing' | 'perched' | 'falling';

export interface UseCompanionPerchOptions {
  stripRef: { current: HTMLElement | null };
  petRef: { current: HTMLElement | null };
  moveTo: (x: number) => void;
  disabled: boolean;
}

interface PerchRuntime {
  phase: CompanionPerchPhase;
  perchY: number;
  lastY: string | null;
  lastDur: string | null;
  lastEase: string | null;
  lastPerchX: number | null;
  lastStripWidth: number | null;
  petEl: HTMLElement | null;
  rafId: number | null;
  clearTransition: (() => void) | null;
  clearObservers: (() => void) | null;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(REDUCED_MOTION_QUERY).matches
  );
}

function getAppliedTranslateY(el: HTMLElement, fallbackY: number): number {
  const raw = window.getComputedStyle(el).translate;
  if (!raw) return fallbackY;
  if (raw === 'none') return 0;
  const parts = raw.trim().split(/\s+/);
  if (parts.length === 1) return 0;
  const parsed = Number.parseFloat(parts[1]);
  return Number.isFinite(parsed) ? parsed : fallbackY;
}

function computePerchDy(targetRect: DOMRect, unshiftedPetBottom: number): number {
  const dy = Math.min(0, Math.round(targetRect.top + PERCH_FEET_OFFSET_PX - unshiftedPetBottom));
  return dy === 0 ? 0 : dy;
}

function resolvePerchSection(targetEl: HTMLElement): HTMLElement | null {
  return targetEl.closest<HTMLElement>('section') ?? targetEl.parentElement;
}

interface XInterval {
  start: number;
  end: number;
}

function computePerchTextAvoidX(
  targetRect: DOMRect,
  section: HTMLElement | null,
  petRect: DOMRect,
  stripEl: HTMLElement | null,
): number | null {
  if (!section || !stripEl) return null;

  const petBottom = targetRect.top + PERCH_FEET_OFFSET_PX;
  const petTop = petBottom - petRect.height;

  const intervals: XInterval[] = [];
  const textEls = section.querySelectorAll<HTMLElement>(TEXT_SELECTOR);
  for (const textEl of textEls) {
    const range = document.createRange();
    range.selectNodeContents(textEl);
    const rangeRects = range.getClientRects();
    const usableRects: DOMRect[] = [];
    for (let i = 0; i < rangeRects.length; i += 1) {
      const rect = rangeRects[i];
      if (rect.width > TEXT_MIN_RECT_PX && rect.height > TEXT_MIN_RECT_PX) {
        usableRects.push(rect);
      }
    }
    if (usableRects.length === 0) {
      const fallbackRect = textEl.getBoundingClientRect();
      if (fallbackRect.width > TEXT_MIN_RECT_PX && fallbackRect.height > TEXT_MIN_RECT_PX) {
        usableRects.push(fallbackRect);
      }
    }
    for (const rect of usableRects) {
      const overlapY = Math.min(petBottom, rect.bottom) - Math.max(petTop, rect.top);
      if (overlapY <= TEXT_VERTICAL_OVERLAP_MIN_PX) continue;
      intervals.push({
        start: rect.left - TEXT_GAP_PX,
        end: rect.right + TEXT_GAP_PX,
      });
    }
  }

  if (intervals.length === 0) return null;

  intervals.sort((a, b) => a.start - b.start || a.end - b.end);
  const merged: XInterval[] = [];
  for (const interval of intervals) {
    const prev = merged[merged.length - 1];
    if (!prev || interval.start > prev.end) {
      merged.push({ start: interval.start, end: interval.end });
    } else if (interval.end > prev.end) {
      prev.end = interval.end;
    }
  }

  const sectionRect = section.getBoundingClientRect();
  const boundStart = sectionRect.left + SECTION_RIGHT_MARGIN_PX;
  const boundEnd = sectionRect.right - SECTION_RIGHT_MARGIN_PX;
  if (boundEnd <= boundStart) return null;

  const gaps: XInterval[] = [];
  let cursor = boundStart;
  for (const interval of merged) {
    if (interval.end <= boundStart) continue;
    if (interval.start >= boundEnd) break;
    if (interval.start > cursor) {
      gaps.push({ start: cursor, end: Math.min(interval.start, boundEnd) });
    }
    cursor = Math.max(cursor, Math.min(interval.end, boundEnd));
  }
  if (boundEnd > cursor) {
    gaps.push({ start: cursor, end: boundEnd });
  }

  if (gaps.length === 0) return null;

  let bestLeft: number | null = null;
  let bestCost = Number.POSITIVE_INFINITY;
  for (const gap of gaps) {
    const width = gap.end - gap.start;
    if (width < petRect.width) continue;
    const candidate = clamp(petRect.left, gap.start, gap.end - petRect.width);
    const cost = Math.abs(candidate - petRect.left);
    if (cost < bestCost) {
      bestCost = cost;
      bestLeft = candidate;
    }
  }

  if (bestLeft === null) {
    let widest = gaps[0];
    let widestWidth = widest.end - widest.start;
    for (let i = 1; i < gaps.length; i += 1) {
      const gap = gaps[i];
      const width = gap.end - gap.start;
      if (width > widestWidth) {
        widest = gap;
        widestWidth = width;
      }
    }
    bestLeft = widest.start + (widestWidth - petRect.width) / 2;
  }

  const stripRect = stripEl.getBoundingClientRect();
  return bestLeft - stripRect.left;
}

function writePerchVars(
  el: HTMLElement,
  runtime: PerchRuntime,
  y: string,
  dur: string,
  ease: string,
): void {
  if (runtime.lastY !== y) {
    el.style.setProperty('--perch-y', y);
    runtime.lastY = y;
  }
  if (runtime.lastDur !== dur) {
    el.style.setProperty('--perch-dur', dur);
    runtime.lastDur = dur;
  }
  if (runtime.lastEase !== ease) {
    el.style.setProperty('--perch-ease', ease);
    runtime.lastEase = ease;
  }
}

function clearRaf(runtime: PerchRuntime): void {
  if (runtime.rafId !== null) {
    window.cancelAnimationFrame(runtime.rafId);
    runtime.rafId = null;
  }
}

function clearTransition(runtime: PerchRuntime): void {
  if (runtime.clearTransition) {
    runtime.clearTransition();
    runtime.clearTransition = null;
  }
}

function clearObservers(runtime: PerchRuntime): void {
  if (runtime.clearObservers) {
    runtime.clearObservers();
    runtime.clearObservers = null;
  }
}

function waitForTranslateEnd(
  el: HTMLElement,
  runtime: PerchRuntime,
  fallbackMs: number,
  onDone: () => void,
): void {
  clearTransition(runtime);

  let finished = false;
  let timerId: number | null = null;

  const cleanup = () => {
    el.removeEventListener('transitionend', onTransitionEnd);
    if (timerId !== null) {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };

  const finish = () => {
    if (finished) return;
    finished = true;
    cleanup();
    if (runtime.clearTransition === cancel) {
      runtime.clearTransition = null;
    }
    onDone();
  };

  const onTransitionEnd = (event: TransitionEvent) => {
    if (event.target !== el) return;
    if (event.propertyName === 'translate' || event.propertyName === '') {
      finish();
    }
  };

  const cancel = () => {
    if (finished) return;
    finished = true;
    cleanup();
  };

  runtime.clearTransition = cancel;
  el.addEventListener('transitionend', onTransitionEnd);
  timerId = window.setTimeout(finish, fallbackMs);
}

/**
 * Climbs the companion pet up onto the active task board (`[data-companion-perch]`)
 * when `useCompanion.perch` is true, keeps it anchored on resize/layout changes, and
 * drops it back down with a gravity fall when the board finishes or disappears.
 */
export function useCompanionPerch({
  stripRef,
  petRef,
  moveTo,
  disabled,
}: UseCompanionPerchOptions): CompanionPerchPhase {
  const perch = useCompanion((state) => state.perch);
  const [phase, setPhase] = useState<CompanionPerchPhase>('ground');
  const moveToRef = useRef(moveTo);
  const runtimeRef = useRef<PerchRuntime>({
    phase: 'ground',
    perchY: 0,
    lastY: null,
    lastDur: null,
    lastEase: null,
    lastPerchX: null,
    lastStripWidth: null,
    petEl: null,
    rafId: null,
    clearTransition: null,
    clearObservers: null,
  });

  useEffect(() => {
    moveToRef.current = moveTo;
  }, [moveTo]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return;

    const runtime = runtimeRef.current;
    const petEl = petRef.current;
    if (petEl) {
      runtime.petEl = petEl;
    }

    const updatePhase = (next: CompanionPerchPhase) => {
      if (runtime.phase === next) return;
      runtime.phase = next;
      setPhase(next);
    };

    const syncPerchX = (
      targetRect: DOMRect,
      section: HTMLElement | null,
      petRect: DOMRect,
      stripEl: HTMLElement | null,
    ) => {
      const targetX = computePerchTextAvoidX(targetRect, section, petRect, stripEl);
      if (targetX === null || !stripEl) return;
      const roundedX = Math.round(targetX);
      const stripWidth = Math.round(stripEl.clientWidth);
      if (runtime.lastPerchX === roundedX && runtime.lastStripWidth === stripWidth) return;
      runtime.lastPerchX = roundedX;
      runtime.lastStripWidth = stripWidth;
      moveToRef.current(roundedX);
    };

    const startFall = (el: HTMLElement | null) => {
      clearRaf(runtime);
      clearObservers(runtime);
      clearTransition(runtime);

      runtime.perchY = 0;
      runtime.lastPerchX = null;
      runtime.lastStripWidth = null;

      if (!el || prefersReducedMotion()) {
        if (el) {
          writePerchVars(el, runtime, '0px', '0s', FALL_EASE);
        }
        updatePhase('ground');
        return;
      }

      writePerchVars(el, runtime, '0px', `${FALL_DURATION_S}s`, FALL_EASE);
      updatePhase('falling');
      waitForTranslateEnd(el, runtime, FALL_FALLBACK_MS, () => {
        updatePhase('ground');
      });
    };

    const attachObservers = (
      el: HTMLElement,
      initialTarget: HTMLElement,
      initialSection: HTMLElement | null,
    ) => {
      clearObservers(runtime);

      let currentTarget: HTMLElement | null = initialTarget;
      const currentSection: HTMLElement | null = initialSection;
      const observedStripEl = stripRef.current;

      let resizeObserver: ResizeObserver | null = null;

      const syncTarget = () => {
        if (runtime.phase !== 'climbing' && runtime.phase !== 'perched') return;

        const nextTarget = document.querySelector<HTMLElement>(PERCH_SELECTOR);
        if (!nextTarget) {
          if (currentTarget && !currentTarget.isConnected) {
            if (currentTarget !== currentSection && currentTarget !== observedStripEl) {
              resizeObserver?.unobserve(currentTarget);
            }
            currentTarget = null;
          }
          const sectionRemoved = currentSection ? !currentSection.isConnected : true;
          if (sectionRemoved || !useCompanion.getState().perch) {
            startFall(el);
          }
          return;
        }

        const nextSection = resolvePerchSection(nextTarget);
        if (nextSection !== currentSection) {
          attachObservers(el, nextTarget, nextSection);
        } else if (nextTarget !== currentTarget) {
          if (
            currentTarget &&
            currentTarget !== currentSection &&
            currentTarget !== observedStripEl
          ) {
            resizeObserver?.unobserve(currentTarget);
          }
          currentTarget = nextTarget;
          if (nextTarget !== currentSection && nextTarget !== observedStripEl) {
            resizeObserver?.observe(nextTarget);
          }
        }

        const targetRect = nextTarget.getBoundingClientRect();
        if (targetRect.width <= 0 || targetRect.height <= 0) {
          if (!useCompanion.getState().perch) {
            startFall(el);
          }
          return;
        }

        const petRect = el.getBoundingClientRect();
        if (petRect.width <= 0 || petRect.height <= 0) return;

        const appliedY = getAppliedTranslateY(el, runtime.perchY);
        const nextDy = computePerchDy(targetRect, petRect.bottom - appliedY);
        syncPerchX(targetRect, nextSection, petRect, stripRef.current);
        if (nextDy === runtime.perchY) return;

        runtime.perchY = nextDy;
        writePerchVars(el, runtime, `${nextDy}px`, '0s', CLIMB_EASE);
        if (runtime.phase === 'climbing') {
          clearTransition(runtime);
          updatePhase('perched');
        }
      };

      if (typeof ResizeObserver !== 'undefined') {
        resizeObserver = new ResizeObserver(syncTarget);
        resizeObserver.observe(initialTarget);
        if (currentSection && currentSection !== initialTarget) {
          resizeObserver.observe(currentSection);
        }
        if (
          observedStripEl &&
          observedStripEl !== initialTarget &&
          observedStripEl !== currentSection
        ) {
          resizeObserver.observe(observedStripEl);
        }
      }

      let mutationObserver: MutationObserver | null = null;
      if (typeof MutationObserver !== 'undefined' && currentSection) {
        mutationObserver = new MutationObserver(syncTarget);
        mutationObserver.observe(currentSection, {
          subtree: true,
          childList: true,
          attributes: true,
          attributeFilter: ['data-companion-perch'],
        });
        const sectionParent = currentSection.parentElement;
        if (sectionParent) {
          mutationObserver.observe(sectionParent, { childList: true });
        }
      }

      const passiveOnly: AddEventListenerOptions = { passive: true };
      window.addEventListener('resize', syncTarget, passiveOnly);

      runtime.clearObservers = () => {
        resizeObserver?.disconnect();
        mutationObserver?.disconnect();
        window.removeEventListener('resize', syncTarget);
      };
    };

    const startClimb = (el: HTMLElement, allowRetry: boolean) => {
      clearRaf(runtime);
      clearTransition(runtime);
      clearObservers(runtime);

      const targetEl = document.querySelector<HTMLElement>(PERCH_SELECTOR);
      const targetRect = targetEl ? targetEl.getBoundingClientRect() : null;
      if (!targetEl || !targetRect || targetRect.width <= 0 || targetRect.height <= 0) {
        if (allowRetry) {
          runtime.rafId = window.requestAnimationFrame(() => {
            runtime.rafId = null;
            startClimb(el, false);
          });
        }
        return;
      }

      const petRect = el.getBoundingClientRect();
      if (petRect.width <= 0 || petRect.height <= 0) return;

      const appliedY = getAppliedTranslateY(el, runtime.perchY);
      const dy = computePerchDy(targetRect, petRect.bottom - appliedY);
      runtime.perchY = dy;
      runtime.lastPerchX = null;
      runtime.lastStripWidth = null;

      const section = resolvePerchSection(targetEl);
      syncPerchX(targetRect, section, petRect, stripRef.current);

      attachObservers(el, targetEl, section);

      if (prefersReducedMotion() || dy === 0) {
        writePerchVars(el, runtime, `${dy}px`, '0s', CLIMB_EASE);
        updatePhase('perched');
        return;
      }

      const durS = round2(
        clamp(Math.abs(dy) / CLIMB_SPEED_PX_PER_S, CLIMB_MIN_DURATION_S, CLIMB_MAX_DURATION_S),
      );
      writePerchVars(el, runtime, `${dy}px`, `${durS}s`, CLIMB_EASE);
      updatePhase('climbing');
      waitForTranslateEnd(el, runtime, Math.round(durS * 1000) + CLIMB_FALLBACK_BUFFER_MS, () => {
        updatePhase('perched');
      });
    };

    if (perch && !disabled) {
      if (!petEl) return;
      if (runtime.phase === 'climbing' || runtime.phase === 'perched') return;
      startClimb(petEl, true);
      return;
    }

    clearRaf(runtime);
    clearObservers(runtime);
    if (runtime.phase === 'climbing' || runtime.phase === 'perched') {
      startFall(petEl ?? runtime.petEl);
    }
  }, [perch, disabled, stripRef, petRef]);

  useEffect(() => {
    const runtime = runtimeRef.current;
    const initialPetEl = petRef.current;
    return () => {
      if (typeof window !== 'undefined') {
        clearRaf(runtime);
        clearTransition(runtime);
        clearObservers(runtime);
      }
      const el = runtime.petEl ?? initialPetEl;
      if (el) {
        el.style.removeProperty('--perch-y');
        el.style.removeProperty('--perch-dur');
        el.style.removeProperty('--perch-ease');
      }
      runtime.lastY = null;
      runtime.lastDur = null;
      runtime.lastEase = null;
      runtime.lastPerchX = null;
      runtime.lastStripWidth = null;
      runtime.perchY = 0;
      runtime.phase = 'ground';
      runtime.petEl = null;
    };
  }, [petRef]);

  return phase;
}

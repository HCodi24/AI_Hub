export const PERCH_SELECTOR = '[data-companion-perch]';
export const TEXT_SELECTOR = '[data-companion-text]';
const TEXT_GAP_PX = 8;
const TEXT_MIN_RECT_PX = 1;
const TEXT_VERTICAL_OVERLAP_MIN_PX = 2;
const SECTION_RIGHT_MARGIN_PX = 4;
const PERCH_FEET_OFFSET_PX = 2;
export const CLIMB_SPEED_PX_PER_S = 60;
export const CLIMB_MIN_DURATION_S = 0.8;
export const CLIMB_MAX_DURATION_S = 2.5;
export const CLIMB_EASE = 'steps(8, jump-end)';
export const CLIMB_FALLBACK_BUFFER_MS = 200;
export const FALL_DURATION_S = 0.45;
export const FALL_EASE = 'cubic-bezier(0.55, 0.05, 0.9, 0.4)';
export const FALL_FALLBACK_MS = 600;
const REDUCED_MOTION_QUERY = '(prefers-reduced-motion: reduce)';

export type CompanionPerchPhase = 'ground' | 'climbing' | 'perched' | 'falling';

export interface PerchRuntime {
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

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function round2(value: number): number {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia(REDUCED_MOTION_QUERY).matches
  );
}

export function getAppliedTranslateY(el: HTMLElement, fallbackY: number): number {
  const raw = window.getComputedStyle(el).translate;
  if (!raw) return fallbackY;
  if (raw === 'none') return 0;
  const parts = raw.trim().split(/\s+/);
  if (parts.length === 1) return 0;
  const parsed = Number.parseFloat(parts[1]);
  return Number.isFinite(parsed) ? parsed : fallbackY;
}

export function computePerchDy(targetRect: DOMRect, unshiftedPetBottom: number): number {
  const dy = Math.min(0, Math.round(targetRect.top + PERCH_FEET_OFFSET_PX - unshiftedPetBottom));
  return dy === 0 ? 0 : dy;
}

export function resolvePerchSection(targetEl: HTMLElement): HTMLElement | null {
  return targetEl.closest<HTMLElement>('section') ?? targetEl.parentElement;
}

interface XInterval {
  start: number;
  end: number;
}

export function computePerchTextAvoidX(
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

export function writePerchVars(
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

export function clearRaf(runtime: PerchRuntime): void {
  if (runtime.rafId !== null) {
    window.cancelAnimationFrame(runtime.rafId);
    runtime.rafId = null;
  }
}

export function clearTransition(runtime: PerchRuntime): void {
  if (runtime.clearTransition) {
    runtime.clearTransition();
    runtime.clearTransition = null;
  }
}

export function clearObservers(runtime: PerchRuntime): void {
  if (runtime.clearObservers) {
    runtime.clearObservers();
    runtime.clearObservers = null;
  }
}

export function waitForTranslateEnd(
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

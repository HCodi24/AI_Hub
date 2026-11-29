'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { CompanionPersonality } from '@/text/companion';
import type { CompanionPose } from '../art/companion-art';
import {
  companionReact,
  useCompanion,
  type CompanionEvent,
  type CompanionMode,
} from '../companion-store';
import { useCompanionSettings } from '../use-companion-settings';

const PET_WIDTH = 56;
const WELCOME_BACK_AFTER_MS = 10 * 60 * 1000;

interface MotionParams {
  walkSpeedPxPerSec: number;
  stepMinPx: number;
  stepMaxPx: number;
  tickMinMs: number;
  tickMaxMs: number;
  sleepAfterMs: number;
  idleChance: number;
}

const PERSONALITY_MOTION: Record<CompanionPersonality, MotionParams> = {
  cute: {
    walkSpeedPxPerSec: 60,
    stepMinPx: 60,
    stepMaxPx: 220,
    tickMinMs: 3000,
    tickMaxMs: 6000,
    sleepAfterMs: 60_000,
    idleChance: 0.35,
  },
  energetic: {
    walkSpeedPxPerSec: 90,
    stepMinPx: 80,
    stepMaxPx: 260,
    tickMinMs: 2000,
    tickMaxMs: 4000,
    sleepAfterMs: 120_000,
    idleChance: 0.2,
  },
  calm: {
    walkSpeedPxPerSec: 40,
    stepMinPx: 40,
    stepMaxPx: 140,
    tickMinMs: 5000,
    tickMaxMs: 9000,
    sleepAfterMs: 40_000,
    idleChance: 0.6,
  },
  playful: {
    walkSpeedPxPerSec: 75,
    stepMinPx: 90,
    stepMaxPx: 280,
    tickMinMs: 2000,
    tickMaxMs: 4500,
    sleepAfterMs: 90_000,
    idleChance: 0.25,
  },
};

const REACTION_POSE: Record<CompanionEvent, CompanionPose> = {
  remembered: 'remember',
  done: 'happy',
  doneQuick: 'surprised',
  doneLong: 'happy',
  question: 'surprised',
  error: 'sad',
  greet: 'wave',
  sent: 'happy',
  stopped: 'sad',
  newChat: 'happy',
  switchChat: 'surprised',
  deleted: 'sad',
  attached: 'surprised',
  welcomeBack: 'wave',
  refocus: 'happy',
  dizzy: 'dizzy',
  themeChanged: 'happy',
  squeezed: 'surprised',
};

const MODE_POSE: Record<CompanionMode, CompanionPose> = {
  typing: 'typing',
  thinking: 'thinking',
  working: 'working',
};

function randomRange(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

export interface CompanionMotion {
  x: number;
  facing: 'left' | 'right';
  pose: CompanionPose;
  setHeld: (v: boolean) => void;
  dragTo: (x: number) => void;
  setDragging: (v: boolean) => void;
  moveTo: (targetX: number) => void;
}

/**
 * Sparse setTimeout-driven motion state machine for the companion pet.
 * Outputs target `x` px for CSS transitions (no requestAnimationFrame / setInterval),
 * pauses while hidden, blurred, held, in a persistent mode, or under prefers-reduced-motion,
 * and overlays store reactions.
 */
export function useCompanionMotion(bounds: { current: HTMLElement | null }): CompanionMotion {
  const personality = useCompanionSettings((state) => state.personality);
  const reaction = useCompanion((state) => state.reaction);
  const mode = useCompanion((state) => state.mode);
  const perch = useCompanion((state) => state.perch);
  const hasReaction = reaction !== null;
  const hasMode = mode !== null;

  const [x, setX] = useState(0);
  const [facing, setFacing] = useState<'left' | 'right'>('right');
  const [basePose, setBasePose] = useState<CompanionPose>('idle');
  const [held, setHeld] = useState(false);
  const [dragging, setDraggingState] = useState(false);
  const [hidden, setHidden] = useState(false);
  const [blurred, setBlurred] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(false);

  const xRef = useRef(0);
  const lastReactionAtRef = useRef(0);
  const blurredAtRef = useRef<number | null>(null);

  const dragTo = useCallback(
    (nextX: number) => {
      const containerWidth = bounds.current?.clientWidth ?? 0;
      const maxX = Math.max(0, containerWidth - PET_WIDTH);
      const clamped = Math.round(clamp(nextX, 0, maxX));
      if (clamped < xRef.current) {
        setFacing('left');
      } else if (clamped > xRef.current) {
        setFacing('right');
      }
      if (clamped !== xRef.current) {
        xRef.current = clamped;
        setX(clamped);
      }
    },
    [bounds],
  );

  const moveTo = useCallback(
    (targetX: number) => {
      const containerWidth = bounds.current?.clientWidth ?? 0;
      const maxX = Math.max(0, containerWidth - PET_WIDTH);
      const clamped = Math.round(clamp(targetX, 0, maxX));
      if (clamped < xRef.current) {
        setFacing('left');
      } else if (clamped > xRef.current) {
        setFacing('right');
      }
      if (clamped !== xRef.current) {
        xRef.current = clamped;
        setX(clamped);
      }
    },
    [bounds],
  );

  const setDragging = useCallback((v: boolean) => {
    setDraggingState(v);
    if (!v) {
      lastReactionAtRef.current = Date.now();
    }
  }, []);

  // Track visibility, reduced motion, and window focus/blur; clean up listeners on unmount.
  useEffect(() => {
    if (lastReactionAtRef.current === 0) {
      lastReactionAtRef.current = Date.now();
    }

    const onVisibility = () => setHidden(document.hidden);
    onVisibility();
    document.addEventListener('visibilitychange', onVisibility);

    const mq =
      typeof window !== 'undefined' && typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const onMotionChange = () => setReducedMotion(mq ? mq.matches : false);
    onMotionChange();
    mq?.addEventListener('change', onMotionChange);

    const onBlur = () => {
      if (blurredAtRef.current === null) {
        blurredAtRef.current = Date.now();
      }
      setBlurred(true);
    };

    const onFocus = () => {
      const blurredAt = blurredAtRef.current;
      blurredAtRef.current = null;
      setBlurred(false);
      const awayMs = blurredAt !== null ? Date.now() - blurredAt : 0;
      companionReact(awayMs > WELCOME_BACK_AFTER_MS ? 'welcomeBack' : 'refocus');
    };

    if (typeof window !== 'undefined') {
      window.addEventListener('blur', onBlur);
      window.addEventListener('focus', onFocus);
    }

    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      mq?.removeEventListener('change', onMotionChange);
      if (typeof window !== 'undefined') {
        window.removeEventListener('blur', onBlur);
        window.removeEventListener('focus', onFocus);
      }
    };
  }, []);

  // Clamp x immediately whenever the strip shrinks so position and bubble alignment stay in sync.
  useEffect(() => {
    const el = bounds.current;
    if (!el || typeof ResizeObserver === 'undefined') return;

    const clampToBounds = () => {
      const maxX = Math.max(0, el.clientWidth - PET_WIDTH);
      const clamped = clamp(xRef.current, 0, maxX);
      if (clamped !== xRef.current) {
        xRef.current = clamped;
        setX(clamped);
      }
    };

    clampToBounds();
    const observer = new ResizeObserver(clampToBounds);
    observer.observe(el);

    return () => {
      observer.disconnect();
    };
  }, [bounds]);

  // Reset inactivity sleep timer whenever a new reaction arrives.
  useEffect(() => {
    if (reaction !== null) {
      lastReactionAtRef.current = Date.now();
    }
  }, [reaction]);

  // Face right once when typing starts; reset inactivity timer when persistent mode clears.
  useEffect(() => {
    if (mode === 'typing') {
      setFacing('right');
    }
    if (mode === null) {
      lastReactionAtRef.current = Date.now();
    }
  }, [mode]);

  // Autonomous idle / walk / sleep loop paused during drag, reactions, mode, perch, hold, blur, hidden tab, or reduced motion.
  useEffect(() => {
    if (hidden || blurred || reducedMotion || held || dragging || hasReaction || hasMode || perch) {
      setBasePose('idle');
      return;
    }

    const motion = PERSONALITY_MOTION[personality];
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;

    const scheduleDecision = () => {
      timerId = setTimeout(
        decideNextAction,
        Math.round(randomRange(motion.tickMinMs, motion.tickMaxMs)),
      );
    };

    const decideNextAction = () => {
      if (cancelled) return;

      // Fall asleep after inactivity threshold for the current personality.
      if (Date.now() - lastReactionAtRef.current >= motion.sleepAfterMs) {
        setBasePose('sleep');
        return;
      }

      const containerWidth = bounds.current?.clientWidth ?? 0;
      const maxX = Math.max(0, containerWidth - PET_WIDTH);

      if (maxX <= 0 || Math.random() < motion.idleChance) {
        setBasePose('idle');
        scheduleDecision();
        return;
      }

      const currentX = clamp(xRef.current, 0, maxX);
      const step = randomRange(motion.stepMinPx, motion.stepMaxPx);
      const dir = Math.random() < 0.5 ? -1 : 1;

      let targetX = Math.round(clamp(currentX + dir * step, 0, maxX));
      // If clamped near an edge, try walking the opposite way instead.
      if (Math.abs(targetX - currentX) < 12) {
        targetX = Math.round(clamp(currentX - dir * step, 0, maxX));
      }

      const distance = Math.abs(targetX - currentX);
      if (distance < 1) {
        setBasePose('idle');
        scheduleDecision();
        return;
      }

      xRef.current = targetX;
      setFacing(targetX < currentX ? 'left' : 'right');
      setX(targetX);
      setBasePose('walk');

      const walkDurationMs = Math.round((distance / motion.walkSpeedPxPerSec) * 1000);
      timerId = setTimeout(() => {
        if (cancelled) return;
        setBasePose('idle');
        scheduleDecision();
      }, walkDurationMs);
    };

    scheduleDecision();

    return () => {
      cancelled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    };
  }, [bounds, hidden, blurred, reducedMotion, held, dragging, hasReaction, hasMode, perch, personality]);

  const pose: CompanionPose = dragging
    ? 'surprised'
    : reaction
      ? REACTION_POSE[reaction.event]
      : mode
        ? MODE_POSE[mode]
        : blurred
          ? 'sleep'
          : basePose;

  return { x, facing, pose, setHeld, dragTo, setDragging, moveTo };
}

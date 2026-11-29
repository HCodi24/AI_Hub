import { create } from 'zustand';
import { companionTextByPersonality } from '@/text/companion';
import { useCompanionSettings } from './use-companion-settings';

export type CompanionEvent =
  | 'remembered'
  | 'done'
  | 'doneQuick'
  | 'doneLong'
  | 'question'
  | 'error'
  | 'greet'
  | 'sent'
  | 'stopped'
  | 'newChat'
  | 'switchChat'
  | 'deleted'
  | 'attached'
  | 'welcomeBack'
  | 'refocus'
  | 'dizzy'
  | 'themeChanged'
  | 'squeezed';

export type CompanionMode = 'typing' | 'thinking' | 'working';

export interface CompanionReaction {
  event: CompanionEvent;
  text: string;
  id: number;
}

const REACTION_DURATION_MS = 2500;
const TYPING_TIMEOUT_MS = 4000;

let nextReactionId = 0;
let clearTimer: ReturnType<typeof setTimeout> | null = null;
let typingTimer: ReturnType<typeof setTimeout> | null = null;

/** Zustand store holding the companion pet's transient reaction, persistent mode, and perch state. */
export const useCompanion = create<{
  reaction: CompanionReaction | null;
  mode: CompanionMode | null;
  perch: boolean;
}>(() => ({
  reaction: null,
  mode: null,
  perch: false,
}));

/**
 * Trigger a companion reaction from anywhere (inside or outside React).
 * Auto-clears after ~2.5 s only if no newer reaction has replaced it.
 */
export function companionReact(event: CompanionEvent): void {
  const id = ++nextReactionId;
  const personality = useCompanionSettings.getState().personality;
  useCompanion.setState({
    reaction: { event, text: companionTextByPersonality[personality][event], id },
  });

  if (clearTimer !== null) {
    clearTimeout(clearTimer);
  }

  clearTimer = setTimeout(() => {
    clearTimer = null;
    useCompanion.setState((state) => (state.reaction?.id === id ? { reaction: null } : state));
  }, REACTION_DURATION_MS);
}

/**
 * Set or clear the companion's persistent mode.
 * `'typing'` auto-resets to `null` after 4000 ms without further `'typing'` updates;
 * any other value clears the typing timer immediately.
 */
export function setCompanionMode(mode: CompanionMode | null): void {
  if (typingTimer !== null) {
    clearTimeout(typingTimer);
    typingTimer = null;
  }

  useCompanion.setState({ mode });

  if (mode === 'typing') {
    typingTimer = setTimeout(() => {
      typingTimer = null;
      useCompanion.setState((state) => (state.mode === 'typing' ? { mode: null } : state));
    }, TYPING_TIMEOUT_MS);
  }
}

/** Set whether the companion is currently perched, skipping redundant state updates. */
export function setCompanionPerch(active: boolean): void {
  if (useCompanion.getState().perch === active) return;
  useCompanion.setState({ perch: active });
}

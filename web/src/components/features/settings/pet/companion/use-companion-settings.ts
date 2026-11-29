import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { companionPersonalities, type CompanionPersonality } from '@/text/companion';

export interface CompanionSettingsState {
  enabled: boolean;
  gaze: boolean;
  bubbles: boolean;
  personality: CompanionPersonality;
  setEnabled: (v: boolean) => void;
  setGaze: (v: boolean) => void;
  setBubbles: (v: boolean) => void;
  setPersonality: (v: CompanionPersonality) => void;
}

function isValidPersonality(value: unknown): value is CompanionPersonality {
  return (
    typeof value === 'string' &&
    (companionPersonalities as readonly string[]).includes(value)
  );
}

export const useCompanionSettings = create<CompanionSettingsState>()(
  persist(
    (set) => ({
      enabled: true,
      gaze: true,
      bubbles: true,
      personality: 'cute',
      setEnabled: (enabled) => set({ enabled }),
      setGaze: (gaze) => set({ gaze }),
      setBubbles: (bubbles) => set({ bubbles }),
      setPersonality: (personality) =>
        set({ personality: isValidPersonality(personality) ? personality : 'cute' }),
    }),
    {
      name: 'mutis:companion-settings',
      merge: (persistedState, currentState) => {
        const persisted =
          persistedState && typeof persistedState === 'object'
            ? (persistedState as Partial<CompanionSettingsState>)
            : {};
        return {
          ...currentState,
          ...persisted,
          personality: isValidPersonality(persisted.personality)
            ? persisted.personality
            : 'cute',
        };
      },
    },
  ),
);

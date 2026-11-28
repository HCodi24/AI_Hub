import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface CompanionSettingsState {
  enabled: boolean;
  gaze: boolean;
  bubbles: boolean;
  setEnabled: (v: boolean) => void;
  setGaze: (v: boolean) => void;
  setBubbles: (v: boolean) => void;
}

export const useCompanionSettings = create<CompanionSettingsState>()(
  persist(
    (set) => ({
      enabled: true,
      gaze: true,
      bubbles: true,
      setEnabled: (enabled) => set({ enabled }),
      setGaze: (gaze) => set({ gaze }),
      setBubbles: (bubbles) => set({ bubbles }),
    }),
    { name: 'mutis:companion-settings' },
  ),
);

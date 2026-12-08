import { useSyncExternalStore } from "react";

const STORAGE_KEY = "ai-hub-ram-meter-enabled";
const listeners = new Set<() => void>();
let unsavedPreference: boolean | undefined;

function getSnapshot() {
  if (unsavedPreference !== undefined) return unsavedPreference;
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

function getServerSnapshot() {
  return true;
}

function subscribe(listener: () => void) {
  const onStorage = (event: StorageEvent) => {
    if (event.key !== STORAGE_KEY && event.key !== null) return;
    try {
      if (event.storageArea !== window.localStorage) return;
    } catch {
      return;
    }
    unsavedPreference = undefined;
    listener();
  };

  listeners.add(listener);
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

function setEnabled(enabled: boolean) {
  try {
    window.localStorage.setItem(STORAGE_KEY, String(enabled));
    unsavedPreference = undefined;
  } catch {
    unsavedPreference = enabled;
  }
  listeners.forEach(listener => listener());
}

export function useRamMeterPreference(): [boolean, (enabled: boolean) => void] {
  return [useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot), setEnabled];
}

import { create } from "zustand";
import { notify } from "@/components/toast/toast";
import { settingsText } from "@/text/settings";

export type AppUpdate = { version: string; notes: string };
type Tauri = { core: { invoke<T>(command: string): Promise<T> } };
const tauri = () => (window as unknown as { __TAURI__?: Tauri }).__TAURI__;
const NEXT_CHECK_KEY = "mutis-update-next-check";
const NOTIFIED_VERSION_KEY = "mutis-update-notified-version";
const AUTO_CHECK_INTERVAL_MS = 30 * 60 * 1000;
const RETRY_COOLDOWN_MS = 5 * 60 * 1000;
const POLL_TICK_MS = 5 * 60 * 1000;

let nextCheckAt = 0;
let lastAttemptFailed = false;
let lastNotifiedVersion: string | null = null;
let checkingInFlight: Promise<void> | null = null;

function readNextCheckAt(): number {
  let stored = 0;
  try {
    const raw = Number(sessionStorage.getItem(NEXT_CHECK_KEY) ?? "0");
    if (Number.isFinite(raw) && raw > 0) stored = raw;
  } catch { /* Storage unavailable: use the module guard. */ }
  return Math.max(nextCheckAt, stored);
}

function writeNextCheckAt(timestamp: number) {
  nextCheckAt = timestamp;
  try { sessionStorage.setItem(NEXT_CHECK_KEY, String(timestamp)); }
  catch { /* Storage unavailable. */ }
}

function readNotifiedVersion(): string | null {
  if (lastNotifiedVersion) return lastNotifiedVersion;
  try {
    const stored = sessionStorage.getItem(NOTIFIED_VERSION_KEY);
    if (stored) lastNotifiedVersion = stored;
  } catch { /* Storage unavailable. */ }
  return lastNotifiedVersion;
}

function writeNotifiedVersion(version: string) {
  lastNotifiedVersion = version;
  try { sessionStorage.setItem(NOTIFIED_VERSION_KEY, version); }
  catch { /* Storage unavailable. */ }
}

/** Updates exist only in the desktop window; in a plain browser the commands are missing. */
export const canUpdate = () => Boolean(tauri());
export const updateApi = {
  /** The newest version, or null when this one is it. */
  check: () => tauri()!.core.invoke<AppUpdate | null>("update_check"),
  /** Downloads and installs; the app closes and the installer starts it again. */
  install: () => tauri()!.core.invoke<void>("update_install"),
};

export const useUpdateStore = create<{
  update: AppUpdate | null;
  installing: boolean;
  setUpdate(update: AppUpdate | null): void;
  install(): Promise<void>;
}>((set, get) => ({
  update: null,
  installing: false,
  setUpdate: update => set({ update }),
  async install() {
    if (get().installing) return;
    set({ installing: true });
    notify(settingsText.update.installing);
    try {
      await updateApi.install();
    } catch (error) {
      set({ installing: false });
      notify(`${settingsText.update.error}: ${error instanceof Error ? error.message : String(error)}`);
    }
  },
}));

/** Syncs background cooldown and notification state after a manual check in Settings. */
export function recordManualUpdateCheck(update: AppUpdate | null) {
  lastAttemptFailed = false;
  writeNextCheckAt(Date.now() + AUTO_CHECK_INTERVAL_MS);
  if (update) writeNotifiedVersion(update.version);
}

/** Check for a new desktop version when cooldown has elapsed; notifies at most once per version. */
export async function notifyIfUpdate(force = false) {
  if (!canUpdate() || useUpdateStore.getState().installing) return;
  if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
  if (typeof navigator !== "undefined" && navigator.onLine === false) return;
  if (!force && Date.now() < readNextCheckAt()) return;
  if (checkingInFlight) return checkingInFlight;

  checkingInFlight = (async () => {
    let update: AppUpdate | null;
    try {
      update = await updateApi.check();
    } catch {
      lastAttemptFailed = true;
      writeNextCheckAt(Date.now() + RETRY_COOLDOWN_MS);
      return;
    }
    lastAttemptFailed = false;
    writeNextCheckAt(Date.now() + AUTO_CHECK_INTERVAL_MS);
    useUpdateStore.getState().setUpdate(update);
    if (update && readNotifiedVersion() !== update.version) {
      writeNotifiedVersion(update.version);
      notify(settingsText.update.toast(update.version));
    }
  })().finally(() => { checkingInFlight = null; });

  return checkingInFlight;
}

/** Checks on launch, periodically while open (every 30 min), and when the user returns to the window. */
export function watchUpdates(): () => void {
  if (!canUpdate()) return () => {};
  void notifyIfUpdate();
  const onReturn = () => {
    if (document.visibilityState === "visible") void notifyIfUpdate();
  };
  const onOnline = () => {
    void notifyIfUpdate(lastAttemptFailed);
  };
  const timer = window.setInterval(() => { void notifyIfUpdate(); }, POLL_TICK_MS);
  window.addEventListener("focus", onReturn);
  document.addEventListener("visibilitychange", onReturn);
  window.addEventListener("online", onOnline);
  return () => {
    window.clearInterval(timer);
    window.removeEventListener("focus", onReturn);
    document.removeEventListener("visibilitychange", onReturn);
    window.removeEventListener("online", onOnline);
  };
}

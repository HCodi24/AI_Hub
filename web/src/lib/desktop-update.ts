import { create } from "zustand";
import { notify } from "@/components/toast/toast";
import { settingsText } from "@/text/settings";

export type AppUpdate = { version: string; notes: string };
type Tauri = { core: { invoke<T>(command: string): Promise<T> } };
const tauri = () => (window as unknown as { __TAURI__?: Tauri }).__TAURI__;
const SESSION_CHECKED_KEY = "mutis-update-checked-session";
let checkedThisLaunch = false;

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

/** Check once per desktop window and allow another attempt after a failed check. */
export async function notifyIfUpdate() {
  if (!canUpdate() || checkedThisLaunch) return;
  checkedThisLaunch = true;
  try {
    if (sessionStorage.getItem(SESSION_CHECKED_KEY) === "1") return;
    sessionStorage.setItem(SESSION_CHECKED_KEY, "1");
  } catch { /* Storage unavailable: use the module guard. */ }

  let update: AppUpdate | null;
  try {
    update = await updateApi.check();
  } catch {
    checkedThisLaunch = false;
    try { sessionStorage.removeItem(SESSION_CHECKED_KEY); }
    catch { /* Storage unavailable. */ }
    return;
  }
  if (update) {
    useUpdateStore.getState().setUpdate(update);
    notify(settingsText.update.toast(update.version));
  }
}

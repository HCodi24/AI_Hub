export const APP_ZOOM_STORAGE_KEY = "ai-hub-app-zoom";

export const APP_ZOOM_STEPS = [
  0.5, 0.6, 0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5, 1.6, 1.75, 2,
] as const;

export const DEFAULT_APP_ZOOM = 1;
export const MIN_APP_ZOOM = APP_ZOOM_STEPS[0];
export const MAX_APP_ZOOM = APP_ZOOM_STEPS[APP_ZOOM_STEPS.length - 1];

type TauriWebview = { setZoom?(scale: number): Promise<void> };
type TauriGlobal = {
  webview?: { getCurrentWebview?(): TauriWebview };
  webviewWindow?: { getCurrentWebviewWindow?(): TauriWebview };
};

let nativeZoomDisabled = false;

function getTauriWebview(): TauriWebview | undefined {
  if (typeof window === "undefined") return undefined;
  const tauri = (window as unknown as { __TAURI__?: TauriGlobal }).__TAURI__;
  return tauri?.webview?.getCurrentWebview?.() ?? tauri?.webviewWindow?.getCurrentWebviewWindow?.();
}

/** Desktop window check: plain browsers already provide native Ctrl+Wheel zoom. */
export function isDesktopZoomHost(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (window.self !== window.top) return false;
  } catch {
    return false;
  }
  return Boolean(getTauriWebview());
}

export function snapAppZoom(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return DEFAULT_APP_ZOOM;
  let closest: number = DEFAULT_APP_ZOOM;
  let minDiff = Number.POSITIVE_INFINITY;
  for (const step of APP_ZOOM_STEPS) {
    const diff = Math.abs(step - value);
    if (diff < minDiff) {
      minDiff = diff;
      closest = step;
    }
  }
  return closest;
}

export function stepAppZoom(current: number, direction: 1 | -1): number {
  const snapped = snapAppZoom(current);
  const index = APP_ZOOM_STEPS.indexOf(snapped as (typeof APP_ZOOM_STEPS)[number]);
  const safeIndex = index >= 0 ? index : APP_ZOOM_STEPS.indexOf(DEFAULT_APP_ZOOM);
  const nextIndex = Math.max(0, Math.min(APP_ZOOM_STEPS.length - 1, safeIndex + direction));
  return APP_ZOOM_STEPS[nextIndex];
}

export function loadSavedAppZoom(): number {
  if (typeof window === "undefined") return DEFAULT_APP_ZOOM;
  try {
    const raw = localStorage.getItem(APP_ZOOM_STORAGE_KEY);
    if (!raw) return DEFAULT_APP_ZOOM;
    return snapAppZoom(Number(raw));
  } catch {
    return DEFAULT_APP_ZOOM;
  }
}

export function saveAppZoom(scale: number): void {
  if (typeof window === "undefined") return;
  const snapped = snapAppZoom(scale);
  try {
    if (snapped === DEFAULT_APP_ZOOM) localStorage.removeItem(APP_ZOOM_STORAGE_KEY);
    else localStorage.setItem(APP_ZOOM_STORAGE_KEY, String(snapped));
  } catch {
    // Ignore storage errors when localStorage is unavailable.
  }
}

function clearCssFallback(): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  delete root.dataset.appCssZoom;
  root.style.removeProperty("--app-zoom");
}

/** Publishes the effective zoom factor to layout CSS via `--app-zoom` (default `1` when unset). */
function publishZoomFactor(scale: number): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (scale === DEFAULT_APP_ZOOM) root.style.removeProperty("--app-zoom");
  else root.style.setProperty("--app-zoom", String(scale));
}

function applyCssFallback(scale: number): void {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  if (scale === DEFAULT_APP_ZOOM) {
    clearCssFallback();
    return;
  }
  root.dataset.appCssZoom = "true";
  root.style.setProperty("--app-zoom", String(scale));
}

/**
 * Applies zoom via native Tauri WebView2 `setZoom`, falling back to CSS zoom
 * only if the running desktop shell predates `core:webview:allow-set-webview-zoom`.
 * Both paths publish the effective factor to layout CSS through `--app-zoom`
 * (default `1` when unset); `data-app-css-zoom` stays exclusive to the fallback
 * so native zoom is never doubled by CSS `zoom`.
 */
export async function applyAppZoom(scale: number): Promise<"native" | "css"> {
  const target = snapAppZoom(scale);
  const webview = getTauriWebview();
  if (webview?.setZoom && !nativeZoomDisabled) {
    try {
      await webview.setZoom(target);
      clearCssFallback();
      publishZoomFactor(target);
      return "native";
    } catch {
      nativeZoomDisabled = true;
    }
  }
  applyCssFallback(target);
  return "css";
}

/**
 * Returns the active CSS fallback zoom factor (`1` under native WebView2 zoom).
 * Layout CSS should read `var(--app-zoom, 1)`; this stays for tooltip math.
 */
export function getCssZoomFactor(): number {
  if (typeof document === "undefined") return 1;
  const root = document.documentElement;
  if (root.dataset.appCssZoom !== "true") return 1;
  const parsed = Number.parseFloat(root.style.getPropertyValue("--app-zoom"));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

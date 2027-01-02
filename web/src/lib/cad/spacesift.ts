export type SpaceMode = "auto" | "manual" | "off";
const key = "mscad-spacesift";
const listeners = new Set<() => void>();

export function spaceMode(): SpaceMode {
  try {
    const value = localStorage.getItem(key);
    if (value === "manual" || value === "off") return value;
  } catch { /* Storage may be disabled. */ }
  return "auto";
}

export function saveSpaceMode(mode: SpaceMode) {
  localStorage.setItem(key, mode);
  for (const listener of listeners) listener();
}

export function onSpaceModeChange(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

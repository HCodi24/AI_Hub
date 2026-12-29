export type SpaceMode = "auto" | "manual" | "off";
const key = "mscad-spacesift";

export function spaceMode(): SpaceMode {
  try {
    const value = localStorage.getItem(key);
    if (value === "manual" || value === "off") return value;
  } catch { /* Storage may be disabled. */ }
  return "auto";
}

export function saveSpaceMode(mode: SpaceMode) {
  localStorage.setItem(key, mode);
}

export function spaceRequest(text: string, hasReference: boolean, mode = spaceMode()) {
  if (mode === "off" || /(?:không (?:sử dụng|dùng|bật)|tắt|bỏ qua|without)\s+spacesift\b/i.test(text)) return;
  if (/(?:sử dụng|dùng|bật|với|use|using|with)\s+spacesift\b/i.test(text)) return "manual" as const;
  if (mode === "auto" && hasReference) return "auto" as const;
}

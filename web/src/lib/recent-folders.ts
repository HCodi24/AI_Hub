const STORAGE_KEY = "ai-hub-recent-folders";
const LIMIT = 3;

function folderKey(path: string): string {
  if (/^(?:[a-z]:[\\/]|\\\\)/i.test(path)) {
    return path.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  }
  return path.replace(/\/+$/, "") || path;
}

export function sameFolder(left: string, right: string): boolean {
  return folderKey(left) === folderKey(right);
}

function firstThree(paths: string[]): string[] {
  const folders: string[] = [];
  for (const path of paths) {
    if (path.trim() && !folders.some(folder => sameFolder(folder, path))) folders.push(path);
    if (folders.length === LIMIT) break;
  }
  return folders;
}

function savedFolders(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(value) ? value.filter((path): path is string => typeof path === "string") : [];
  } catch {
    return [];
  }
}

export function readRecentFolders(fallback: string[]): string[] {
  return firstThree([...savedFolders(), ...fallback]);
}

export function rememberRecentFolder(folder: string) {
  if (!folder.trim()) return;
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(firstThree([folder, ...savedFolders()]))); }
  catch { /* The chat history remains available when storage is blocked. */ }
}

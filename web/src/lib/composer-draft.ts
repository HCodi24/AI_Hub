const storageKey = (id: string) => id ? `ai-hub-composer-draft:${id}` : "ai-hub-composer-draft";
const unsaved = new Map<string, string>();

export function readComposerDraft(id: string): string {
  const key = storageKey(id);
  const fallback = unsaved.get(key);
  if (fallback !== undefined) return fallback;
  try { return localStorage.getItem(key) ?? ""; }
  catch { return ""; }
}

export function writeComposerDraft(id: string, text: string): boolean {
  const key = storageKey(id);
  try {
    if (text) localStorage.setItem(key, text);
    else localStorage.removeItem(key);
    unsaved.delete(key);
    return true;
  } catch {
    unsaved.set(key, text);
    return false;
  }
}

export function replaceComposerDraft(id: string, previous: string, text: string) {
  if (readComposerDraft(id) !== previous) return false;
  writeComposerDraft(id, text);
  return true;
}

export function moveNewChatDraft(id: string, text: string) {
  if (text && writeComposerDraft(id, text)) replaceComposerDraft("", text, "");
}

export const LOCAL_MODEL_PREFIX = "local-model://";
export const MAX_LOCAL_MODEL_BYTES = 200 * 1024 * 1024;
const MAX_CACHED_MODELS = 20;

const cache = new Map<string, { name: string; bytes: ArrayBuffer; packet?: ArrayBuffer }>();

export function isLocalModelPath(path: string): boolean {
  return path.startsWith(LOCAL_MODEL_PREFIX);
}

export function localModelDisplayName(path: string): string {
  if (!isLocalModelPath(path)) return path.split(/[\\/]/).pop() || path;
  const cached = cache.get(path);
  if (cached) return cached.name;
  const rest = path.slice(LOCAL_MODEL_PREFIX.length);
  const slash = rest.indexOf("/");
  const encoded = slash >= 0 ? rest.slice(slash + 1) : rest;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return encoded;
  }
}

export async function registerLocalModel(file: File, packet?: ArrayBuffer): Promise<{ path: string; name: string }> {
  const limit = /\.ste?p$/i.test(file.name) ? 500 * 1024 * 1024 : MAX_LOCAL_MODEL_BYTES;
  if (file.size > limit) {
    throw new Error(`File mô hình 3D vượt quá giới hạn ${limit / 1024 / 1024} MiB.`);
  }
  const bytes = await file.arrayBuffer();
  const id = crypto.randomUUID();
  const path = `${LOCAL_MODEL_PREFIX}${id}/${encodeURIComponent(file.name)}`;
  cache.set(path, { name: file.name, bytes, packet });
  let total = Array.from(cache.values()).reduce((sum, entry) => sum + entry.bytes.byteLength + (entry.packet?.byteLength ?? 0), 0);
  while (cache.size > MAX_CACHED_MODELS || total > Math.max(limit, MAX_LOCAL_MODEL_BYTES * 2)) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    const removed = cache.get(oldest)!;
    total -= removed.bytes.byteLength + (removed.packet?.byteLength ?? 0);
    cache.delete(oldest);
  }
  return { path, name: file.name };
}

export function getLocalModelBytes(path: string): Uint8Array | null {
  const entry = cache.get(path);
  if (!entry) return null;
  // Refresh LRU order so recently viewed models stay cached.
  cache.delete(path);
  cache.set(path, entry);
  return Object.assign(new Uint8Array(entry.bytes.slice(0)), { nativePacket: entry.packet?.slice(0) });
}

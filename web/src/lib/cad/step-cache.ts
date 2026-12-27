import type { LoadedModel } from "./load-model";

// Bump when the OCCT build, meshing parameters or surface/tree format changes.
const VERSION = "occt-1:";
const LIMIT = 256 * 1024 * 1024;
let connection: Promise<IDBDatabase> | undefined;

function database() {
  return connection ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("mutis-step", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("models");
      request.result.createObjectStore("metadata", { keyPath: "key" }).createIndex("age", "time");
    };
    request.onerror = request.onblocked = () => reject(new Error("STEP cache unavailable"));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => { db.close(); connection = undefined; };
      resolve(db);
    };
  });
}

export type StepGeometry = LoadedModel & { roots?: string[] };

export async function stepKey(bytes: Uint8Array) {
  if (!globalThis.crypto?.subtle || bytes.byteLength > LIMIT / 4) return;
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return VERSION + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
}

export const stepCache = {
  key: stepKey,
  async get(key: string): Promise<StepGeometry | undefined> {
    const db = await database();
    return new Promise((resolve, reject) => {
      const request = db.transaction("models").objectStore("models").get(key);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  },
  async put(key: string, geometry: StepGeometry, size: number): Promise<void> {
    if (size > LIMIT / 8) return;
    const db = await database();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(["models", "metadata"], "readwrite");
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
      const store = tx.objectStore("models");
      const metadata = tx.objectStore("metadata");
      store.put(geometry, key);
      metadata.put({ key, size, time: Date.now() });
      const entries = metadata.index("age").getAll();
      entries.onsuccess = () => {
        let total = 0, count = 0;
        for (const entry of entries.result.reverse()) {
          total += entry.size;
          if (++count > 512 || total > LIMIT) {
            store.delete(entry.key);
            metadata.delete(entry.key);
          }
        }
      };
    });
  },
};

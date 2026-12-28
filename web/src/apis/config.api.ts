import { z } from "zod";
import { http, parseResponse } from "@/lib/http";
import { ConfigSchema } from "@/schema/config.schema";
export const configApi = {
  async get(signal?: AbortSignal) { return parseResponse(ConfigSchema, await http.get("/config", signal)); },
  /** The theme lives in the server's config file, so it does not depend on the page's address. */
  async saveTheme(theme: string) { await http.request("/config", { method: "PUT", body: JSON.stringify({ theme }) }); },
  async saveStyle(style: string) { await http.request("/config", { method: "PUT", body: JSON.stringify({ style }) }); },
  async listDir(path: string, signal?: AbortSignal) {
    const data = await http.get(`/folder-tree?path=${encodeURIComponent(path)}`, signal);
    return parseResponse(z.object({ entries: z.array(z.object({ name: z.string(), dir: z.boolean() })) }), data).entries;
  },
  async readFile(path: string) {
    const data = await http.get(`/folder-file?path=${encodeURIComponent(path)}`);
    return parseResponse(z.object({ content: z.string(), truncated: z.boolean() }), data);
  },
  async readModel(path: string, signal?: AbortSignal, preview = false) {
    const native = preview && ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
    const response = await http.request(`/folder-model?path=${encodeURIComponent(path)}&native=${native}`, { signal });
    const buffer = await response.arrayBuffer();
    const size = Number(response.headers.get("x-step-source-length"));
    if (!size) return new Uint8Array(buffer);
    if (!Number.isSafeInteger(size) || size < 0 || size > buffer.byteLength) throw new Error("Invalid STEP response");
    return Object.assign(new Uint8Array(buffer.slice(0, size)), { nativePacket: buffer.slice(size) });
  },
  /** Opens the native folder dialog on this machine; resolves to null when the user cancels. */
  async pickFolder() {
    const data = await (await http.request("/pick-folder", { method: "POST" })).json();
    return parseResponse(z.object({ path: z.string().nullable() }), data).path;
  },
  /** Opens the native 3D model dialog on this machine; resolves to null when the user cancels. */
  async pickModel() {
    const data = await (await http.request("/pick-model", { method: "POST" })).json();
    const parsed = parseResponse(
      z.object({ path: z.string().nullable(), name: z.string().optional() }),
      data,
    );
    if (!parsed.path) return null;
    return { path: parsed.path, name: parsed.name || parsed.path.split(/[\\/]/).pop() || parsed.path };
  },
  /** One native dialog for a model file or a STEP assembly folder; resolves to null when cancelled. */
  async pickCad() {
    const data = await (await http.request("/pick-cad", { method: "POST" })).json();
    const parsed = parseResponse(
      z.object({ path: z.string().nullable(), name: z.string().optional(), assembly: z.boolean().optional() }),
      data,
    );
    if (!parsed.path) return null;
    return { path: parsed.path, name: parsed.name || parsed.path, assembly: parsed.assembly };
  },
};

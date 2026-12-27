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
  async readModel(path: string, signal?: AbortSignal) {
    const response = await http.request(`/folder-model?path=${encodeURIComponent(path)}`, { signal });
    return new Uint8Array(await response.arrayBuffer());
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
};

import { z } from "zod";
import { http, parseResponse } from "@/lib/http";

const BuildSchema = z.object({ url: z.string(), ms: z.number() });
const EntrySchema = z.object({ exists: z.boolean(), entry: z.string().nullable(), root: z.string().nullable() });
const DeleteSchema = z.object({ deleted: z.boolean() });

export const componentPreviewApi = {
  /** Builds from the entry saved for this file; a 404 means no entry yet. */
  async buildForFile(folder: string, file: string) {
    const response = await http.request("/component-preview/file", { method: "POST", body: JSON.stringify({ folder, file }) });
    return parseResponse(BuildSchema, await response.json());
  },
  /** Checks whether a saved AI entry exists for this file and returns its contents. */
  async getEntry(folder: string, file: string, signal?: AbortSignal) {
    const response = await http.request("/component-preview/entry/get", {
      method: "POST",
      body: JSON.stringify({ folder, file }),
      signal,
    });
    return parseResponse(EntrySchema, await response.json());
  },
  /** Deletes the saved AI entry for this file so preview falls back to auto-entry. */
  async deleteEntry(folder: string, file: string) {
    const response = await http.request("/component-preview/entry/delete", {
      method: "POST",
      body: JSON.stringify({ folder, file }),
    });
    return parseResponse(DeleteSchema, await response.json());
  },
  /** A hidden AI run (no chat) writes the sample data for this file; it can take minutes. */
  async author(folder: string, file: string, providerId: string, model: string, signal?: AbortSignal) {
    const response = await http.request("/component-preview/author", {
      method: "POST",
      body: JSON.stringify({ folder, file, provider_id: providerId, model }),
      signal,
    });
    return parseResponse(BuildSchema, await response.json());
  },
  async save(folder: string, file: string, entry: string, root: string) {
    await http.request("/component-preview/entry", { method: "PUT", body: JSON.stringify({ folder, file, entry, root }) });
  },
  async build(folder: string, entry: string, root: string) {
    const response = await http.request("/component-preview", { method: "POST", body: JSON.stringify({ folder, entry, root }) });
    return parseResponse(BuildSchema, await response.json());
  },
};

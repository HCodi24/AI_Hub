import { z } from "zod";
import { http, parseResponse } from "@/lib/http";
import { SystemMemorySchema } from "@/schema/system.schema";

const CadSelectionSchema = z.object({ label: z.string(), text: z.string() }).nullable();
export const systemApi = {
  async memory(signal?: AbortSignal) { return parseResponse(SystemMemorySchema, await http.get("/system/memory", signal)); },
  async openSolidcraft() { await http.request("/cad/solidcraft/open", { method: "POST" }); },
  async openSoma() { await http.request("/cad/soma/open", { method: "POST" }); },
  async cadSelection(signal?: AbortSignal) { return parseResponse(CadSelectionSchema, await http.get("/cad/selection", signal)); },
  async showSnapLayouts() { await http.request("/window/snap-layouts", { method: "POST" }); },
};

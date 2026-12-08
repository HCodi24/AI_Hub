import { http, parseResponse } from "@/lib/http";
import { SystemMemorySchema } from "@/schema/system.schema";

export const systemApi = {
  async memory(signal?: AbortSignal) { return parseResponse(SystemMemorySchema, await http.get("/system/memory", signal)); },
};

import { z } from "zod";
import { http, parseResponse } from "@/lib/http";
import {
  DesktopGrantSchema,
  DesktopStatusSchema,
  type DesktopGrant,
  type DesktopScope,
  type DesktopStatus,
} from "@/schema/desktop.schema";

const desktopEnvelope = <T extends z.ZodTypeAny>(data: T) =>
  z.object({ ok: z.literal(true), data });

const RevokeResultSchema = z.object({ revoked: z.boolean() });
const StoppedResultSchema = z.object({ stopped: z.boolean() });

export const desktopApi = {
  async status(signal?: AbortSignal): Promise<DesktopStatus> {
    const raw = await http.get("/desktop/status", signal);
    return parseResponse(desktopEnvelope(DesktopStatusSchema), raw).data;
  },

  async grant(scope: DesktopScope, ttlSecs?: number): Promise<DesktopGrant> {
    const payload = ttlSecs === undefined ? { scope } : { scope, ttl_secs: ttlSecs };
    const response = await http.request("/desktop/grant", {
      method: "POST",
      body: JSON.stringify(payload),
    });
    return parseResponse(desktopEnvelope(DesktopGrantSchema), await response.json()).data;
  },

  async revoke(): Promise<{ revoked: boolean }> {
    const response = await http.request("/desktop/revoke", {
      method: "POST",
      body: JSON.stringify({}),
    });
    return parseResponse(desktopEnvelope(RevokeResultSchema), await response.json()).data;
  },

  async resume(): Promise<{ stopped: boolean }> {
    const response = await http.request("/desktop/resume", {
      method: "POST",
      body: JSON.stringify({}),
    });
    return parseResponse(desktopEnvelope(StoppedResultSchema), await response.json()).data;
  },

  async stop(): Promise<{ stopped: boolean }> {
    const response = await http.request("/desktop/stop", {
      method: "POST",
      body: JSON.stringify({}),
    });
    return parseResponse(desktopEnvelope(StoppedResultSchema), await response.json()).data;
  },
};

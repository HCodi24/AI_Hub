import { z } from "zod";

export const DesktopScopeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("apps"),
    apps: z.array(z.string()),
  }),
  z.object({
    kind: z.literal("desktop"),
  }),
]);

export const DesktopGrantSchema = z.object({
  scope: DesktopScopeSchema,
  granted_at_unix: z.number(),
  expires_at_unix: z.number(),
});

const CommandUsageSchema = z.object({ calls: z.number(), chars: z.number(), max_chars: z.number() });

/** What `ai-hub desktop` printed back to the agent since the last grant, in characters. */
export const DesktopUsageSchema = z.object({
  commands: z.record(z.string(), CommandUsageSchema),
  chars: z.number(),
  resent_chars: z.number(),
});

export const DesktopStatusSchema = z.object({
  platform: z.string(),
  grant: DesktopGrantSchema.nullable(),
  stopped: z.boolean(),
  usage: DesktopUsageSchema.optional(),
});

export const DesktopGrantRequestSchema = z.object({
  reason: z.string(),
  apps: z.array(z.string()).default([]),
});

export type DesktopScope = z.infer<typeof DesktopScopeSchema>;
export type DesktopGrant = z.infer<typeof DesktopGrantSchema>;
export type DesktopUsage = z.infer<typeof DesktopUsageSchema>;
export type DesktopStatus = z.infer<typeof DesktopStatusSchema>;
export type DesktopGrantRequest = z.infer<typeof DesktopGrantRequestSchema>;

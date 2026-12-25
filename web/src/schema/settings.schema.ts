import { z } from "zod";
export const ProviderSchema = z.object({
  id: z.string(), name: z.string(), kind: z.string(), base_url: z.string().default(""), api_key: z.string().default(""),
  executable: z.string().default(""), models: z.array(z.string()).default([]), agent_capable: z.boolean().default(false),
  /** Downloaded effort options, keyed by model ID. */
  model_efforts: z.record(z.object({
    supported: z.array(z.string()),
    default: z.string().optional(),
  })).optional(),
  /** CLI sources: signs in through the web (tab "Web") instead of the machine's CLI account. */
  web_login: z.boolean().default(false),
});
export const MemoryConfigSchema = z.object({
  enabled: z.boolean().default(true), max_scopes_in_prompt: z.number().default(3), max_chars_per_scope: z.number().default(6000),
});
export const McpServerSchema = z.object({
  name: z.string(), command: z.string(), args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}), enabled: z.boolean().default(true),
});
export const AppsSchema = z.array(z.object({ name: z.enum(["soma", "solidcraft"]), server: McpServerSchema.nullable() }));
export const McpToolsSchema = z.object({ tools: z.array(z.object({ name: z.string(), description: z.string().default(""), read_only: z.boolean().default(false) })) });
export const FullConfigSchema = z.object({
  providers: z.array(ProviderSchema), default_folder: z.string().default(""),
  antigravity: z.object({ project_skills: z.boolean().default(false), project_instructions: z.boolean().default(false) }).default({}),
  chat_idle_timeout_minutes: z.number().default(10), thread_token_budget: z.number().default(150000), api_thread_token_budget: z.number().default(400000), approval_wait_seconds: z.number().default(120), planner_provider_id: z.string().default(""),
  planner_model: z.string().default(""), memory: MemoryConfigSchema.default({}), mcp_servers: z.array(McpServerSchema).default([]), pets: z.record(z.string(), z.string()).default({}), pets_enabled: z.boolean().default(true),
  codegraph_enabled: z.boolean().default(true), claude_usage_api: z.boolean().default(true), chat_diagrams: z.boolean().default(true),
  model_prices: z.record(z.object({ input: z.number(), output: z.number(), cache: z.number() })).default({}),
}).passthrough();
export const ConnectionTestSchema = z.object({
  ok: z.boolean(), status: z.string(), message: z.string().default(""), detail: z.string().default(""), plan: z.string().nullish(), email: z.string().nullish(),
});
const CliInfoSchema = z.object({ installed: z.boolean(), version: z.string().nullish(), path: z.string().nullish() });
export const CliStatusSchema = z.object({ codex_cli: CliInfoSchema, claude_cli: CliInfoSchema });
export const CliCandidatesSchema = z.array(z.object({ path: z.string(), version: z.string(), source: z.string() }));
export const ModelsSchema = z.object({ models: z.array(z.string()) });
export const LoginStartSchema = z.object({ session_id: z.string(), url: z.string() });
export const LoginResultSchema = z.object({
  logged_in: z.boolean(), message: z.string().default(""), output_tail: z.string().default(""),
});
export type Provider = z.infer<typeof ProviderSchema>;
export type FullConfig = z.infer<typeof FullConfigSchema>;
export type McpServer = z.infer<typeof McpServerSchema>;
export type MemoryConfig = z.infer<typeof MemoryConfigSchema>;
export type ConnectionTest = z.infer<typeof ConnectionTestSchema>;
/** `web_login` is set only when creating a source; leaving it out keeps the stored value. */
export type ProviderInput = Omit<Provider, "id" | "web_login"> & { web_login?: boolean };

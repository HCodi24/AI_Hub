import { http, parseResponse } from "@/lib/http";
import {
  CliCandidatesSchema, CliStatusSchema, ConnectionTestSchema, FullConfigSchema, LoginResultSchema, LoginStartSchema,
  AppsSchema, McpToolsSchema, ModelsSchema, type FullConfig, type McpServer, type MemoryConfig, type ProviderInput,
} from "@/schema/settings.schema";
const send = async (path: string, method: string, body?: unknown) =>
  (await http.request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })).json() as Promise<unknown>;
const id = (value: string) => encodeURIComponent(value);
export const settingsApi = {
  async config(signal?: AbortSignal) { return parseResponse(FullConfigSchema, await http.get("/config", signal)); },
  /** Partial update: the server keeps every field that is not sent (default_folder is optional too). */
  async saveConfig(body: { default_folder?: string; chat_idle_timeout_minutes?: number; thread_token_budget?: number; api_thread_token_budget?: number; model_prices?: Record<string, { input: number; output: number; cache: number }>; approval_wait_seconds?: number; memory?: MemoryConfig;
    planner_provider_id?: string; planner_model?: string; mcp_servers?: McpServer[]; pets?: Record<string, string>; pets_enabled?: boolean;
    codegraph_enabled?: boolean; claude_usage_api?: boolean; chat_diagrams?: boolean; antigravity?: Partial<FullConfig["antigravity"]> }) {
    return parseResponse(FullConfigSchema, await send("/config", "PUT", body));
  },
  async apps(signal?: AbortSignal) { return parseResponse(AppsSchema, await http.get("/apps", signal)); },
  async testMcp(server: McpServer) { return parseResponse(McpToolsSchema, await send("/mcp/test", "POST", server)).tools; },
  async createProvider(body: ProviderInput) { return parseResponse(FullConfigSchema, await send("/providers", "POST", body)); },
  async updateProvider(provider: string, body: ProviderInput) {
    return parseResponse(FullConfigSchema, await send(`/providers/${id(provider)}`, "PUT", body));
  },
  async deleteProvider(provider: string) { return parseResponse(FullConfigSchema, await send(`/providers/${id(provider)}`, "DELETE")); },
  async testProvider(provider: string) { return parseResponse(ConnectionTestSchema, await send(`/providers/${id(provider)}/test`, "POST")); },
  async antigravityAction(provider: string, action: "cli" | "logout") {
    return parseResponse(ConnectionTestSchema, await send(`/providers/${id(provider)}/antigravity/action`, "POST", action));
  },
  async models(provider: string) { return parseResponse(ModelsSchema, await http.get(`/providers/${id(provider)}/models`)); },
  async cliStatus(signal?: AbortSignal) { return parseResponse(CliStatusSchema, await http.get("/cli-status", signal)); },
  async discoverCli(name: "codex" | "claude" | "agy") { return parseResponse(CliCandidatesSchema, await http.get(`/cli-discover/${name}`)); },
  async loginStart(provider: string) { return parseResponse(LoginStartSchema, await send(`/providers/${id(provider)}/login/start`, "POST")); },
  async loginCode(provider: string, session_id: string, code: string) {
    return parseResponse(LoginResultSchema, await send(`/providers/${id(provider)}/login/code`, "POST", { session_id, code }));
  },
  async loginCancel(provider: string) { await send(`/providers/${id(provider)}/login/cancel`, "POST"); },
};

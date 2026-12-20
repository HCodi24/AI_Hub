import type { ChatMessage } from "@/schema/chat.schema";

/** One recorded token report: input/output totals plus optional cached input metadata (never added again). */
export type TokenReport = { input: number; output: number; cachedInput?: number };
export type ModelTokenUsage = { model: string; input: number; output: number; total: number; reports: number };
export type ChatTokenUsage = { models: ModelTokenUsage[]; input: number; output: number; total: number; reports: number };
export type TokenUsageReport = { model: string; input: number; output: number };

/** Anchored to the existing log lines, e.g. `Token: vào 1200 (cache 300), ra 45 (suy luận 10)`. */
const REPORT = /^\s*Token:\s*vào\s+(\d+)(?:\s*\(([^)]*)\))?\s*,\s*ra\s+(\d+)(?:\s*\([^)]*\))?\s*(?:,\s*chi phí\s*\$?\s*[\d.,]+)?\s*$/i;
const CACHE = /^\s*cache\s+(\d+)\s*$/i;
const COUNT = /^\d+$/;
const WORKER_TOKEN_PREFIX = "Worker token:";
const WORKER_TOKEN_FIELDS = new Set(["provider_id", "model", "slot"]);

type TokenAttribution = { providerId: string; model: string; slot: number };
type ParsedReport = { input: number; output: number; cachedInput?: number; attribution?: TokenAttribution };
type MessageReport = { messageIndex: number; model: string; input: number; output: number; cachedInput?: number; providerId?: string; slot?: number };

function count(raw: string): number | undefined {
  if (!COUNT.test(raw)) return;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined;
}

/** `(cache N)` after the input count: 0 is kept; missing, malformed, unsafe or over-input cache is ignored. */
function parseCache(raw: string | undefined, input: number): number | undefined {
  if (raw === undefined) return;
  const match = CACHE.exec(raw);
  if (!match) return;
  const value = count(match[1]);
  if (value === undefined || value > input) return;
  return value;
}

function parseReport(text: string): TokenReport | undefined {
  const match = REPORT.exec(text);
  if (!match) return;
  const input = count(match[1]);
  const output = count(match[3]);
  if (input === undefined || output === undefined) return;
  const cachedInput = parseCache(match[2], input);
  return cachedInput === undefined ? { input, output } : { input, output, cachedInput };
}

/** `Worker token: {"provider_id":"…","model":"…","slot":1}` on its own line, matching the Rust contract. */
function parseWorkerToken(line: string): TokenAttribution | undefined {
  const trimmed = line.trim();
  if (trimmed.slice(0, WORKER_TOKEN_PREFIX.length).toLowerCase() !== WORKER_TOKEN_PREFIX.toLowerCase()) return;
  const rest = trimmed.slice(WORKER_TOKEN_PREFIX.length).trim();
  let value: unknown;
  try {
    value = JSON.parse(rest);
  } catch {
    return;
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) return;
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  if (keys.length !== WORKER_TOKEN_FIELDS.size || !keys.every(key => WORKER_TOKEN_FIELDS.has(key))) return;
  const providerId = typeof record.provider_id === "string" && record.provider_id.trim() ? record.provider_id : undefined;
  const model = typeof record.model === "string" && record.model.trim() ? record.model : undefined;
  const slot = record.slot;
  if (providerId === undefined || model === undefined || typeof slot !== "number" || !Number.isSafeInteger(slot) || slot < 1 || slot > 3) return;
  return { providerId, model, slot };
}

/**
 * One log entry: a plain `Token:` line, optionally followed by a `Worker token:` suffix line.
 * Trailing whitespace or newlines after a valid suffix are ignored, matching the Rust reader.
 */
function parseEntry(log: string): ParsedReport | undefined {
  const plain = parseReport(log);
  if (plain) return plain;
  const lines = log.trimEnd().split("\n");
  if (lines.length !== 2) return;
  const report = parseReport(lines[0]);
  if (!report) return;
  const attribution = parseWorkerToken(lines[1]);
  if (!attribution) return;
  return { ...report, attribution };
}

/** Index of the last valid plain report of one message, skipping worker-tagged entries. */
function lastPlainReportIndex(logs: string[]): number {
  for (let index = logs.length - 1; index >= 0; index -= 1) {
    if (parseReport(logs[index])) return index;
  }
  return -1;
}

/** The last valid plain report of one message, skipping worker-tagged entries. */
export function lastTokenReport(logs: string[]): TokenReport | undefined {
  for (let index = logs.length - 1; index >= 0; index -= 1) {
    const report = parseReport(logs[index]);
    if (report) return report;
  }
  return;
}

/**
 * One shared reader for totals, chart series and reply lists.
 * Worker-tagged entries count once each under the model from their suffix, in log order; old logs
 * without a suffix keep the last-report rule under the message model, at their own log position.
 */
function readTokenReports(messages: ChatMessage[]): MessageReport[] {
  const reports: MessageReport[] = [];
  messages.forEach((message, messageIndex) => {
    if (message.role !== "assistant") return;
    const logs = message.logs ?? [];
    const oldIndex = lastPlainReportIndex(logs);
    logs.forEach((log, logIndex) => {
      const entry = parseEntry(log);
      if (!entry) return;
      if (entry.attribution) {
        reports.push({
          messageIndex,
          model: entry.attribution.model,
          input: entry.input,
          output: entry.output,
          ...(entry.cachedInput !== undefined ? { cachedInput: entry.cachedInput } : {}),
          providerId: entry.attribution.providerId,
          slot: entry.attribution.slot,
        });
        return;
      }
      if (logIndex !== oldIndex) return;
      reports.push({
        messageIndex,
        model: message.model || "",
        input: entry.input,
        output: entry.output,
        ...(entry.cachedInput !== undefined ? { cachedInput: entry.cachedInput } : {}),
      });
    });
  });
  return reports;
}

/** Shared per-model aggregation for chat totals and the token popup. */
export function tokenUsageFromReports(reports: ReadonlyArray<TokenUsageReport>): ChatTokenUsage {
  const groups = new Map<string, ModelTokenUsage>();
  for (const report of reports) {
    const model = report.model;
    const group = groups.get(model) ?? { model, input: 0, output: 0, total: 0, reports: 0 };
    group.input += report.input;
    group.output += report.output;
    group.total = group.input + group.output;
    group.reports += 1;
    groups.set(model, group);
  }
  const models = [...groups.values()].sort((a, b) => b.total - a.total || a.model.localeCompare(b.model));
  return {
    models,
    input: models.reduce((sum, group) => sum + group.input, 0),
    output: models.reduce((sum, group) => sum + group.output, 0),
    total: models.reduce((sum, group) => sum + group.total, 0),
    reports: models.reduce((sum, group) => sum + group.reports, 0),
  };
}

/** Aggregates recorded reply reports of the current chat by the exact model of each report. */
export function chatTokenUsage(messages: ChatMessage[]): ChatTokenUsage {
  return tokenUsageFromReports(readTokenReports(messages));
}

/** One cumulative point of a model series: totals after the reply at `step` (step 0 is the shared origin). */
export type TokenSeriesPoint = { step: number; input: number; output: number; total: number };
export type ModelTokenSeries = { model: string; points: TokenSeriesPoint[] };
export type ChatTokenSeries = { models: string[]; steps: number; series: ModelTokenSeries[]; max: number };

/**
 * Cumulative per-model series in reply order, built only from the chat logs.
 * Every model starts at the shared step 0 with zero tokens, including models that first report later.
 * Each reported assistant reply adds its own input+output to its model and carries the other models
 * forward, so the last point of every series equals chatTokenUsage(messages) for that model.
 * Old logs without a worker suffix are replacement snapshots: only the last valid one counts,
 * at its own position in the log. Attributed worker reports each count once with the model from
 * their suffix.
 * No wall-clock timestamp is derived and the original logs are never modified.
 */
export function chatTokenSeries(messages: ChatMessage[]): ChatTokenSeries {
  const reports = readTokenReports(messages);
  const models: string[] = [];
  for (const report of reports) if (!models.includes(report.model)) models.push(report.model);
  const running = new Map<string, { input: number; output: number }>();
  for (const model of models) running.set(model, { input: 0, output: 0 });
  const series: ModelTokenSeries[] = models.map(model => ({
    model, points: [{ step: 0, input: 0, output: 0, total: 0 }],
  }));
  reports.forEach((report, index) => {
    const own = running.get(report.model);
    if (own) {
      own.input += report.input;
      own.output += report.output;
    }
    for (const entry of series) {
      const totals = running.get(entry.model) ?? { input: 0, output: 0 };
      entry.points.push({ step: index + 1, input: totals.input, output: totals.output, total: totals.input + totals.output });
    }
  });
  const max = series.reduce((value, entry) => entry.points.reduce((inner, point) => Math.max(inner, point.total), value), 0);
  return { models, steps: reports.length, series, max };
}

/** Exact, locale-stable numbers so the chart and its text equivalents always agree. */
export function formatTokens(value: number): string {
  return Math.round(value).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

/** One reported assistant reply in chat order (same reports as chatTokenSeries), for per-reply views. */
export type TokenReply = { step: number; model: string; input: number; output: number; total: number; messageIndex: number; cachedInput?: number; providerId?: string; slot?: number };
export function chatTokenReplies(messages: ChatMessage[]): TokenReply[] {
  return readTokenReports(messages).map((report, index) => ({
    step: index + 1,
    model: report.model,
    input: report.input,
    output: report.output,
    total: report.input + report.output,
    messageIndex: report.messageIndex,
    ...(report.cachedInput !== undefined ? { cachedInput: report.cachedInput } : {}),
    ...(report.providerId !== undefined ? { providerId: report.providerId } : {}),
    ...(report.slot !== undefined ? { slot: report.slot } : {}),
  }));
}

/** Short axis/tile number: 950, 12,5K, 1,03M. */
export function formatCompact(value: number): string {
  const trim = (n: number, digits: number) => n.toFixed(digits).replace(/\.?0+$/, "").replace(".", ",");
  if (value >= 1e6) return `${trim(value / 1e6, 2)}M`;
  if (value >= 1e3) return `${trim(value / 1e3, 1)}K`;
  return String(Math.round(value));
}

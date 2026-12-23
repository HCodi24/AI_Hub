import { useEffect } from "react";
import { shortModelName } from "@/lib/model-display-label";
import { settingsApi } from "@/apis/settings.api";
import { Button } from "@/components/button/button";
import { Skeleton } from "@/components/skeleton/skeleton";
import { Switch } from "@/components/button/switch";
import { notify } from "@/components/toast/toast";
import type { MemoryConfig } from "@/schema/settings.schema";
import { settingsText as t } from "@/text/settings";
import { errorText, useSettingsConfig } from "./use-settings";
import styles from "./settings.module.css";
import { useSettingsAutosave } from "./use-settings-autosave";
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
/** Price fields stay text so a blank box means "no price" instead of 0. */
type PriceDraft = { input: string; output: string; cache: string };
type GeneralDraft = { idle: number; threadBudget: number; apiThreadBudget: number; approvalWait: number; memory: MemoryConfig; prices: Record<string, PriceDraft> };
const pricesToDraft = (table: Record<string, { input: number; output: number; cache: number }> = {}): Record<string, PriceDraft> =>
  Object.fromEntries(Object.entries(table).map(([model, p]) => [model, { input: String(p.input), output: String(p.output), cache: String(p.cache) }]));
/** A model with both Vào and Ra filled in has a price; a blank cache price means the cache is not cheaper than the input. */
function pricesFromDraft(drafts: Record<string, PriceDraft>) {
  const num = (text: string) => clamp(Number(text.trim() === "" ? 0 : text), 0, 1000);
  return Object.fromEntries(Object.entries(drafts).filter(([, d]) => d.input.trim() !== "" && d.output.trim() !== "")
    .map(([model, d]) => [model, { input: num(d.input), output: num(d.output), cache: d.cache.trim() === "" ? num(d.input) : num(d.cache) }]));
}
/** 0 turns the rotation off; anything else stays inside what the server accepts. */
const budgetFor = (value: number) => (Number.isFinite(value) && value > 0 ? clamp(value, 20000, 2000000) : 0);
const isGeneralDraft = (value: unknown): value is GeneralDraft => {
  if (!value || typeof value !== "object") return false;
  const item = value as GeneralDraft;
  return typeof item.idle === "number" && Number.isFinite(item.idle) &&
    typeof item.threadBudget === "number" && Number.isFinite(item.threadBudget) &&
    typeof item.apiThreadBudget === "number" && Number.isFinite(item.apiThreadBudget) &&
    typeof item.approvalWait === "number" && Number.isFinite(item.approvalWait) &&
    !!item.prices && typeof item.prices === "object" &&
    !!item.memory && typeof item.memory.enabled === "boolean" && Number.isFinite(item.memory.max_scopes_in_prompt) && Number.isFinite(item.memory.max_chars_per_scope);
};
export function GeneralTab({ taskBoardEnabled, onTaskBoardEnabledChange }: { taskBoardEnabled: boolean; onTaskBoardEnabledChange: (enabled: boolean) => void }) {
  const { query, apply } = useSettingsConfig();
  const initial: GeneralDraft = { idle: query.data?.chat_idle_timeout_minutes ?? 10,
    threadBudget: query.data?.thread_token_budget ?? 150000, apiThreadBudget: query.data?.api_thread_token_budget ?? 400000, approvalWait: query.data?.approval_wait_seconds ?? 120,
    prices: pricesToDraft(query.data?.model_prices),
    memory: query.data?.memory ?? { enabled: true, max_scopes_in_prompt: 3, max_chars_per_scope: 6000 } };
  const autosave = useSettingsAutosave<GeneralDraft>({ key: "ai-hub:settings:general", initial, validate: isGeneralDraft,
    save: async value => {
      const saved = await settingsApi.saveConfig({ chat_idle_timeout_minutes: clamp(value.idle, 0, 1440), thread_token_budget: budgetFor(value.threadBudget), api_thread_token_budget: budgetFor(value.apiThreadBudget), approval_wait_seconds: clamp(value.approvalWait, 10, 3600), model_prices: pricesFromDraft(value.prices),
        memory: { enabled: value.memory.enabled, max_scopes_in_prompt: clamp(value.memory.max_scopes_in_prompt, 1, 10),
          max_chars_per_scope: clamp(value.memory.max_chars_per_scope, 1000, 20000) } });
      apply(saved); return value;
    }, onError: error => notify(errorText(error, t.error)) });
  const { draft, busy } = autosave;
  const hydrate = autosave.hydrate;
  const data = query.data;
  useEffect(() => { if (data) hydrate({ idle: data.chat_idle_timeout_minutes, threadBudget: data.thread_token_budget, apiThreadBudget: data.api_thread_token_budget, approvalWait: data.approval_wait_seconds, prices: pricesToDraft(data.model_prices), memory: data.memory }); }, [data, hydrate]);
  // Every model of an API source can be priced; a model priced earlier stays listed even if its source is gone.
  const priceModels = [...new Set([...(data?.providers ?? []).filter(p => !p.kind.endsWith("_cli")).flatMap(p => p.models), ...Object.keys(draft.prices)])];
  const setPrice = (model: string, field: keyof PriceDraft, value: string) =>
    autosave.update(current => ({ ...current, prices: { ...current.prices, [model]: { ...(current.prices[model] ?? { input: "", output: "", cache: "" }), [field]: value } } }));
  if (query.isPending) return <Skeleton card />;
  if (query.error) return <p role="alert">{query.error.message}</p>;
  return <form className={styles.form} onSubmit={event => { event.preventDefault(); void autosave.flush(); }}>
    <label>{t.general.idle}<input type="number" min={0} max={1440} value={draft.idle} onChange={event => autosave.update(current => ({ ...current, idle: Number(event.target.value) }))} /></label>
    <label>{t.general.threadBudget}<input type="number" min={0} max={2000000} step={10000} value={draft.threadBudget} onChange={event => autosave.update(current => ({ ...current, threadBudget: Number(event.target.value) }))} /></label>
    <label>{t.general.apiThreadBudget}<input type="number" min={0} max={2000000} step={10000} value={draft.apiThreadBudget} onChange={event => autosave.update(current => ({ ...current, apiThreadBudget: Number(event.target.value) }))} /></label>
    <fieldset className={styles.group}><legend>{t.general.prices}</legend>
      <small>{t.general.pricesHint}</small>
      {priceModels.length === 0 && <small>{t.general.pricesEmpty}</small>}
      {priceModels.map(model => <div key={model} className={styles.priceRow}>
        <span title={model}>{shortModelName(model)}</span>
        {(["input", "output", "cache"] as const).map(field => <input key={field} type="number" inputMode="decimal" min={0} max={1000} step="any" placeholder={t.general.priceFields[field]}
          aria-label={`${shortModelName(model)} · ${t.general.priceFields[field]}`} value={draft.prices[model]?.[field] ?? ""} onChange={event => setPrice(model, field, event.target.value)} />)}
      </div>)}
    </fieldset>
    <label>{t.general.approvalWait}<input type="number" min={10} max={3600} step={10} value={draft.approvalWait} onChange={event => autosave.update(current => ({ ...current, approvalWait: Number(event.target.value) }))} /></label>
    <label className={styles.check}><Switch checked={data?.claude_usage_api ?? true}
      onChange={event => { const on = event.target.checked; void settingsApi.saveConfig({ claude_usage_api: on }).then(apply).catch(error => notify(errorText(error, t.error))); }} /><span>{t.general.claudeUsageApi}</span></label>
    <label className={styles.check}><Switch checked={data?.chat_diagrams ?? true}
      onChange={event => { const on = event.target.checked; void settingsApi.saveConfig({ chat_diagrams: on }).then(apply).catch(error => notify(errorText(error, t.error))); }} /><span>{t.general.chatDiagrams}</span></label>
    <label className={styles.check}><Switch checked={taskBoardEnabled} onChange={event => onTaskBoardEnabledChange(event.target.checked)} /><span>{t.mutis.taskBoard}</span></label>
    <fieldset className={styles.group}><legend>{t.general.memory}</legend>
      <label className={styles.check}><Switch checked={draft.memory.enabled}
        onChange={event => autosave.update(current => ({ ...current, memory: { ...current.memory, enabled: event.target.checked } }), true)} /><span>{t.general.memoryEnabled}</span></label>
      <label>{t.general.memoryScopes}<input type="number" min={1} max={10} value={draft.memory.max_scopes_in_prompt} disabled={!draft.memory.enabled}
        onChange={event => autosave.update(current => ({ ...current, memory: { ...current.memory, max_scopes_in_prompt: Number(event.target.value) } }))} /></label>
      <label>{t.general.memoryChars}<input type="number" min={1000} max={20000} step={500} value={draft.memory.max_chars_per_scope} disabled={!draft.memory.enabled}
        onChange={event => autosave.update(current => ({ ...current, memory: { ...current.memory, max_chars_per_scope: Number(event.target.value) } }))} /></label>
    </fieldset>
    <div className={styles.actions}><Button type="submit" variant="primary" disabled={busy}>{t.save}</Button></div>
  </form>;
}

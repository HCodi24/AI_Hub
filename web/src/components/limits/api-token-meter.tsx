import { useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useState } from "react";
import { configApi } from "@/apis/config.api";
import { useChatStore } from "@/components/features/chat/chat-store";
import { chatTokenReplies, formatCompact, formatTokens, tokenUsageFromReports, type TokenReply } from "@/lib/chat-token-usage";
import { providerDisplayLabel, shortModelName } from "@/lib/model-display-label";
import { formatUsd, reportCost, type PriceTable } from "@/lib/model-price";
import { usePopupFit } from "@/lib/use-popup-fit";
import type { ChatMessage } from "@/schema/chat.schema";
import type { ProviderSummary } from "@/schema/config.schema";
import { chatText as t } from "@/text/chat";
import styles from "./api-token-meter.module.css";

type TokenGroup = {
  input: number; output: number; total: number; reports: number; cachedInput: number; cachedReports: number;
  /** Dollars of the replies whose model has a price; `unpriced` replies are left out, `unknownCache` ones are priced as uncached. */
  cost: number; priced: number; unpriced: number; unknownCache: number;
};

function emptyGroup(): TokenGroup {
  return { input: 0, output: 0, total: 0, reports: 0, cachedInput: 0, cachedReports: 0, cost: 0, priced: 0, unpriced: 0, unknownCache: 0 };
}

function addReply(group: TokenGroup, reply: TokenReply, prices: PriceTable) {
  group.input += reply.input;
  group.output += reply.output;
  group.total = group.input + group.output;
  group.reports += 1;
  if (reply.cachedInput !== undefined) {
    group.cachedInput += reply.cachedInput;
    group.cachedReports += 1;
  }
  const price = prices[reply.model];
  if (!price) {
    group.unpriced += 1;
    return;
  }
  group.cost += reportCost(price, reply);
  group.priced += 1;
  if (reply.cachedInput === undefined) group.unknownCache += 1;
}

/** "≈ $0,48", or nothing when no reply of the group has a priced model: a missing price is never shown as $0. */
function costText(group: TokenGroup): string | undefined {
  return group.priced > 0 ? `≈ ${formatUsd(group.cost)}` : undefined;
}

/** Why the figure may be off, one line each; the plain note about Task Units is always there. */
function CostNotes({ group }: { group: TokenGroup }) {
  const m = t.tokenMeter;
  return <p className={styles.cacheNote}>
    {[group.unpriced > 0 && m.costUnpriced(group.unpriced), group.unknownCache > 0 && m.costNoCache, m.costNote].filter(Boolean).join(" ")}
  </p>;
}

function CostRow({ group }: { group: TokenGroup }) {
  const text = costText(group);
  return text ? <div className={styles.row}>
    <span className={styles.label}>{t.tokenMeter.cost}</span>
    <span className={styles.value}>{text}</span>
  </div> : null;
}

/** Cache sub-line: only reports with cachedInput count; missing cache is never shown as 0. */
function cacheLabel(group: TokenGroup): string {
  const m = t.tokenMeter;
  if (group.cachedReports === 0) return m.cacheUnknown;
  if (group.cachedReports < group.reports) return `${m.cachePartial} ${formatTokens(group.cachedInput)}`;
  return `${m.cacheIncluded} ${formatTokens(group.cachedInput)}`;
}

/** Vào row: the summary toggles the cache sub-line, closed by default, with native keyboard support. */
function InputRow({ group, pct }: { group: TokenGroup; pct?: number }) {
  const m = t.tokenMeter;
  return <details className={styles.inputDetails}>
    <summary className={`${styles.row} ${styles.inputSummary}`}>
      <i className={`${styles.dot} ${styles.dotInput}`} aria-hidden="true" />
      <span className={styles.label}>{m.input}</span>
      <span className={styles.caret} aria-hidden="true" />
      <span className={styles.value}>{formatTokens(group.input)}</span>
      {pct !== undefined && <span className={styles.pct}>{pct}%</span>}
    </summary>
    <p className={styles.cacheNote}>{cacheLabel(group)}</p>
  </details>;
}

/** One worker group: total on the summary, Vào/Ra/Tổng inside, closed by default. */
function WorkerGroup({ label, group }: { label: string; group: TokenGroup }) {
  const m = t.tokenMeter;
  return <details className={styles.group}>
    <summary className={styles.groupSummary}>
      <span className={`${styles.modelName} ${styles.groupName}`}>{label}</span>
      <span className={styles.modelTotal}>{formatCompact(group.total)}</span>
    </summary>
    <div className={styles.groupBody}>
      <InputRow group={group} />
      <div className={styles.row}>
        <i className={`${styles.dot} ${styles.dotOutput}`} aria-hidden="true" />
        <span className={styles.label}>{m.output}</span>
        <span className={styles.value}>{formatTokens(group.output)}</span>
      </div>
      <div className={styles.row}>
        <span className={styles.label}>{m.total}</span>
        <span className={styles.value}>{formatTokens(group.total)}</span>
      </div>
      <CostRow group={group} />
    </div>
  </details>;
}

function matchesProviderKind(messageProvider: string, providerKind: string): boolean {
  if (!messageProvider) return true;
  if (messageProvider.endsWith("_cli")) return false;
  if (providerKind === "openai_compat" || providerKind === "deepseek" || providerKind === "deepseek_agent") {
    return messageProvider === "openai_compat" || messageProvider === "deepseek" || messageProvider === "deepseek_agent";
  }
  return messageProvider === providerKind;
}

function matchesApiProviders(message: ChatMessage, providers: ProviderSummary[], selectedModel?: string): boolean {
  if (message.role !== "assistant") return false;
  const messageProvider = message.provider || "";
  if (messageProvider.endsWith("_cli")) return false;
  return providers.some(provider => {
    if (!matchesProviderKind(messageProvider, provider.kind)) return false;
    const knownModels = new Set(provider.models.filter(Boolean));
    if (selectedModel) knownModels.add(selectedModel);
    if (message.model && knownModels.size > 0) return knownModels.has(message.model);
    return Boolean(messageProvider);
  });
}

/** Compact two-color token ring (input/output ratio) + total count for API providers without CLI quota limits. */
export function ApiTokenMeter({ name, providers, selectedModel, workerCount }: { name?: string; providers: ProviderSummary[]; selectedModel?: string; workerCount?: number }) {
  const messages = useChatStore(s => s.messages);
  // Same query as the rest of the app, so this costs no extra request.
  const config = useQuery({ queryKey: ["config"], queryFn: ({ signal }) => configApi.get(signal) }).data;
  const prices = useMemo<PriceTable>(() => config?.model_prices ?? {}, [config]);
  const popup = useRef<HTMLDetailsElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function close(event: PointerEvent | KeyboardEvent) {
      if (!popup.current?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.preventDefault();
        popup.current.querySelector("summary")?.focus();
      } else if (event.target instanceof Node && popup.current.contains(event.target)) return;
      popup.current.open = false;
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  usePopupFit(popup, panel, setOpen);

  const scopedReplies = useMemo(() => chatTokenReplies(messages).filter(reply => {
    if (reply.providerId !== undefined) return providers.some(provider => provider.id === reply.providerId);
    const message = messages[reply.messageIndex];
    return Boolean(message && matchesApiProviders(message, providers, selectedModel));
  }), [messages, providers, selectedModel]);
  const usage = useMemo(() => tokenUsageFromReports(scopedReplies), [scopedReplies]);
  const lastReply = scopedReplies.at(-1);
  const lastPrice = lastReply ? prices[lastReply.model] : undefined;
  const totalGroup = useMemo(() => {
    const group = emptyGroup();
    for (const reply of scopedReplies) addReply(group, reply, prices);
    return group;
  }, [scopedReplies, prices]);
  const workerUsage = useMemo(() => {
    const groups = new Map<number, TokenGroup>();
    for (const reply of scopedReplies) {
      if (reply.providerId === undefined || reply.slot === undefined) continue;
      const group = groups.get(reply.slot) ?? emptyGroup();
      addReply(group, reply, prices);
      groups.set(reply.slot, group);
    }
    return groups;
  }, [scopedReplies, prices]);
  const unknownUsage = useMemo(() => {
    const group = emptyGroup();
    for (const reply of scopedReplies) {
      if (reply.slot !== undefined) continue;
      addReply(group, reply, prices);
    }
    return group;
  }, [scopedReplies, prices]);
  const workerSlots = useMemo(() => {
    const slots = new Set<number>();
    const configured = workerCount !== undefined && Number.isFinite(workerCount) ? Math.min(3, Math.max(0, Math.floor(workerCount))) : 0;
    for (let slot = 1; slot <= configured; slot += 1) slots.add(slot);
    for (const slot of workerUsage.keys()) slots.add(slot);
    return [...slots].sort((a, b) => a - b);
  }, [workerCount, workerUsage]);

  const hasUsage = usage.total > 0;
  const isDeepSeek = providers.some(provider =>
    provider.id === "deploy-deepseek" || provider.kind === "deepseek" || provider.kind === "deepseek_agent"
    || providerDisplayLabel(provider.name) === "DeepSeek"
  );
  const inputPct = hasUsage ? (usage.input / usage.total) * 100 : 0;
  const outputPct = hasUsage ? 100 - inputPct : 0;
  const roundedInputPct = Math.round(inputPct);
  const roundedOutputPct = hasUsage ? 100 - roundedInputPct : 0;

  const meter = t.tokenMeter;
  const compactTotal = hasUsage ? formatCompact(usage.total) : "0";
  const tooltipTitle = name ? `${meter.title} · ${name}` : meter.title;
  const tooltipBody = useMemo(() => {
    if (!hasUsage) return t.tokenDashboard.empty;
    const totalLine = meter.summary(formatTokens(usage.total), formatTokens(usage.input), formatTokens(usage.output));
    if (!isDeepSeek) return totalLine;
    const lines = [totalLine];
    const cost = costText(totalGroup);
    if (cost) {
      lines.push(`${meter.cost} ${cost}`);
      if (totalGroup.unpriced > 0) lines.push(meter.costUnpriced(totalGroup.unpriced));
    } else {
      lines.push(`${meter.cost} ${meter.costNoPrice}`);
    }
    if (totalGroup.priced > 0 && totalGroup.unknownCache > 0) lines.push(meter.costNoCache);
    return lines.join("\n");
  }, [hasUsage, isDeepSeek, usage, totalGroup, meter]);
  const summaryLabel = `${tooltipTitle}: ${tooltipBody}`;

  return <details ref={popup} className={styles.meter} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary aria-label={summaryLabel} title={open ? undefined : tooltipBody} data-tooltip-title={open ? undefined : tooltipTitle} data-tooltip-disabled={open && isDeepSeek ? "true" : undefined}>
      <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true" className={styles.ring}>
        <circle cx="12" cy="12" r="9" className={styles.track} />
        {inputPct > 0 && <circle cx="12" cy="12" r="9" pathLength="100"
          strokeDasharray={`${inputPct} ${100 - inputPct}`} strokeDashoffset="0" className={styles.inputArc} />}
        {outputPct > 0 && <circle cx="12" cy="12" r="9" pathLength="100"
          strokeDasharray={`${outputPct} ${100 - outputPct}`} strokeDashoffset={-inputPct} className={styles.outputArc} />}
      </svg>
      <span className={styles.count}>{compactTotal}</span>
    </summary>
    <div ref={panel} data-glass="overlay" className={styles.panel} role="region" aria-label={tooltipTitle}>
      <div className={styles.head}>
        <p className={styles.title}>{meter.title}</p>
        {name && <span className={styles.meta}>{name}</span>}
      </div>
      {!hasUsage ? <p className={styles.note}>{meter.empty}</p> : <>
        <div className={styles.totalRow}>
          <span className={styles.totalValue}>{formatTokens(usage.total)}</span>
          <span className={styles.meta}>{meter.replies(usage.reports)}</span>
        </div>
        <div className={styles.bar} aria-hidden="true">
          {inputPct > 0 && <span className={styles.barInput} style={{ width: `${inputPct}%` }} />}
          {outputPct > 0 && <span className={styles.barOutput} style={{ width: `${outputPct}%` }} />}
        </div>
        <div className={styles.breakdown}>
          <InputRow group={totalGroup} pct={roundedInputPct} />
          <div className={styles.row}>
            <i className={`${styles.dot} ${styles.dotOutput}`} aria-hidden="true" />
            <span className={styles.label}>{meter.output}</span>
            <span className={styles.value}>{formatTokens(usage.output)}</span>
            <span className={styles.pct}>{roundedOutputPct}%</span>
          </div>
          <CostRow group={totalGroup} />
        </div>
        {totalGroup.priced > 0 && <CostNotes group={totalGroup} />}
        {lastReply && <div className={styles.section}>
          <p className={styles.sectionTitle}>{lastReply.slot !== undefined ? `${meter.lastReply} · ${meter.worker(lastReply.slot)}` : meter.lastReply}</p>
          <div className={styles.modelRow}>
            <span className={styles.label}>{`${meter.input} ${formatTokens(lastReply.input)} · ${meter.output} ${formatTokens(lastReply.output)}${lastPrice ? ` · ≈ ${formatUsd(reportCost(lastPrice, lastReply))}` : ""}`}</span>
            <span className={styles.modelTotal}>{formatCompact(lastReply.total)}</span>
          </div>
        </div>}
      </>}
      {workerSlots.length > 0 && <div className={styles.section}>
        <p className={styles.sectionTitle}>{meter.workers}</p>
        <div className={styles.groups}>
          {workerSlots.map(slot => {
            const worker = workerUsage.get(slot);
            return worker
              ? <WorkerGroup key={slot} label={meter.worker(slot)} group={worker} />
              : <div key={slot} className={styles.modelRow}>
                <span className={styles.modelName}>{meter.worker(slot)}</span>
                <span className={styles.modelEmpty}>{meter.workerEmpty}</span>
              </div>;
          })}
          {unknownUsage.reports > 0 && <WorkerGroup label={meter.workerUnknown} group={unknownUsage} />}
        </div>
      </div>}
      {hasUsage && usage.models.length > 1 && <div className={styles.section}>
        <p className={styles.sectionTitle}>{meter.byModel}</p>
        <ul className={styles.modelList}>
          {usage.models.map(row => {
            const label = row.model ? shortModelName(row.model) : t.tokenDashboard.unknownModel;
            return <li key={row.model || "unknown"} className={styles.modelRow}>
              <span className={styles.modelName} title={row.model || label}>{label}</span>
              <span className={styles.modelTotal}>{formatCompact(row.total)}</span>
            </li>;
          })}
        </ul>
      </div>}
    </div>
  </details>;
}

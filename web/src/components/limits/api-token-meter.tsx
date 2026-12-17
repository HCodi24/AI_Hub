import { useEffect, useMemo, useRef, useState } from "react";
import { useChatStore } from "@/components/features/chat/chat-store";
import { chatTokenReplies, chatTokenUsage, formatCompact, formatTokens } from "@/lib/chat-token-usage";
import { shortModelName } from "@/lib/model-display-label";
import { usePopupFit } from "@/lib/use-popup-fit";
import type { ChatMessage } from "@/schema/chat.schema";
import type { ProviderSummary } from "@/schema/config.schema";
import { chatText as t } from "@/text/chat";
import styles from "./api-token-meter.module.css";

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
  if (message.provider.endsWith("_cli")) return false;
  return providers.some(provider => {
    if (!matchesProviderKind(message.provider, provider.kind)) return false;
    const knownModels = new Set(provider.models.filter(Boolean));
    if (selectedModel) knownModels.add(selectedModel);
    if (message.model && knownModels.size > 0) return knownModels.has(message.model);
    return Boolean(message.provider);
  });
}

/** Compact two-color token ring (input/output ratio) + total count for API providers without CLI quota limits. */
export function ApiTokenMeter({ name, providers, selectedModel }: { name?: string; providers: ProviderSummary[]; selectedModel?: string }) {
  const messages = useChatStore(s => s.messages);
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

  const scopedMessages = useMemo(
    () => messages.filter(message => matchesApiProviders(message, providers, selectedModel)),
    [messages, providers, selectedModel],
  );
  const usage = useMemo(() => chatTokenUsage(scopedMessages), [scopedMessages]);
  const lastReply = useMemo(() => chatTokenReplies(scopedMessages).at(-1), [scopedMessages]);

  const hasUsage = usage.total > 0;
  const inputPct = hasUsage ? (usage.input / usage.total) * 100 : 0;
  const outputPct = hasUsage ? 100 - inputPct : 0;
  const roundedInputPct = Math.round(inputPct);
  const roundedOutputPct = hasUsage ? 100 - roundedInputPct : 0;

  const meter = t.tokenMeter;
  const compactTotal = hasUsage ? formatCompact(usage.total) : "0";
  const tooltipTitle = name ? `${meter.title} · ${name}` : meter.title;
  const tooltipBody = hasUsage
    ? meter.summary(formatTokens(usage.total), formatTokens(usage.input), formatTokens(usage.output))
    : t.tokenDashboard.empty;
  const summaryLabel = `${tooltipTitle}: ${tooltipBody}`;

  return <details ref={popup} className={styles.meter} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary aria-label={summaryLabel} title={open ? undefined : tooltipBody} data-tooltip-title={open ? undefined : tooltipTitle}>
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
          <div className={styles.row}>
            <i className={`${styles.dot} ${styles.dotInput}`} aria-hidden="true" />
            <span className={styles.label}>{meter.input}</span>
            <span className={styles.value}>{formatTokens(usage.input)}</span>
            <span className={styles.pct}>{roundedInputPct}%</span>
          </div>
          <div className={styles.row}>
            <i className={`${styles.dot} ${styles.dotOutput}`} aria-hidden="true" />
            <span className={styles.label}>{meter.output}</span>
            <span className={styles.value}>{formatTokens(usage.output)}</span>
            <span className={styles.pct}>{roundedOutputPct}%</span>
          </div>
        </div>
        {lastReply && <div className={styles.section}>
          <p className={styles.sectionTitle}>{meter.lastReply}</p>
          <div className={styles.modelRow}>
            <span className={styles.label}>{`${meter.input} ${formatTokens(lastReply.input)} · ${meter.output} ${formatTokens(lastReply.output)}`}</span>
            <span className={styles.modelTotal}>{formatCompact(lastReply.total)}</span>
          </div>
        </div>}
        {usage.models.length > 1 && <div className={styles.section}>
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
      </>}
    </div>
  </details>;
}

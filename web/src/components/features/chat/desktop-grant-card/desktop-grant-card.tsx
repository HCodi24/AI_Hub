import { Card } from "@/components/surface/surface";
import { Input } from "@/components/input/input";
import { useEffect, useId, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { desktopApi } from "@/apis/desktop.api";
import { Button } from "@/components/button/button";
import { formatTokens } from "@/lib/chat-token-usage";
import { ApiError } from "@/lib/http";
import type { DesktopGrant, DesktopScope, DesktopStatus, DesktopUsage } from "@/schema/desktop.schema";
import { chatText } from "@/text/chat";
import { desktopText } from "@/text/desktop";
import { useCardStore } from "../card-store";
import { useChatStore } from "../chat-store";
import type { SendReply } from "../question/quick-replies";
import type { DesktopGrantParseResult } from "./parse-desktop-grant";
import styles from "./desktop-grant-card.module.css";

const DESKTOP_STATUS_KEY = ["desktop", "status"] as const;
const POLL_INTERVAL_MS = 3_000;

type ScopeChoice = "apps" | "desktop";
type DecisionRecord =
  | { kind: "granted"; choice: ScopeChoice; grant: DesktopGrant }
  | { kind: "denied"; choice: ScopeChoice }
  | { kind: "revoked"; choice: ScopeChoice };

/** Keeps in-session decisions and prevents duplicate follow-ups across Virtuoso remounts. */
const sessionDecisions = new Map<string, DecisionRecord>();
const sentFollowUps = new Set<string>();

function inferDecisionFromHistory(followUpText: string | undefined, defaultChoice: ScopeChoice): DecisionRecord | null {
  if (!followUpText) return null;
  const trimmed = followUpText.trim();
  if (trimmed === desktopText.followUp.denied) {
    return { kind: "denied", choice: defaultChoice };
  }
  const grantedPrefix = desktopText.followUp.granted("").split(":")[0];
  if (grantedPrefix && trimmed.startsWith(`${grantedPrefix}:`)) {
    const choice: ScopeChoice = trimmed.includes(desktopText.scopeDesktop) ? "desktop" : defaultChoice;
    return {
      kind: "granted",
      choice,
      grant: {
        scope: choice === "desktop" ? { kind: "desktop" } : { kind: "apps", apps: [] },
        granted_at_unix: 0,
        expires_at_unix: 0,
      },
    };
  }
  return null;
}

function formatRemaining(expiresAtUnix: number, nowUnix: number): string {
  const remaining = Math.max(0, expiresAtUnix - nowUnix);
  if (remaining >= 60) {
    return desktopText.remainingMinutes(Math.ceil(remaining / 60));
  }
  return desktopText.remainingSeconds(remaining);
}

/** Rough tokens from characters: good enough to compare one test run with the next. */
const tokens = (chars: number) => formatTokens(Math.ceil(chars / 4));

function UsagePanel({ usage }: { usage: DesktopUsage }) {
  const rows = Object.entries(usage.commands).sort(([, a], [, b]) => b.chars - a.chars);
  const calls = rows.reduce((sum, [, row]) => sum + row.calls, 0);
  return (
    <details className={styles.usage}>
      <summary>{desktopText.usage.summary(tokens(usage.chars), calls)}</summary>
      <table className={styles.usageTable}>
        <thead>
          <tr>
            <th scope="col">{desktopText.usage.command}</th>
            <th scope="col">{desktopText.usage.calls}</th>
            <th scope="col">{desktopText.usage.tokens}</th>
            <th scope="col">{desktopText.usage.max}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([name, row]) => (
            <tr key={name}>
              <th scope="row">{name}</th>
              <td>{row.calls}</td>
              <td>{tokens(row.chars)}</td>
              <td>{tokens(row.max_chars)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>{desktopText.usage.resent(tokens(usage.resent_chars))}</p>
      <p>{desktopText.usage.note}</p>
    </details>
  );
}

function scopeDisplayLabel(scope: DesktopScope): string {
  return scope.kind === "apps" ? desktopText.scopeApps(scope.apps.join(", ")) : desktopText.scopeDesktop;
}

export function DesktopGrantCard({
  cardKey,
  parsed,
  send,
  active,
  chatId,
  followUpText,
}: {
  cardKey: string;
  parsed: Exclude<DesktopGrantParseResult, { kind: "none" }>;
  send: SendReply;
  active: boolean;
  chatId: string;
  followUpText?: string;
}) {
  const formId = useId();
  const rootRef = useRef<HTMLDivElement>(null);
  const submittingRef = useRef(false);
  const queryClient = useQueryClient();

  const apps = parsed.kind === "valid" ? parsed.request.apps : [];
  const hasApps = apps.length > 0;
  const defaultChoice: ScopeChoice = hasApps ? "apps" : "desktop";

  const initialDecision = sessionDecisions.get(cardKey) ?? (!active ? inferDecisionFromHistory(followUpText, defaultChoice) : null);
  const [decision, setDecision] = useState<DecisionRecord | null>(initialDecision);
  const [choice, setChoice] = useState<ScopeChoice>(initialDecision?.choice ?? defaultChoice);
  const [busyAction, setBusyAction] = useState<"allow" | "revoke" | "stop" | "resume" | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [isVisible, setIsVisible] = useState(true);
  const [nowUnix, setNowUnix] = useState(() => Math.floor(Date.now() / 1000));

  const streaming = useChatStore(s => s.streaming);
  const running = useCardStore(s => s.running);

  useEffect(() => {
    const node = rootRef.current;
    if (!node || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      entries => {
        const entry = entries[0];
        if (entry) setIsVisible(entry.isIntersecting);
      },
      { threshold: 0.05 },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const isGrantedDecision = decision?.kind === "granted";

  const statusQuery = useQuery<DesktopStatus>({
    queryKey: DESKTOP_STATUS_KEY,
    queryFn: ({ signal }) => desktopApi.status(signal),
    enabled: parsed.kind === "valid" && (active || isGrantedDecision),
    retry: false,
    refetchInterval: query => {
      if (!isVisible || !isGrantedDecision) return false;
      const data = query.state.data;
      if (data && data.grant === null) return false;
      return POLL_INTERVAL_MS;
    },
  });

  const liveGrant = statusQuery.data?.grant ?? (decision?.kind === "granted" && decision.grant.expires_at_unix > 0 ? decision.grant : null);
  const grantRemainingSecs = liveGrant ? Math.max(0, liveGrant.expires_at_unix - nowUnix) : 0;
  const isGrantActive = isGrantedDecision && liveGrant !== null && grantRemainingSecs > 0 && statusQuery.data?.grant !== null;
  const isStopped = Boolean(statusQuery.data?.stopped);

  useEffect(() => {
    if (!isVisible || !isGrantActive) return;
    const timer = window.setInterval(() => {
      setNowUnix(Math.floor(Date.now() / 1000));
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [isVisible, isGrantActive]);

  if (parsed.kind === "invalid") {
    return (
      <Card ref={rootRef} data-glass="card" className={styles.card} role="region" aria-label={desktopText.title}>
        <header className={styles.header}>
          <p className={styles.title}>{desktopText.title}</p>
        </header>
        <p className={`${styles.statusLine} ${styles.statusError}`} role="alert">
          {desktopText.states.error(chatText.invalidData)}
        </p>
      </Card>
    );
  }

  const unsupportedPlatform =
    (statusQuery.data !== undefined && statusQuery.data.platform !== "windows") ||
    (statusQuery.isError && statusQuery.error instanceof ApiError && statusQuery.error.status === 404);
  const statusErrorMessage =
    !unsupportedPlatform && statusQuery.isError
      ? statusQuery.error instanceof Error
        ? statusQuery.error.message
        : chatText.requestError
      : null;

  const isDecided = decision !== null || !active;
  const canInteract = active && !isDecided && !streaming && !running && busyAction === null;
  const canAllow = canInteract && !unsupportedPlatform && !statusErrorMessage;

  async function sendFollowUpOnce(message: string) {
    if (sentFollowUps.has(cardKey)) return;
    const state = useChatStore.getState();
    if (state.id !== chatId) return;
    sentFollowUps.add(cardKey);
    await send(message, true);
  }

  async function handleAllow() {
    if (!canAllow || submittingRef.current) return;
    submittingRef.current = true;
    setBusyAction("allow");
    setActionError(null);
    const scope: DesktopScope =
      choice === "apps" && hasApps ? { kind: "apps", apps } : { kind: "desktop" };
    try {
      const granted = await desktopApi.grant(scope);
      const record: DecisionRecord = { kind: "granted", choice, grant: granted };
      sessionDecisions.set(cardKey, record);
      setDecision(record);
      setNowUnix(Math.floor(Date.now() / 1000));
      queryClient.setQueryData<DesktopStatus>(DESKTOP_STATUS_KEY, {
        platform: "windows",
        grant: granted,
        stopped: false,
      });
      await sendFollowUpOnce(desktopText.followUp.granted(scopeDisplayLabel(granted.scope)));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : chatText.requestError);
    } finally {
      submittingRef.current = false;
      setBusyAction(null);
    }
  }

  async function handleDeny() {
    if (!canInteract || submittingRef.current) return;
    submittingRef.current = true;
    setActionError(null);
    const record: DecisionRecord = { kind: "denied", choice };
    sessionDecisions.set(cardKey, record);
    setDecision(record);
    try {
      await sendFollowUpOnce(desktopText.followUp.denied);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : chatText.requestError);
    } finally {
      submittingRef.current = false;
    }
  }

  async function handleRevoke() {
    if (busyAction !== null) return;
    setBusyAction("revoke");
    setActionError(null);
    try {
      await desktopApi.revoke();
      const record: DecisionRecord = { kind: "revoked", choice };
      sessionDecisions.set(cardKey, record);
      setDecision(record);
      queryClient.setQueryData<DesktopStatus>(DESKTOP_STATUS_KEY, prev => ({
        platform: prev?.platform ?? "windows",
        grant: null,
        stopped: prev?.stopped ?? false,
      }));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : chatText.requestError);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleStop() {
    if (busyAction !== null) return;
    setBusyAction("stop");
    setActionError(null);
    try {
      await desktopApi.stop();
      queryClient.setQueryData<DesktopStatus>(DESKTOP_STATUS_KEY, prev => ({
        platform: prev?.platform ?? "windows",
        grant: prev?.grant ?? liveGrant,
        stopped: true,
      }));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : chatText.requestError);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleResume() {
    if (busyAction !== null) return;
    setBusyAction("resume");
    setActionError(null);
    try {
      await desktopApi.resume();
      queryClient.setQueryData<DesktopStatus>(DESKTOP_STATUS_KEY, prev => ({
        platform: prev?.platform ?? "windows",
        grant: prev?.grant ?? liveGrant,
        stopped: false,
      }));
    } catch (error) {
      setActionError(error instanceof Error ? error.message : chatText.requestError);
    } finally {
      setBusyAction(null);
    }
  }

  let statusMessage: string;
  let statusTone: "muted" | "allowed" | "warning" | "error" = "muted";

  if (unsupportedPlatform) {
    statusMessage = desktopText.states.unsupportedPlatform;
    statusTone = "error";
  } else if (actionError) {
    statusMessage = desktopText.states.error(actionError);
    statusTone = "error";
  } else if (statusErrorMessage) {
    statusMessage = desktopText.states.error(statusErrorMessage);
    statusTone = "error";
  } else if (busyAction === "allow") {
    statusMessage = desktopText.states.allowing;
  } else if (busyAction === "revoke") {
    statusMessage = desktopText.states.revoking;
  } else if (busyAction === "stop") {
    statusMessage = desktopText.states.stopping;
  } else if (decision?.kind === "denied") {
    statusMessage = desktopText.states.denied;
  } else if (decision?.kind === "revoked") {
    statusMessage = desktopText.states.revoked;
  } else if (isGrantedDecision) {
    if (isGrantActive && liveGrant) {
      if (isStopped) {
        statusMessage = desktopText.states.stopped;
        statusTone = "warning";
      } else {
        statusMessage = desktopText.states.allowed(formatRemaining(liveGrant.expires_at_unix, nowUnix));
        statusTone = "allowed";
      }
    } else {
      statusMessage = desktopText.states.expired;
    }
  } else if (!active) {
    statusMessage = desktopText.states.expired;
  } else {
    statusMessage = desktopText.states.pending;
  }

  const statusClass =
    statusTone === "allowed"
      ? `${styles.statusLine} ${styles.statusAllowed}`
      : statusTone === "error"
        ? `${styles.statusLine} ${styles.statusError}`
        : statusTone === "warning"
          ? `${styles.statusLine} ${styles.statusWarning}`
          : styles.statusLine;

  return (
    <Card
      ref={rootRef}
      data-glass="card"
      className={styles.card}
      role="region"
      aria-label={desktopText.title}
      aria-busy={busyAction !== null}
    >
      <header className={styles.header}>
        <p className={styles.title}>{desktopText.title}</p>
        <p className={styles.reason}>
          <span className={styles.reasonLabel}>{desktopText.reasonLabel}: </span>
          {parsed.request.reason}
        </p>
      </header>

      <fieldset className={styles.scopeGroup} disabled={isDecided || busyAction !== null || unsupportedPlatform}>
        <legend>{desktopText.scopeLabel}</legend>
        {hasApps && (
          <label className={styles.option} data-selected={choice === "apps"}>
            <Input
              type="radio"
              name={`${formId}-scope`}
              checked={choice === "apps"}
              onChange={() => setChoice("apps")}
            />
            <span>{desktopText.scopeApps(apps.join(", "))}</span>
          </label>
        )}
        <label
          className={`${styles.option} ${styles.optionWarning}`}
          data-selected={choice === "desktop"}
        >
          <Input
            type="radio"
            name={`${formId}-scope`}
            checked={choice === "desktop"}
            onChange={() => setChoice("desktop")}
          />
          <span className={styles.warningOptionText}>{desktopText.scopeDesktop}</span>
        </label>
      </fieldset>

      <p className={styles.warningBanner}>{desktopText.warning}</p>

      <p className={statusClass} role="status">
        {statusMessage}
      </p>

      {isGrantedDecision && statusQuery.data?.usage && (
        <UsagePanel usage={statusQuery.data.usage} />
      )}

      {!isDecided && (
        <div className={styles.actions}>
          <Button variant="primary" disabled={!canAllow} onClick={() => void handleAllow()}>
            {desktopText.buttons.allow}
          </Button>
          <Button variant="secondary" disabled={!canInteract} onClick={() => void handleDeny()}>
            {desktopText.buttons.deny}
          </Button>
        </div>
      )}

      {isGrantActive && (
        <div className={styles.actions}>
          {isStopped ? (
            <Button variant="primary" disabled={busyAction !== null} onClick={() => void handleResume()}>
              {desktopText.buttons.resume}
            </Button>
          ) : (
            <Button variant="danger" disabled={busyAction !== null} onClick={() => void handleStop()}>
              {desktopText.buttons.emergencyStop}
            </Button>
          )}
          <Button variant="secondary" disabled={busyAction !== null} onClick={() => void handleRevoke()}>
            {desktopText.buttons.revoke}
          </Button>
        </div>
      )}
    </Card>
  );
}

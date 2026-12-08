import { CheckCircle2, ChevronRight, HelpCircle, XCircle } from "lucide-react";
import { Button } from "@/components/button/button";
import type { ChatMessage } from "@/schema/chat.schema";
import { chatText } from "@/text/chat";
import styles from "./check-board.module.css";

/** The project checks of one reply: which passed or failed, their output, and a button that asks for a fix. */
export function CheckBoard({ result, onFix }: { result: NonNullable<ChatMessage["checks"]>; onFix?: (text: string) => void }) {
  const failed = result.checks.filter(check => !check.ok);
  const Icon = failed.length ? XCircle : result.unverified ? HelpCircle : CheckCircle2;
  const verdict = failed.length ? chatText.checksFailed : result.unverified ? chatText.checksUnverified : chatText.checksPassed;
  return <section className={styles.board} aria-label={chatText.checksTitle} data-failed={failed.length > 0 || undefined}>
    <p className={styles.head}><Icon size={16} aria-hidden="true" /><strong>{chatText.checksTitle}: {verdict}</strong></p>
    {result.checks.map((check, index) => <details key={index} className={styles.check} data-failed={!check.ok || undefined}>
      <summary><ChevronRight size={14} aria-hidden="true" />{check.name} · {check.ok ? chatText.checksPassed : chatText.checksFailed}</summary>
      <pre>{check.detail}</pre>
    </details>)}
    {failed.length > 0 && onFix && <Button size="sm" onClick={() => onFix(chatText.fixChecksPrompt(failed.map(check => `${check.name}:\n${check.detail.slice(-2000)}`).join("\n\n")))}>{chatText.fixChecks}</Button>}
  </section>;
}

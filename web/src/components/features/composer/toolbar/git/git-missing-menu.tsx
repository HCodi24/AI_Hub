import { useEffect, useRef } from "react";
import { AlertTriangle, ExternalLink, RefreshCw } from "lucide-react";
import { Button } from "@/components/button/button";
import { notify } from "@/components/toast/toast";
import { usePopupFit } from "@/lib/use-popup-fit";
import { chatText } from "@/text/chat";
import { GitBranchIcon } from "./git-icons";
import styles from "./git-branch-menu.module.css";
import viewStyles from "./git-branch-views.module.css";

export function GitMissingMenu({ onRecheck, rechecking }: {
  onRecheck: () => Promise<boolean>;
  rechecking: boolean;
}) {
  const popup = useRef<HTMLDetailsElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const copy = chatText.gitBranch.missingGit;

  usePopupFit(popup, stage, undefined, "start");

  useEffect(() => {
    function close(event: PointerEvent | KeyboardEvent) {
      const details = popup.current;
      if (!details?.open) return;
      if (event instanceof KeyboardEvent) {
        if (event.key !== "Escape") return;
        event.preventDefault();
        details.open = false;
        details.querySelector("summary")?.focus();
      } else if (event.target instanceof Node && details.contains(event.target)) return;
      else details.open = false;
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, []);

  async function handleRecheck() {
    if (rechecking) return;
    const stillMissing = await onRecheck();
    if (stillMissing) notify(copy.stillMissing);
  }

  return <details ref={popup} className={styles.picker}>
    <summary className={styles.missingTrigger} title={copy.triggerTooltip} aria-label={copy.triggerTooltip}>
      <span className={styles.iconWrap} data-missing="true">
        <GitBranchIcon size={16} />
      </span>
      <span className={styles.label}>{copy.triggerLabel}</span>
    </summary>
    <div ref={stage} className={styles.panelStage}>
      <div className={styles.panel} data-glass="overlay" role="dialog" aria-label={copy.title}>
        <div className={styles.missingHeader}>
          <AlertTriangle size={15} className={styles.missingWarnIcon} aria-hidden="true" />
          <strong>{copy.title}</strong>
        </div>
        <p className={styles.missingDesc}>{copy.description}</p>
        <div className={styles.divider} role="separator" />
        <a
          className={viewStyles.item}
          href="https://git-scm.com/downloads"
          target="_blank"
          rel="noopener noreferrer"
        >
          <ExternalLink size={14} aria-hidden="true" />
          <span className={viewStyles.itemLabel}>{copy.download}</span>
        </a>
        <Button variant="plain"
          type="button"
          className={viewStyles.item}
          disabled={rechecking}
          onClick={() => void handleRecheck()}
        >
          <RefreshCw size={14} className={rechecking ? styles.spin : undefined} aria-hidden="true" />
          <span className={viewStyles.itemLabel}>{rechecking ? copy.rechecking : copy.recheck}</span>
        </Button>
      </div>
    </div>
  </details>;
}

import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { devApi } from "@/apis/dev.api";
import { Button } from "@/components/button/button";
import { useCardStore } from "@/components/features/chat/card-store";
import { useChatStore } from "@/components/features/chat/chat-store";
import { notify } from "@/components/toast/toast";
import { canUpdate, recordManualUpdateCheck, updateApi, useUpdateStore } from "@/lib/desktop-update";
import { settingsText } from "@/text/settings";
import styles from "./settings.module.css";

const t = settingsText.update;
/** Shows the running version and offers updates in the desktop app. */
export function UpdateSection() {
  const status = useQuery({ queryKey: ["dev-status"], queryFn: ({ signal }) => devApi.status(signal) });
  const [checking, setChecking] = useState(false);
  const [checked, setChecked] = useState(false);
  const update = useUpdateStore(s => s.update);
  const installing = useUpdateStore(s => s.installing);
  // Installing stops the server and the Codex / Claude processes under it, so never while something is running.
  const streaming = useChatStore(s => s.streaming);
  const cardRunning = useCardStore(s => s.running !== null);
  const running = streaming || cardRunning;
  const check = async () => {
    setChecking(true);
    try {
      const found = await updateApi.check();
      useUpdateStore.getState().setUpdate(found);
      recordManualUpdateCheck(found);
      setChecked(true);
    } catch (error) {
      notify(`${t.error}: ${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setChecking(false);
    }
  };
  const install = () => { void useUpdateStore.getState().install(); };
  return <fieldset className={styles.group}><legend>{t.title}</legend>
    {status.data?.version && <p>{t.currentVersion(status.data.version)}</p>}
    {!canUpdate() ? <p>{t.desktopOnly}</p> : <>
      {checked && update === null && <p>{t.latest}</p>}
      {update && <p><strong>{t.available(update.version)}</strong>{update.notes && <><br />{t.notes}: {update.notes}</>}</p>}
      {update && running && <p role="status">{t.busy}</p>}
      {installing && <p role="status">{t.installing}</p>}
      <div className={styles.actions}>
        {update
          ? <Button type="button" variant="primary" disabled={checking || installing || running} onClick={install}>{t.install}</Button>
          : <Button type="button" disabled={checking || installing} onClick={check}>{checking ? t.checking : t.check}</Button>}
      </div></>}
  </fieldset>;
}

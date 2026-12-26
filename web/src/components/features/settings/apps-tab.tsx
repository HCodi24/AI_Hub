import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { settingsApi } from "@/apis/settings.api";
import { systemApi } from "@/apis/system.api";
import { Button } from "@/components/button/button";
import { Switch } from "@/components/button/switch";
import { notify } from "@/components/toast/toast";
import { settingsText as t } from "@/text/settings";
import { errorText, useSettingsConfig } from "./use-settings";
import styles from "./settings.module.css";

/** Desktop apps MutiS can work with: connecting one is adding its MCP server, without typing paths. */
export function AppsTab() {
  const { query: config, apply } = useSettingsConfig();
  const apps = useQuery({ queryKey: ["apps"], queryFn: ({ signal }) => settingsApi.apps(signal) });
  const [busy, setBusy] = useState(false);
  if (apps.error || config.error) return <p role="alert">{errorText(apps.error ?? config.error, t.error)}</p>;
  if (!apps.data || !config.data) return null;
  const servers = config.data.mcp_servers;
  async function connect(name: keyof typeof t.apps.list, on: boolean) {
    const found = apps.data?.find(app => app.name === name)?.server;
    // Switching on takes the entry the server says works here: the user's own, or the one found if theirs is gone.
    const next = servers.some(server => server.name === name)
      ? servers.map(server => server.name === name ? { ...(on && found ? found : server), enabled: on } : server)
      : found ? [...servers, found] : servers;
    setBusy(true);
    try { apply(await settingsApi.saveConfig({ mcp_servers: next })); notify(on ? t.apps.connected(name) : t.apps.disconnected(name)); }
    catch (error) { notify(errorText(error, t.error)); }
    finally { setBusy(false); }
  }
  return <section className={styles.group} aria-label={t.tabs.apps}>
    <p className={styles.note}>{t.apps.intro}</p>
    <ul className={styles.rows}>
      {apps.data.map(({ name, server }) => {
        const info = t.apps.list[name];
        const entry = servers.find(item => item.name === name);
        return <li key={name}>
          <span className={styles.rowText}><strong>{info.title}</strong><small>{info.about}</small>
            {!server && <small role="status">{t.apps.missing} <a href={info.download} target="_blank" rel="noreferrer">{t.apps.download}</a></small>}</span>
          {entry?.enabled && server && <Button size="sm" onClick={() => void (name === "soma" ? systemApi.openSoma() : systemApi.openSolidcraft()).catch(error => notify(errorText(error, t.error)))}>{t.apps.open}</Button>}
          <Switch checked={Boolean(entry?.enabled)} disabled={busy || (!server && !entry?.enabled)} aria-label={`${t.apps.connect} ${info.title}`}
            onChange={event => void connect(name, event.target.checked)} />
        </li>;
      })}
    </ul>
  </section>;
}

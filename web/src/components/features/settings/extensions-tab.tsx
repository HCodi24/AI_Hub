import { useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowUp, Download, ExternalLink, FolderSync, Link2, Play, Square, Trash2 } from "lucide-react";
import { extensionsApi } from "@/apis/extensions.api";
import { settingsApi } from "@/apis/settings.api";
import { Button } from "@/components/button/button";
import { Switch } from "@/components/button/switch";
import { Skeleton } from "@/components/skeleton/skeleton";
import { notify } from "@/components/toast/toast";
import type { Extension, ExtensionAction } from "@/schema/extensions.schema";
import { settingsText as t } from "@/text/settings";
import { errorText, useSettingsConfig } from "./use-settings";
import styles from "./settings.module.css";
import ext from "./extensions-tab.module.css";
/** Which actions make sense for the extension's current state (same rules as the legacy UI). */
function visible(card: Extension, action: ExtensionAction, folder: string) {
  if (action.id === "start") return card.installed && card.enabled === false;
  if (action.id === "stop") return card.installed && card.enabled === true;
  if (action.id === "install") return !card.installed;
  if (action.id === "upgrade") return card.installed && Boolean(card.update_version);
  if (action.id === "uninstall") return card.installed;
  if (action.id === "connect_codex") return card.installed && !card.codex;
  if (action.id === "connect_claude") return card.installed && !card.claude;
  if (action.id === "index_folder") return card.installed && Boolean(folder);
  return true;
}
const actionLabel = (card: Extension, action: ExtensionAction) =>
  action.id === "upgrade" && card.update_version ? t.extensions.upgradeTo(card.update_version) : action.label;
const text = (data: unknown) => typeof data === "string" ? data
  : typeof data === "object" && data && "message" in data ? String((data as { message: unknown }).message) : "";
function ActionIcon({ id }: { id: string }) {
  const props = { size: 14, strokeWidth: 1.75, "aria-hidden": true as const };
  switch (id) {
    case "index_folder": return <FolderSync {...props} />;
    case "upgrade": return <ArrowUp {...props} />;
    case "install": return <Download {...props} />;
    case "start": return <Play {...props} />;
    case "stop": return <Square {...props} />;
    case "connect_codex":
    case "connect_claude": return <Link2 {...props} />;
    case "uninstall": return <Trash2 {...props} />;
    default: return null;
  }
}
export function ExtensionsTab({ folder }: { folder: string }) {
  const client = useQueryClient();
  const list = useQuery({ queryKey: ["extensions", folder], queryFn: ({ signal }) => extensionsApi.list(folder, signal) });
  const [pending, setPending] = useState<{ card: Extension; action: ExtensionAction } | null>(null);
  const [running, setRunning] = useState(""); const [log, setLog] = useState("");
  const abort = useRef<AbortController | null>(null);
  const { query: config, apply } = useSettingsConfig();
  async function setCodegraph(enabled: boolean) {
    try { apply(await settingsApi.saveConfig({ codegraph_enabled: enabled })); notify(t.extensions.autoIndexSaved); }
    catch (error) { notify(errorText(error, t.error)); }
  }
  async function setDocsift(enabled: boolean) {
    const servers = (config.data?.mcp_servers ?? []).map(server => server.name === "docsift" ? { ...server, enabled } : server);
    try { apply(await settingsApi.saveConfig({ mcp_servers: servers })); notify(t.mcp.saved); await client.invalidateQueries({ queryKey: ["extensions"] }); }
    catch (error) { notify(errorText(error, t.error)); }
  }
  const command = (action: ExtensionAction) => `${action.command}${action.id === "index_folder" ? `  (cwd: ${folder})` : ""}`;
  async function run(card: Extension, action: ExtensionAction) {
    setPending(null); setRunning(card.id); setLog(current => `${current}\n> ${command(action)}\n`);
    abort.current = new AbortController();
    try {
      await extensionsApi.run(card.id, action.id, folder, abort.current.signal, (event, data) => {
        if (event === "log") setLog(current => `${current}${text(data)}\n`);
        if (event === "error") { const message = text(data) || t.extensions.failed; notify(message); setLog(current => `${current}${message}\n`); }
        if (event === "done" && typeof data === "object" && data && "ok" in data && data.ok) notify(t.extensions.done);
      });
    } catch (error) { const message = errorText(error, t.error); notify(message); setLog(current => `${current}${message}\n`); }
    finally {
      setRunning("");
      await client.invalidateQueries({ queryKey: ["extensions"] });
      if (card.id === "docsift" || card.id === "spacesift") {
        await Promise.all([
          client.invalidateQueries({ queryKey: ["settings-config"] }),
          client.invalidateQueries({ queryKey: ["config"] }),
        ]);
      }
    }
  }
  return <div className={ext.page}>
    {list.isPending && <Skeleton card />}{list.error && <p role="alert">{list.error.message}</p>}
    <div className={ext.cards}>
      {list.data?.map(card => {
        const actions = card.actions.filter(action => visible(card, action, folder));
        const primaryActions = actions.filter(action => action.id !== "uninstall");
        const dangerActions = actions.filter(action => action.id === "uninstall");
        const hasInlineActions = primaryActions.length > 0 || running === card.id;
        const hasSwitch = card.id === "codegraph" || (card.id === "docsift" && card.enabled != null);
        const hasHeadActions = Boolean(card.homepage) || dangerActions.length > 0;
        const hasMeta = (card.id === "codegraph" && card.installed) || Boolean(card.folder_indexed);
        return <article key={card.id} className={ext.card}>
          <div className={ext.body}>
            <div className={ext.head}>
              <div className={ext.titleGroup}>
                <h3>{card.name}</h3>
                <span className={ext.badge} data-on={card.installed}>{card.installed ? `${t.extensions.installed}${card.version ? ` · ${card.version}` : ""}` : t.extensions.notInstalled}</span>
                {(card.id === "docker" || card.id === "spacesift") && card.installed && <span className={ext.badge} data-on={card.enabled === true}>{card.enabled ? t.extensions.engineOn : t.extensions.engineOff}</span>}
              </div>
              {hasHeadActions && <div className={ext.headActions}>
                {card.homepage && <a className={ext.homepage} href={card.homepage} target="_blank" rel="noreferrer">{t.extensions.homepage} <ExternalLink size={14} aria-hidden="true" /></a>}
                {dangerActions.map(action =>
                  <Button key={action.id} variant="ghost" size="sm" className={ext.iconDanger} disabled={Boolean(running)}
                    aria-label={action.label} title={action.label}
                    onClick={() => setPending({ card, action })}><ActionIcon id={action.id} /></Button>)}
              </div>}
            </div>
            {card.description && <p className={ext.desc}>{card.description}</p>}
            {(hasMeta || hasInlineActions) && <div className={ext.metaRow}>
              {hasMeta && <div className={ext.meta}>
                {card.id === "codegraph" && card.installed && <span className={ext.badge} data-on={card.codex}>{t.extensions.codex}</span>}
                {card.id === "codegraph" && card.installed && <span className={ext.badge} data-on={card.claude}>{t.extensions.claude}</span>}
                {card.folder_indexed && <span className={ext.badge} data-on="true">{t.extensions.indexed}</span>}
              </div>}
              {hasInlineActions && <div className={ext.inlineActions} data-align-end={hasMeta || hasSwitch || undefined}>
                {primaryActions.map(action =>
                  <Button key={action.id} variant="secondary" size="sm" className={ext.actionBtn} disabled={Boolean(running)}
                    onClick={() => setPending({ card, action })}><ActionIcon id={action.id} /><span>{actionLabel(card, action)}</span></Button>)}
                {running === card.id && <Button variant="ghost" size="sm" className={ext.stopBtn} onClick={() => { abort.current?.abort(); void extensionsApi.stop(card.id).catch(() => undefined); }}><Square size={13} strokeWidth={1.75} aria-hidden="true" /><span>{t.extensions.stop}</span></Button>}
              </div>}
            </div>}
          </div>
          {card.id === "codegraph" && <label className={ext.switchRow}>
            <span className={ext.switchLabel}>{t.extensions.autoIndex}</span>
            <Switch checked={config.data?.codegraph_enabled ?? true} disabled={!config.data}
              onChange={event => void setCodegraph(event.target.checked)} />
          </label>}
          {card.id === "docsift" && card.enabled != null && <label className={ext.switchRow}>
            <span className={ext.switchLabel}>{t.extensions.docsiftUse}</span>
            <Switch checked={card.enabled} disabled={!config.data}
              onChange={event => void setDocsift(event.target.checked)} />
          </label>}
          {pending?.card.id === card.id && <div className={ext.confirmWrap}>
            <div className={styles.confirm} role="group">
              <p className={styles.pre}>{t.extensions.confirm(actionLabel(card, pending.action), command(pending.action), pending.action.modifies)}</p>
              <Button variant="primary" size="sm" onClick={() => void run(card, pending.action)}>{t.extensions.run}</Button>
              <Button size="sm" onClick={() => setPending(null)}>{t.cancel}</Button>
            </div>
          </div>}
        </article>;
      })}
    </div>
    {(running || log.trim()) && <section className={ext.logSection} aria-label={t.extensions.log}>
      <h3>{t.extensions.log}</h3>
      <pre className={`${styles.log} ${ext.logBox}`} aria-live="polite">{log.trim() || t.extensions.empty}</pre>
    </section>}
  </div>;
}

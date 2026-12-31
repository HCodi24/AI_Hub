import { Button } from "@/components/button/button";
import { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { configApi } from "@/apis/config.api";
import { companionReact } from "@/components/features/settings/pet/companion/companion-store";
import { settingsText as t } from "@/text/settings";
import type { ColorMode } from "./default-theme";
import styles from "./color-mode-cards.module.css";

function parseColorMode(value: unknown): ColorMode | undefined {
  if (value === "system" || value === "light" || value === "dark") return value;
  if (value === "glass") return "light";
  return undefined;
}

function applyColorMode(mode: ColorMode) {
  document.documentElement.dataset.theme = mode;
  try { localStorage.setItem("ai-hub-theme", mode); } catch { /* Keep in-memory preference. */ }
}

const MODES: readonly { id: ColorMode; label: string }[] = [
  { id: "system", label: t.appearance.modeSystem },
  { id: "light", label: t.appearance.modeLight },
  { id: "dark", label: t.appearance.modeDark },
];

function MiniWindow({ tone }: { tone: "light" | "dark" }) {
  return <span className={styles.miniWindow} data-tone={tone} aria-hidden="true">
    <span className={styles.miniSidebar}>
      <span className={styles.miniDot} />
      <span className={styles.miniBar} />
      <span className={styles.miniBarShort} />
    </span>
    <span className={styles.miniCanvas}>
      <span className={styles.miniLineWide} />
      <span className={styles.miniLineAccent} />
      <span className={styles.miniLineMid} />
      <span className={styles.miniComposer}>
        <span className={styles.miniSend} />
      </span>
    </span>
  </span>;
}

export function ColorModeCards() {
  const client = useQueryClient();
  const [mode, setMode] = useState<ColorMode>("dark");

  useEffect(() => {
    const root = document.documentElement;
    const syncFromDom = () => {
      const current = parseColorMode(root.dataset.theme);
      if (current) setMode(current);
    };
    syncFromDom();
    const observer = new MutationObserver(syncFromDom);
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  const { data } = useQuery({ queryKey: ["config"], queryFn: ({ signal }) => configApi.get(signal) });
  const saved = parseColorMode(data?.theme);
  useEffect(() => {
    if (saved) {
      setMode(saved);
      applyColorMode(saved);
    }
  }, [saved]);

  function select(next: ColorMode) {
    setMode(next);
    applyColorMode(next);
    companionReact("themeChanged");
    configApi.saveTheme(next).then(() => client.invalidateQueries({ queryKey: ["config"] })).catch(() => undefined);
  }

  return <div className={styles.grid} role="radiogroup" aria-label={t.appearance.colorMode}>
    {MODES.map(item => {
      const active = mode === item.id;
      return <Button variant="plain"
        key={item.id}
        type="button"
        role="radio"
        aria-checked={active}
        aria-label={item.label}
        title={item.label}
        className={styles.card}
        data-active={active || undefined}
        onClick={() => select(item.id)}
      >
        <span className={styles.preview}>
          {item.id === "system" ? <span className={styles.splitPreview}>
            <span className={styles.splitHalf} data-side="left"><MiniWindow tone="light" /></span>
            <span className={styles.splitHalf} data-side="right"><MiniWindow tone="dark" /></span>
          </span> : <MiniWindow tone={item.id} />}
        </span>
        <span className={styles.label}>{item.label}</span>
      </Button>;
    })}
  </div>;
}

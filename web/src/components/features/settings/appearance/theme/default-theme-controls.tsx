import { useEffect, useId, useState } from "react";
import { Check, ChevronDown, ChevronRight, Copy, Download, RotateCcw } from "lucide-react";
import { notify } from "@/components/toast/toast";
import { settingsText as t } from "@/text/settings";
import {
  CODE_FONT_OPTIONS,
  FONT_SIZE_OPTIONS,
  INITIAL_DEFAULT_THEME,
  THEME_PRESETS,
  UI_FONT_OPTIONS,
  getPreset,
  loadDefaultTheme,
  normalizeHex,
  parseImportedThemeJson,
  resolveEffectiveColorMode,
  resolvePalette,
  saveDefaultTheme,
  type ColorMode,
  type DefaultThemeConfig,
  type ResolvedColorMode,
} from "./default-theme";
import { AccentPicker } from "./accent-picker";
import styles from "./default-theme-controls.module.css";

function readDomColorMode(): ColorMode {
  const value = document.documentElement.dataset.theme;
  return value === "light" || value === "dark" || value === "system" ? value : "dark";
}

function ColorHexPill({
  id,
  label,
  value,
  onChange,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (hex: string) => void;
}) {
  const [draft, setDraft] = useState(value.toUpperCase());

  useEffect(() => {
    setDraft(value.toUpperCase());
  }, [value]);

  const commit = (raw: string) => {
    const normalized = normalizeHex(raw);
    if (normalized) {
      onChange(normalized);
      setDraft(normalized.toUpperCase());
    } else {
      setDraft(value.toUpperCase());
    }
  };

  return <div className={styles.colorPill}>
    <label className={styles.swatchWrap} title={label}>
      <span className={styles.swatchDot} style={{ background: value }} aria-hidden="true" />
      <input
        type="color"
        className={styles.nativeColor}
        aria-label={label}
        value={value}
        onChange={event => {
          const normalized = normalizeHex(event.target.value);
          if (normalized) onChange(normalized);
        }}
      />
    </label>
    <input
      id={id}
      type="text"
      className={styles.hexInput}
      value={draft}
      spellCheck={false}
      maxLength={7}
      aria-label={`${label} (Hex)`}
      onChange={event => {
        const next = event.target.value.toUpperCase();
        setDraft(next);
        const normalized = normalizeHex(next);
        if (normalized && next.replace(/^#/, "").length === 6) {
          onChange(normalized);
        }
      }}
      onBlur={() => commit(draft)}
      onKeyDown={event => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          setDraft(value.toUpperCase());
          event.currentTarget.blur();
        }
      }}
    />
  </div>;
}

export function DefaultThemeControls() {
  const [config, setConfig] = useState<DefaultThemeConfig>(() => loadDefaultTheme());
  const [effectiveMode, setEffectiveMode] = useState<ResolvedColorMode>("dark");
  const [copied, setCopied] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [importDraft, setImportDraft] = useState("");
  const [advancedOpen, setAdvancedOpen] = useState(false);

  const presetId = useId();
  const accentId = useId();
  const bgId = useId();
  const fgId = useId();
  const fontId = useId();
  const sizeId = useId();
  const codeFontId = useId();

  useEffect(() => {
    const sync = () => setEffectiveMode(resolveEffectiveColorMode(readDomColorMode()));
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
    const media = window.matchMedia("(prefers-color-scheme: light)");
    media.addEventListener("change", sync);
    return () => {
      observer.disconnect();
      media.removeEventListener("change", sync);
    };
  }, []);

  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const update = (next: DefaultThemeConfig) => {
    setConfig(next);
    saveDefaultTheme(next);
  };

  const palette = resolvePalette(config, effectiveMode);
  const presetDefaultAccent = getPreset(config.preset)[effectiveMode].accent;
  const a = t.appearance;

  async function copyTheme() {
    try {
      await navigator.clipboard.writeText(JSON.stringify(config, null, 2));
      setCopied(true);
      notify(a.themeCopied);
    } catch {
      notify(a.themeCopyFailed);
    }
  }

  function applyImport() {
    const parsed = parseImportedThemeJson(importDraft);
    if (!parsed) {
      notify(a.themeImportInvalid);
      return;
    }
    update(parsed);
    setImportDraft("");
    setImportOpen(false);
    notify(a.themeImported);
  }

  return <>
    <li className={styles.row}>
      <div className={styles.meta}>
        <label htmlFor={presetId} className={styles.title}>{a.preset}</label>
        <p className={styles.desc}>{a.presetDesc}</p>
      </div>
      <div className={styles.presetActions}>
        <button
          type="button"
          className={styles.iconAction}
          aria-label={a.importTheme}
          title={a.importTheme}
          aria-expanded={importOpen}
          onClick={() => setImportOpen(current => !current)}
        >
          <Download size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className={styles.iconAction}
          aria-label={a.copyTheme}
          title={a.copyTheme}
          onClick={() => void copyTheme()}
        >
          {copied ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
        </button>
        <div className={styles.selectPill}>
          <span className={styles.aaBadge} aria-hidden="true">Aa</span>
          <select
            id={presetId}
            className={styles.select}
            value={config.preset}
            onChange={event => {
              // Picking a preset resets per-mode manual background/foreground overrides to that preset.
              update({ ...config, preset: event.target.value, dark: {}, light: {} });
            }}
          >
            {THEME_PRESETS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select>
          <ChevronDown size={14} className={styles.chevron} aria-hidden="true" />
        </div>
      </div>
    </li>
    {importOpen && <li className={styles.importRow}>
      <textarea
        className={styles.importInput}
        rows={3}
        value={importDraft}
        placeholder={a.importThemePlaceholder}
        aria-label={a.importTheme}
        onChange={event => setImportDraft(event.target.value)}
      />
      <div className={styles.importButtons}>
        <button type="button" className={styles.smallBtn} onClick={() => { setImportOpen(false); setImportDraft(""); }}>{t.cancel}</button>
        <button type="button" className={styles.primarySmallBtn} onClick={applyImport}>{a.applyTheme}</button>
      </div>
    </li>}
    <li className={styles.row}>
      <div className={styles.meta}>
        <label htmlFor={accentId} className={styles.title}>{a.accent}</label>
        <p className={styles.desc}>{a.accentDesc}</p>
      </div>
      <AccentPicker
        id={accentId}
        value={config.accent}
        defaultColor={presetDefaultAccent}
        onChange={next => update({ ...config, accent: next })}
      />
    </li>
    <li className={styles.row}>
      <div className={styles.meta}>
        <label htmlFor={bgId} className={styles.title}>{a.customBackground}</label>
        <p className={styles.desc}>{a.customBackgroundDesc}</p>
      </div>
      <ColorHexPill
        id={bgId}
        label={a.customBackground}
        value={palette.background}
        onChange={hex => update({
          ...config,
          [effectiveMode]: { ...config[effectiveMode], background: hex },
        })}
      />
    </li>
    <li className={styles.row}>
      <div className={styles.meta}>
        <label htmlFor={fgId} className={styles.title}>{a.foreground}</label>
        <p className={styles.desc}>{a.foregroundDesc}</p>
      </div>
      <ColorHexPill
        id={fgId}
        label={a.foreground}
        value={palette.foreground}
        onChange={hex => update({
          ...config,
          [effectiveMode]: { ...config[effectiveMode], foreground: hex },
        })}
      />
    </li>
    <li className={styles.row}>
      <div className={styles.meta}>
        <label htmlFor={fontId} className={styles.title}>{a.font}</label>
        <p className={styles.desc}>{a.fontDesc}</p>
      </div>
      <div className={styles.selectPill}>
        <select
          id={fontId}
          className={styles.select}
          value={config.font}
          onChange={event => update({ ...config, font: event.target.value })}
        >
          {UI_FONT_OPTIONS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <ChevronDown size={14} className={styles.chevron} aria-hidden="true" />
      </div>
    </li>
    <li className={styles.advancedItem}>
      <button
        type="button"
        className={styles.advancedToggle}
        aria-expanded={advancedOpen}
        onClick={() => setAdvancedOpen(current => !current)}
      >
        <span>{a.advanced}</span>
        <ChevronRight size={15} className={styles.advancedArrow} data-open={advancedOpen || undefined} aria-hidden="true" />
      </button>
      {advancedOpen && <div className={styles.advancedPanel}>
        <div className={styles.subRow}>
          <div className={styles.meta}>
            <label htmlFor={sizeId} className={styles.title}>{a.fontSize}</label>
            <p className={styles.desc}>{a.fontSizeDesc}</p>
          </div>
          <div className={styles.selectPill}>
            <select
              id={sizeId}
              className={styles.select}
              value={config.fontSize}
              onChange={event => update({ ...config, fontSize: event.target.value as DefaultThemeConfig["fontSize"] })}
            >
              {FONT_SIZE_OPTIONS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            <ChevronDown size={14} className={styles.chevron} aria-hidden="true" />
          </div>
        </div>
        <div className={styles.subRow}>
          <div className={styles.meta}>
            <label htmlFor={codeFontId} className={styles.title}>{a.codeFont}</label>
            <p className={styles.desc}>{a.codeFontDesc}</p>
          </div>
          <div className={styles.selectPill}>
            <select
              id={codeFontId}
              className={styles.select}
              value={config.codeFont}
              onChange={event => update({ ...config, codeFont: event.target.value })}
            >
              {CODE_FONT_OPTIONS.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select>
            <ChevronDown size={14} className={styles.chevron} aria-hidden="true" />
          </div>
        </div>
        <div className={styles.subRow}>
          <div className={styles.meta}>
            <span className={styles.title}>{a.resetTheme}</span>
            <p className={styles.desc}>{a.resetThemeDesc}</p>
          </div>
          <button
            type="button"
            className={styles.resetBtn}
            onClick={() => {
              update(INITIAL_DEFAULT_THEME);
              notify(a.themeResetDone);
            }}
          >
            <RotateCcw size={14} aria-hidden="true" />
            <span>{a.resetThemeButton}</span>
          </button>
        </div>
      </div>}
    </li>
  </>;
}

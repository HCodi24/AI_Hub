import { z } from "zod";

export const DEFAULT_THEME_STORAGE_KEY = "ai-hub-default-theme";
export const DEFAULT_THEME_CSS_STORAGE_KEY = "ai-hub-default-theme-css";
export const DEFAULT_THEME_STYLE_ID = "mutis-default-theme";

export type ColorMode = "system" | "light" | "dark";
export type ResolvedColorMode = "light" | "dark";

export interface ThemePalette {
  background: string;
  foreground: string;
  accent: string;
  link?: string;
}

export interface ThemePreset {
  id: string;
  label: string;
  dark: ThemePalette;
  light: ThemePalette;
}

export const THEME_PRESETS: readonly ThemePreset[] = [
  {
    id: "default",
    label: "MutiS (Mặc định)",
    dark: { background: "#0a0a0a", foreground: "#f5f5f5", accent: "#22c55e" },
    light: { background: "#ffffff", foreground: "#000000", accent: "#000000", link: "#2563eb" },
  },
  {
    id: "chatgpt",
    label: "ChatGPT",
    dark: { background: "#181818", foreground: "#ffffff", accent: "#3b82f6" },
    light: { background: "#ffffff", foreground: "#0d0d0d", accent: "#10a37f" },
  },
  {
    id: "midnight",
    label: "Xanh đêm",
    dark: { background: "#0f172a", foreground: "#f8fafc", accent: "#22c55e" },
    light: { background: "#f8fafc", foreground: "#0f172a", accent: "#2563eb" },
  },
  {
    id: "paper",
    label: "Giấy ấm",
    dark: { background: "#191715", foreground: "#f3efe8", accent: "#f59e0b" },
    light: { background: "#faf7f2", foreground: "#1f1b16", accent: "#b45309" },
  },
  {
    id: "nord",
    label: "Nord",
    dark: { background: "#1e2430", foreground: "#eceff4", accent: "#88c0d0" },
    light: { background: "#f4f6fa", foreground: "#2e3440", accent: "#5e81ac" },
  },
  {
    id: "catppuccin",
    label: "Mocha",
    dark: { background: "#181825", foreground: "#cdd6f4", accent: "#cba6f7" },
    light: { background: "#eff1f5", foreground: "#4c4f69", accent: "#8839ef" },
  },
  {
    id: "tokyo",
    label: "Tokyo Night",
    dark: { background: "#13151f", foreground: "#c8d3f5", accent: "#7aa2f7" },
    light: { background: "#f5f6fa", foreground: "#1f2335", accent: "#3d59a1" },
  },
] as const;

export interface AccentOption {
  id: string;
  label: string;
  color: string | null;
}

export const ACCENT_OPTIONS: readonly AccentOption[] = [
  { id: "default", label: "Mặc định", color: null },
  { id: "#3b6fd8", label: "Xanh dương", color: "#3b6fd8" },
  { id: "#5ea658", label: "Xanh lá", color: "#5ea658" },
  { id: "#d4a243", label: "Vàng", color: "#d4a243" },
  { id: "#df78a8", label: "Hồng", color: "#df78a8" },
  { id: "#c86432", label: "Cam", color: "#c86432" },
  { id: "#7c4fd6", label: "Tím", color: "#7c4fd6" },
  { id: "#ffffff", label: "Trắng", color: "#ffffff" },
] as const;

export interface FontOption {
  id: string;
  label: string;
  stack: string;
}

export const UI_FONT_OPTIONS: readonly FontOption[] = [
  { id: "inter", label: "Inter (Mặc định)", stack: "'Inter Variable', Inter, ui-sans-serif, system-ui, sans-serif" },
  { id: "system", label: "Hệ thống", stack: "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif" },
  { id: "segoe", label: "Segoe UI", stack: "'Segoe UI', system-ui, sans-serif" },
  { id: "mono", label: "JetBrains Mono", stack: "'JetBrains Mono Variable', Consolas, ui-monospace, monospace" },
  { id: "serif", label: "Georgia (Serif)", stack: "Georgia, 'Times New Roman', serif" },
] as const;

export const CODE_FONT_OPTIONS: readonly FontOption[] = [
  { id: "jetbrains", label: "JetBrains Mono (Mặc định)", stack: "'JetBrains Mono Variable', Consolas, monospace" },
  { id: "cascadia", label: "Cascadia Code", stack: "'Cascadia Code', 'Cascadia Mono', Consolas, monospace" },
  { id: "consolas", label: "Consolas", stack: "Consolas, 'Courier New', monospace" },
  { id: "system-mono", label: "Mono hệ thống", stack: "ui-monospace, SFMono-Regular, Menlo, monospace" },
] as const;

export const FONT_SIZE_OPTIONS = [
  { id: "sm", label: "Nhỏ (14px)", value: "0.875rem" },
  { id: "md", label: "Mặc định (15px)", value: "0.9375rem" },
  { id: "lg", label: "Lớn (16px)", value: "1rem" },
] as const;

const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;

const ModeOverrideSchema = z.object({
  background: z.string().regex(HEX_COLOR).optional(),
  foreground: z.string().regex(HEX_COLOR).optional(),
});

export const DefaultThemeConfigSchema = z.object({
  preset: z.string().default("default"),
  accent: z.string().default("default"),
  font: z.string().default("inter"),
  codeFont: z.string().default("jetbrains"),
  fontSize: z.enum(["sm", "md", "lg"]).default("md"),
  dark: ModeOverrideSchema.default({}),
  light: ModeOverrideSchema.default({}),
});

export type DefaultThemeConfig = z.infer<typeof DefaultThemeConfigSchema>;

export const INITIAL_DEFAULT_THEME: DefaultThemeConfig = {
  preset: "default",
  accent: "default",
  font: "inter",
  codeFont: "jetbrains",
  fontSize: "md",
  dark: {},
  light: {},
};

export function normalizeHex(input: string): string | null {
  const cleaned = input.trim().replace(/^#*/, "");
  if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
    const expanded = cleaned.split("").map(c => c + c).join("");
    return `#${expanded.toLowerCase()}`;
  }
  if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
    return `#${cleaned.toLowerCase()}`;
  }
  return null;
}

export function getPreset(id: string): ThemePreset {
  return THEME_PRESETS.find(item => item.id === id) ?? THEME_PRESETS[0];
}

export function resolvePalette(config: DefaultThemeConfig, mode: ResolvedColorMode): ThemePalette {
  const preset = getPreset(config.preset);
  const base = preset[mode];
  const overrides = config[mode];
  const customAccent = config.accent !== "default" ? normalizeHex(config.accent) : null;
  return {
    background: overrides.background ?? base.background,
    foreground: overrides.foreground ?? base.foreground,
    accent: customAccent ?? base.accent,
    link: customAccent ?? base.link ?? base.accent,
  };
}

function relativeLuminance(hex: string): number {
  const value = normalizeHex(hex);
  if (!value) return 0;
  const r = parseInt(value.slice(1, 3), 16) / 255;
  const g = parseInt(value.slice(3, 5), 16) / 255;
  const b = parseInt(value.slice(5, 7), 16) / 255;
  const lin = (c: number) => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrastingInk(hex: string): string {
  return relativeLuminance(hex) > 0.34 ? "#0a0a0a" : "#ffffff";
}

function isCustomConfig(config: DefaultThemeConfig): boolean {
  return config.preset !== "default"
    || config.accent !== "default"
    || config.font !== "inter"
    || config.codeFont !== "jetbrains"
    || config.fontSize !== "md"
    || Boolean(config.dark.background)
    || Boolean(config.dark.foreground)
    || Boolean(config.light.background)
    || Boolean(config.light.foreground);
}

function buildModeVars(palette: ThemePalette, mode: ResolvedColorMode): string {
  const { background: bg, foreground: fg } = palette;
  // Keep white/very-light accent legible on light backgrounds and black/very-dark accent legible on dark backgrounds.
  const accent = mode === "light" && relativeLuminance(palette.accent) > 0.85 && relativeLuminance(bg) > 0.8
    ? "#181818"
    : mode === "dark" && relativeLuminance(palette.accent) < 0.05 && relativeLuminance(bg) < 0.15
      ? "#f5f5f5"
      : palette.accent;
  const rawLink = palette.link ?? palette.accent;
  const link = mode === "light" && relativeLuminance(rawLink) > 0.85 && relativeLuminance(bg) > 0.8
    ? "#181818"
    : mode === "dark" && relativeLuminance(rawLink) < 0.05 && relativeLuminance(bg) < 0.15
      ? "#f5f5f5"
      : rawLink;
  const onAccent = contrastingInk(accent);
  if (mode === "dark") {
    return [
      `--color-background:${bg}`,
      `--color-foreground:${fg}`,
      `--color-card:color-mix(in srgb,${bg} 93%,${fg})`,
      `--color-card-foreground:${fg}`,
      `--color-surface-raised:color-mix(in srgb,${bg} 88%,${fg})`,
      `--color-muted:color-mix(in srgb,${bg} 84%,${fg})`,
      `--color-muted-foreground:color-mix(in srgb,${fg} 64%,${bg})`,
      `--color-code:color-mix(in srgb,${bg} 95%,${fg})`,
      `--color-border:color-mix(in srgb,${fg} 14%,transparent)`,
      `--color-primary:color-mix(in srgb,${bg} 80%,${fg})`,
      `--segmented-thumb:color-mix(in srgb,${bg} 78%,${fg})`,
      `--color-accent:${accent}`,
      `--color-on-accent:${onAccent}`,
      `--color-link:${link}`,
      `--color-focus:${accent}`,
      `--color-ring:${accent}`,
      `--color-selection:color-mix(in srgb,${accent} 32%,${bg})`,
    ].join(";");
  }
  return [
    `--color-background:${bg}`,
    `--color-foreground:${fg}`,
    `--color-card:color-mix(in srgb,${bg} 97%,${fg})`,
    `--color-card-foreground:${fg}`,
    `--color-surface-raised:color-mix(in srgb,${bg} 99%,#ffffff)`,
    `--color-muted:color-mix(in srgb,${bg} 94%,${fg})`,
    `--color-muted-foreground:color-mix(in srgb,${fg} 60%,${bg})`,
    `--color-code:color-mix(in srgb,${bg} 95%,${fg})`,
    `--color-border:color-mix(in srgb,${fg} 10%,transparent)`,
    `--color-primary:${fg}`,
    `--segmented-track:color-mix(in srgb,${bg} 93%,${fg})`,
    `--segmented-border:color-mix(in srgb,${fg} 8%,transparent)`,
    `--segmented-track-shadow:inset 0 1px 2px rgb(0 0 0 / 0.05)`,
    `--segmented-thumb:color-mix(in srgb,${bg} 99%,#ffffff)`,
    `--segmented-thumb-shadow:0 1px 3px rgb(0 0 0 / 0.1),0 1px 1px rgb(0 0 0 / 0.05),inset 0 1px 0 rgb(255 255 255 / 0.9)`,
    `--segmented-hover:rgb(0 0 0 / 0.04)`,
    `--color-accent:${accent}`,
    `--color-on-accent:${onAccent}`,
    `--color-link:${link}`,
    `--color-focus:${link}`,
    `--color-ring:${link}`,
    `--color-selection:color-mix(in srgb,${link} 22%,${bg})`,
  ].join(";");
}

/**
 * Generates CSS strictly scoped to `:root[data-style="default"]` so Glass mode (`data-style="glass"`)
 * is never affected, while dark/light/system themes react natively including OS theme changes.
 */
export function buildDefaultThemeCss(config: DefaultThemeConfig): string {
  if (!isCustomConfig(config)) return "";
  const uiFont = UI_FONT_OPTIONS.find(item => item.id === config.font) ?? UI_FONT_OPTIONS[0];
  const codeFont = CODE_FONT_OPTIONS.find(item => item.id === config.codeFont) ?? CODE_FONT_OPTIONS[0];
  const fontSize = FONT_SIZE_OPTIONS.find(item => item.id === config.fontSize) ?? FONT_SIZE_OPTIONS[1];
  const shared = [
    `--font-sans:${uiFont.stack}`,
    `--font-mono:${codeFont.stack}`,
    `--font-body:${fontSize.value}`,
  ].join(";");
  const darkVars = buildModeVars(resolvePalette(config, "dark"), "dark");
  const lightVars = buildModeVars(resolvePalette(config, "light"), "light");
  return [
    `:root[data-style="default"]{${shared};${darkVars}}`,
    `:root[data-style="default"][data-theme="light"]{${lightVars}}`,
    `@media (prefers-color-scheme:light){:root[data-style="default"][data-theme="system"]{${lightVars}}}`,
  ].join("");
}

export function loadDefaultTheme(): DefaultThemeConfig {
  if (typeof window === "undefined") return INITIAL_DEFAULT_THEME;
  try {
    const raw = localStorage.getItem(DEFAULT_THEME_STORAGE_KEY);
    if (!raw) return INITIAL_DEFAULT_THEME;
    const parsed = DefaultThemeConfigSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : INITIAL_DEFAULT_THEME;
  } catch {
    return INITIAL_DEFAULT_THEME;
  }
}

export function applyDefaultTheme(config: DefaultThemeConfig) {
  if (typeof document === "undefined") return;
  const css = buildDefaultThemeCss(config);
  let styleEl = document.getElementById(DEFAULT_THEME_STYLE_ID) as HTMLStyleElement | null;
  if (!css) {
    styleEl?.remove();
    return;
  }
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = DEFAULT_THEME_STYLE_ID;
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = css;
  // Keep cached boot CSS fresh across app updates.
  try { localStorage.setItem(DEFAULT_THEME_CSS_STORAGE_KEY, css); } catch { /* Ignore storage errors. */ }
}

export function saveDefaultTheme(config: DefaultThemeConfig) {
  applyDefaultTheme(config);
  try {
    const css = buildDefaultThemeCss(config);
    if (!css) {
      localStorage.removeItem(DEFAULT_THEME_STORAGE_KEY);
      localStorage.removeItem(DEFAULT_THEME_CSS_STORAGE_KEY);
    } else {
      localStorage.setItem(DEFAULT_THEME_STORAGE_KEY, JSON.stringify(config));
      localStorage.setItem(DEFAULT_THEME_CSS_STORAGE_KEY, css);
    }
  } catch {
    // Keep in-memory styling when storage is unavailable.
  }
}

export function parseImportedThemeJson(raw: string): DefaultThemeConfig | null {
  try {
    const parsed = DefaultThemeConfigSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export function resolveEffectiveColorMode(mode: ColorMode): ResolvedColorMode {
  if (mode === "light" || mode === "dark") return mode;
  return typeof window !== "undefined" && window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
}

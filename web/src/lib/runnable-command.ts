const SHELL_LANGUAGES = new Set([
  "sh",
  "shell",
  "bash",
  "zsh",
  "fish",
  "powershell",
  "ps1",
  "ps",
  "pwsh",
  "cmd",
  "bat",
  "batch",
  "dos",
  "console",
  "terminal",
  "shellsession",
  "shell-session",
]);

const DOLLAR_PROMPT = /^\$\s+/;
const PS_PROMPT = /^PS(?:\s+[^>]*)?>\s+/;

/** Returns a cleaned command string for runnable shell code blocks, or null for non-shell/empty blocks. */
export function extractRunnableCommand(code: string, language: string): string | null {
  const lang = language.trim().toLowerCase();
  if (!lang || !SHELL_LANGUAGES.has(lang)) return null;

  const rawLines = code.replace(/\r\n/g, "\n").split("\n");
  while (rawLines.length > 0 && !rawLines[0].trim()) rawLines.shift();
  while (rawLines.length > 0 && !rawLines[rawLines.length - 1].trim()) rawLines.pop();
  if (!rawLines.length) return null;

  const active = rawLines.filter((line) => {
    const trimmed = line.trim();
    return trimmed.length > 0 && !trimmed.startsWith("#") && !/^rem\s/i.test(trimmed);
  });
  if (!active.length) return null;

  const stripDollar = active.every((line) => DOLLAR_PROMPT.test(line));
  const stripPs = !stripDollar && active.every((line) => PS_PROMPT.test(line));

  const cleaned = rawLines.map((line) => {
    if (stripDollar) return line.replace(DOLLAR_PROMPT, "");
    if (stripPs) return line.replace(PS_PROMPT, "");
    return line;
  });

  const result = cleaned.join("\n").trim();
  return result || null;
}

// Writes the entry for one source file with no AI: render its exported component inside the providers, global CSS
// and scope attribute that the project's own app shell (`_app` / `layout`) adds. Props and data stay empty, so a
// screen that needs them fails in the page's error box, which offers to ask the AI for sample data.
const fs = require("fs");
const path = require("path");

const posix = (value) => value.replace(/\\/g, "/");
const APP_DIRS = ["src/pages", "pages", "src/app", "app"];
const APP_FILE = /^(_app(\.page)?|layout)\.(tsx|jsx|ts|js)$/;

// shortcut: finds exports by regex; default export wins, then the one named like the file (operator-invoices-screen.tsx
// -> OperatorInvoicesScreen), then the first. A file with several unrelated screens may still show the wrong one.
function componentName(source, file) {
  if (/export\s+default\s/.test(source)) return "default";
  const declared = [...source.matchAll(/export\s+(?:async\s+)?(?:function|const|class)\s+([A-Z]\w*)/g)].map((match) => match[1]);
  const listed = [...source.matchAll(/export\s*\{([^}]*)\}/g)]
    .flatMap((match) => match[1].split(",").map((part) => part.trim().split(/\s+as\s+/).pop()))
    .filter((name) => /^[A-Z]\w*$/.test(name));
  const names = [...declared, ...listed];
  const squash = (text) => text.replace(/[^a-z0-9]/gi, "").toLowerCase();
  const stem = squash(path.basename(file).replace(/\.[^.]+$/, ""));
  return names.find((name) => squash(name) === stem) || names[0] || null;
}

function appShell(folder) {
  for (const dir of APP_DIRS) {
    const full = path.join(folder, dir);
    if (!fs.existsSync(full)) continue;
    const found = fs.readdirSync(full).find((name) => APP_FILE.test(name));
    if (found) return path.join(full, found);
  }
  return null;
}

function resolveSpec(spec, from, alias) {
  if (spec.startsWith(".")) return path.resolve(path.dirname(from), spec);
  for (const [key, target] of Object.entries(alias)) if (spec.startsWith(key + "/")) return path.join(target, spec.slice(key.length + 1));
  return null;
}

module.exports = function autoEntry(folder, file, alias) {
  const source = fs.readFileSync(file, "utf8");
  const name = componentName(source, file);
  if (!name) throw new Error("Không tìm thấy component được export trong file này.");

  const css = [];
  let inline = "";
  const shell = appShell(folder);
  if (shell) {
    const text = fs.readFileSync(shell, "utf8");
    for (const match of text.matchAll(/import\s+["']([^"']+\.css)["']/g)) {
      if (match[1].endsWith(".module.css")) continue;
      const resolved = resolveSpec(match[1], shell, alias);
      css.push({ spec: resolved ? posix(resolved) : match[1], text: resolved && fs.existsSync(resolved) ? fs.readFileSync(resolved, "utf8") : "" });
    }
    inline = (/<style jsx global>\{`([\s\S]*?)`\}<\/style>/.exec(text) || [])[1] || "";
  }

  // shortcut: the app's scope attribute is guessed as the most used bare `[data-…]` selector in its global CSS; a project that scopes differently renders unstyled.
  const counts = {};
  for (const text of [inline, ...css.map((item) => item.text)]) {
    for (const match of text.matchAll(/\[(data-[\w-]+)\]/g)) counts[match[1]] = (counts[match[1]] || 0) + 1;
  }
  const scope = Object.entries(counts).sort((a, b) => b[1] - a[1])[0]?.[0] || "";

  const has = (relative) => fs.existsSync(path.join(folder, "node_modules", relative));
  const query = has("@tanstack/react-query");
  const router = has("next/dist/shared/lib/router-context.shared-runtime.js");
  const target = posix(file);

  return `import * as React from "react";
import { createRoot } from "react-dom/client";
${css.map((item) => `import ${JSON.stringify(item.spec)};`).join("\n")}
${query ? 'import { QueryClient, QueryClientProvider } from "@tanstack/react-query";' : ""}
${router ? 'import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";' : ""}
import * as Target from ${JSON.stringify(target)};

const Component = (Target as any)[${JSON.stringify(name)}];
${inline ? `{ const style = document.createElement("style"); style.textContent = ${JSON.stringify(inline)}; document.head.append(style); }` : ""}
const scope: Record<string, string> = ${scope ? `{ ${JSON.stringify(scope)}: "" }` : "{}"};

class Boundary extends React.Component<{ children: React.ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };
  static getDerivedStateFromError(error: Error) { return { error }; }
  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" style={{ margin: 16, padding: 16, border: "1px solid #fecdd3", borderRadius: 10, background: "#fff1f2", color: "#9f1220", font: "14px/1.5 system-ui, sans-serif" }}>
        <strong>Component cần props hoặc dữ liệu để hiển thị.</strong>
        <pre style={{ whiteSpace: "pre-wrap", font: "12px/1.45 ui-monospace, monospace" }}>{String(this.state.error.message || this.state.error)}</pre>
        <button type="button" onClick={() => window.parent.postMessage({ type: "mutis-preview-need-data", file: ${JSON.stringify(target)} }, "*")}>Nhờ AI tạo kịch bản xem thử</button>
      </div>
    );
  }
}

${router ? `const router: any = { route: "/", pathname: "/", query: {}, asPath: "/", basePath: "", isReady: true, isFallback: false, push: async () => true, replace: async () => true, reload() {}, back() {}, forward() {}, prefetch: async () => {}, beforePopState() {}, events: { on() {}, off() {}, emit() {} } };` : ""}
${query ? "const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } } });" : ""}

let tree: React.ReactNode = (
  <div {...scope}>
    <main style={{ padding: 24 }}><Boundary><Component /></Boundary></main>
  </div>
);
${router ? "tree = <RouterContext.Provider value={router}>{tree}</RouterContext.Provider>;" : ""}
${query ? "tree = <QueryClientProvider client={client}>{tree}</QueryClientProvider>;" : ""}
createRoot(document.getElementById("root")!).render(tree);

// A component with no props often renders without error but shows nothing: say so instead of leaving a blank page.
setTimeout(() => {
  const root = document.getElementById("root")!;
  if (root.querySelector("[role=alert]") || root.innerText.trim() || root.querySelector("img, svg, input, select, textarea, canvas, button")) return;
  const hint = document.createElement("div");
  hint.style.cssText = "margin:16px;padding:16px;border:1px solid #e5e7eb;border-radius:10px;background:#fff;color:#334155;font:14px/1.5 system-ui,sans-serif";
  hint.textContent = "Component dựng được nhưng chưa hiển thị gì (có thể thiếu props hoặc dữ liệu). ";
  const ask = document.createElement("button");
  ask.type = "button";
  ask.textContent = "Nhờ AI tạo kịch bản xem thử";
  ask.onclick = () => window.parent.postMessage({ type: "mutis-preview-need-data", file: ${JSON.stringify(target)} }, "*");
  hint.append(ask);
  root.append(hint);
}, 700);
`;
};

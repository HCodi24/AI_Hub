// Bundles the AI-written entry (entry.tsx) together with a project's own sources into one static page.
// Usage: node build.js <project folder> <output folder> [--file <source file>]. Needs `esbuild` next to this file.
// With --file the entry is generated for that file (auto-entry.js) instead of being supplied as entry.tsx.
const fs = require("fs");
const path = require("path");
const esbuild = require("esbuild");

const [folder, out, flag, sourceFile] = process.argv.slice(2);

function readJson(file) {
  try {
    // Strings are matched first so a `/*` inside a glob such as "@/*" is not mistaken for a comment.
    const text = fs.readFileSync(file, "utf8")
      .replace(/("(?:\\.|[^"\\])*")|\/\*[\s\S]*?\*\/|\/\/.*$/gm, (_, string) => string || "")
      .replace(/("(?:\\.|[^"\\])*")|,(\s*[}\]])/g, (_, string, close) => string || close);
    return JSON.parse(text);
  } catch {
    return {};
  }
}

// shortcut: only `"@/*": ["./dir/*"]` style paths, the one shape Next/Vite templates use; other tsconfig paths are ignored.
const options = readJson(path.join(folder, "tsconfig.json")).compilerOptions || {};
const base = path.resolve(folder, options.baseUrl || ".");
const alias = {};
for (const [key, targets] of Object.entries(options.paths || {})) {
  const target = targets && targets[0];
  if (key.endsWith("/*") && typeof target === "string" && target.endsWith("/*")) {
    alias[key.slice(0, -2)] = path.resolve(base, target.slice(0, -2));
  }
}

// shortcut: Node built-ins become empty modules, so server-only code that a browser bundle never runs (Next's router
// pulls in gzip-size) still bundles; code that really needs one of them at runtime fails there, not at build time.
const nodeModules = new RegExp(`^(node:)?(${require("module").builtinModules.map((name) => name.replace("/", "\\/")).join("|")})$`);
const emptyBuiltins = {
  name: "empty-node-builtins",
  setup(build) {
    build.onResolve({ filter: nodeModules }, (args) => ({ path: args.path, namespace: "empty-builtin" }));
    build.onLoad({ filter: /.*/, namespace: "empty-builtin" }, () => ({ contents: "module.exports = {};", loader: "js" }));
  },
};

if (flag === "--file") {
  try {
    fs.writeFileSync(path.join(out, "entry.tsx"), require("./auto-entry.js")(folder, sourceFile, alias));
  } catch (error) {
    console.error(error.message || String(error));
    process.exit(1);
  }
}

const assets = [".svg", ".png", ".jpg", ".jpeg", ".gif", ".webp", ".woff", ".woff2"];
esbuild.build({
  entryPoints: [path.join(out, "entry.tsx")],
  bundle: true,
  outdir: out,
  format: "iife",
  jsx: "automatic",
  alias,
  plugins: [emptyBuiltins],
  nodePaths: [path.join(folder, "node_modules")],
  loader: { ".module.css": "local-css", ...Object.fromEntries(assets.map((ext) => [ext, "dataurl"])) },
  define: { process: JSON.stringify({ env: { NODE_ENV: "development" } }) },
  logLevel: "silent",
}).then(() => {
  fs.writeFileSync(path.join(out, "index.html"),
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<link rel="stylesheet" href="entry.css"></head><body><div id="root"></div><script src="entry.js"></script></body></html>');
  if (!fs.existsSync(path.join(out, "entry.css"))) fs.writeFileSync(path.join(out, "entry.css"), "");
}).catch(async (error) => {
  const text = (await esbuild.formatMessages(error.errors || [], { kind: "error", color: false })).join("\n");
  console.error(text || String(error));
  process.exit(1);
});

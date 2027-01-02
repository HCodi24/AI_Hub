// Bundles the AI-written entry (entry.tsx) together with a project's own sources into one static page.
// Usage: node build.js <project folder> <output folder> [--file <source file>]. Needs `esbuild` next to this file.
// With --file the entry is generated for that file (auto-entry.js) instead of being supplied as entry.tsx.
const fs = require("fs");
const path = require("path");
const { createRequire } = require("module");
const { pathToFileURL } = require("url");
const esbuild = require("esbuild");

const [folderArg, outArg, flag, sourceArg] = process.argv.slice(2);
const folder = path.resolve(folderArg);
const out = path.resolve(outArg);
const sourceFile = sourceArg && path.resolve(sourceArg);
// Tailwind looks for its config and scans class names relative to the working directory, as in the project's own build.
process.chdir(folder);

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

const options = readJson(path.join(folder, "tsconfig.json")).compilerOptions || {};
const base = path.resolve(folder, options.baseUrl || ".");
const alias = {};
for (const [key, targets] of Object.entries(options.paths || {})) {
  const target = targets && targets[0];
  if (typeof target !== "string") continue;
  if (key.endsWith("/*") && target.endsWith("/*")) {
    alias[key.slice(0, -2)] = path.resolve(base, target.slice(0, -2));
  } else if (!key.includes("*") && !target.includes("*")) {
    alias[key] = path.resolve(base, target);
  }
}

// Lightweight shims for Next.js App Router and compiler-magic modules that cannot run raw in esbuild.
const nextShims = {
  name: "next-shims",
  setup(build) {
    build.onResolve({ filter: /^next\/(navigation|image|link|head)$/ }, (args) => ({
      path: args.path,
      namespace: "next-shim",
    }));
    build.onResolve({ filter: /^next\/font(\/.*)?$/ }, (args) => ({
      path: args.path,
      namespace: "next-font-shim",
    }));
    build.onLoad({ filter: /.*/, namespace: "next-font-shim" }, () => ({
      contents: `
        const makeFont = () => ({ className: "", style: { fontFamily: "system-ui, sans-serif" }, variable: "" });
        const proxy = new Proxy(makeFont, {
          get: (_target, prop) => (prop === "__esModule" ? true : prop === "default" ? makeFont : makeFont),
        });
        module.exports = proxy;
      `,
      loader: "js",
    }));
    build.onLoad({ filter: /.*/, namespace: "next-shim" }, (args) => {
      if (args.path === "next/navigation") {
        return {
          loader: "js",
          contents: `
            const noop = () => {};
            const router = { push: noop, replace: noop, refresh: noop, back: noop, forward: noop, prefetch: async () => {} };
            export const useRouter = () => router;
            export const usePathname = () => "/";
            export const useSearchParams = () => new URLSearchParams();
            export const useParams = () => ({});
            export const useSelectedLayoutSegment = () => null;
            export const useSelectedLayoutSegments = () => [];
            export const redirect = noop;
            export const permanentRedirect = noop;
            export const notFound = noop;
          `,
        };
      }
      if (args.path === "next/image") {
        return {
          loader: "jsx",
          contents: `
            import * as React from "react";
            export default function NextImage({ src, alt = "", fill, priority, quality, placeholder, blurDataURL, loader, unoptimized, onLoadingComplete, style, ...rest }) {
              const resolved = typeof src === "string" ? src : (src && typeof src === "object" ? src.src : "");
              const fillStyle = fill ? { position: "absolute", inset: 0, width: "100%", height: "100%", objectFit: "cover", ...style } : style;
              return <img src={resolved} alt={alt} style={fillStyle} {...rest} />;
            }
          `,
        };
      }
      if (args.path === "next/link") {
        return {
          loader: "jsx",
          contents: `
            import * as React from "react";
            const NextLink = React.forwardRef(function NextLink({ href, as, replace, scroll, shallow, passHref, prefetch, locale, legacyBehavior, onClick, children, ...rest }, ref) {
              const resolved = typeof href === "string" ? href : (href && typeof href === "object" ? (href.pathname || "#") : "#");
              return (
                <a
                  ref={ref}
                  href={resolved}
                  onClick={(event) => {
                    if (onClick) onClick(event);
                    if (!event.defaultPrevented) event.preventDefault();
                  }}
                  {...rest}
                >
                  {children}
                </a>
              );
            });
            export default NextLink;
          `,
        };
      }
      return { loader: "js", contents: "export default function NextHead() { return null; }" };
    });
  },
};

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

// Resolve root-relative CSS url("/...") paths against public/ (including optional basePath prefix),
// falling back to external so esbuild never fails on server-served static URLs.
const publicDir = path.join(folder, "public");
const publicAssets = {
  name: "public-assets",
  setup(build) {
    build.onResolve({ filter: /^\// }, (args) => {
      if (args.kind !== "url-token") return undefined;
      const clean = args.path.split(/[?#]/)[0];
      const rel = clean.replace(/^\/+/, "");
      const candidates = [rel];
      const parts = rel.split("/");
      if (parts.length > 1) candidates.push(parts.slice(1).join("/"));
      for (const item of candidates) {
        if (!item) continue;
        const candidate = path.resolve(publicDir, item);
        if (candidate.startsWith(publicDir + path.sep) && fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          return { path: candidate };
        }
      }
      return { path: args.path, external: true };
    });
  },
};

const postcssConfig = ["postcss.config.js", "postcss.config.cjs", "postcss.config.mjs", "postcss.config.json", ".postcssrc.json", ".postcssrc"]
  .map((name) => path.join(folder, name))
  .find((file) => fs.existsSync(file));

const hasTailwindConfig = ["tailwind.config.js", "tailwind.config.cjs", "tailwind.config.mjs", "tailwind.config.ts"]
  .some((name) => fs.existsSync(path.join(folder, name)));

const hasTailwindPkg =
  fs.existsSync(path.join(folder, "node_modules", "@tailwindcss", "postcss")) ||
  (hasTailwindConfig && fs.existsSync(path.join(folder, "node_modules", "tailwindcss")));

/** The project's own postcss and plugins, from its node_modules (with fallback for Vite/Tailwind without postcss.config). */
async function loadPostcss() {
  const load = async (from, name) => {
    const loaded = await import(pathToFileURL(from.resolve(name)).href);
    return loaded.default || loaded;
  };
  if (!postcssConfig) {
    if (!hasTailwindPkg) return null;
    const project = createRequire(path.join(folder, "package.json"));
    const pkg = fs.existsSync(path.join(folder, "node_modules", "@tailwindcss", "postcss"))
      ? "@tailwindcss/postcss"
      : "tailwindcss";
    try {
      const resolved = project.resolve(pkg);
      const plugin = await load(project, pkg);
      let postcss;
      try {
        postcss = await load(project, "postcss");
      } catch {
        postcss = await load(createRequire(resolved), "postcss");
      }
      return postcss([typeof plugin === "function" ? plugin() : plugin]);
    } catch {
      return null;
    }
  }
  let config = /\.(js|cjs|mjs)$/.test(postcssConfig) ? (await import(pathToFileURL(postcssConfig).href)).default : readJson(postcssConfig);
  if (typeof config === "function") config = config({ env: "development" });
  const project = createRequire(postcssConfig);
  const listed = Array.isArray(config.plugins) ? config.plugins : Object.entries(config.plugins || {});
  const plugins = [];
  let first;
  for (const item of listed) {
    const [name, options] = Array.isArray(item) ? item : [item];
    if (options === false) continue;
    if (typeof name !== "string") {
      plugins.push(name);
      continue;
    }
    first = first || project.resolve(name);
    const plugin = await load(project, name);
    plugins.push(typeof plugin === "function" ? plugin(options) : plugin);
  }
  if (!plugins.length) return null;
  // pnpm does not hoist postcss to the project: take the one next to a plugin.
  let postcss;
  try {
    postcss = await load(project, "postcss");
  } catch (error) {
    if (!first) throw error;
    postcss = await load(createRequire(first), "postcss");
  }
  return postcss(plugins);
}

const projectCss = {
  name: "project-postcss",
  setup(build) {
    let processor;
    build.onLoad({ filter: /\.css$/ }, async (args) => {
      processor = processor || loadPostcss();
      const run = await processor;
      if (!run) return undefined;
      const result = await run.process(await fs.promises.readFile(args.path, "utf8"), { from: args.path, to: args.path });
      return { contents: result.css, loader: args.path.endsWith(".module.css") ? "local-css" : "css", resolveDir: path.dirname(args.path) };
    });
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
  plugins: postcssConfig || hasTailwindPkg
    ? [emptyBuiltins, nextShims, publicAssets, projectCss]
    : [emptyBuiltins, nextShims, publicAssets],
  nodePaths: [path.join(folder, "node_modules")],
  loader: { ".module.css": "local-css", ...Object.fromEntries(assets.map((ext) => [ext, "dataurl"])) },
  define: { process: JSON.stringify({ env: { NODE_ENV: "development" } }) },
  logLevel: "silent",
}).then(() => {
  const themeScript =
    "<script>(function(){function a(t){if(t!=='light'&&t!=='dark')return;var r=document.documentElement;" +
    "r.setAttribute('data-theme',t);r.classList.toggle('dark',t==='dark');r.classList.toggle('light',t==='light');" +
    "r.style.colorScheme=t;}try{a(new URLSearchParams(location.search).get('theme'));}catch(_){}" +
    "window.addEventListener('message',function(e){if(e.source===window.parent&&e.data&&e.data.type==='mutis-preview-theme')a(e.data.theme);});" +
    "try{if(window.parent&&window.parent!==window)window.parent.postMessage({type:'mutis-preview-ready'},'*');}catch(_){}})();</script>";
  fs.writeFileSync(path.join(out, "index.html"),
    '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    themeScript +
    '<link rel="stylesheet" href="entry.css"></head><body><div id="root"></div><script src="entry.js"></script></body></html>');
  if (!fs.existsSync(path.join(out, "entry.css"))) fs.writeFileSync(path.join(out, "entry.css"), "");
}).catch(async (error) => {
  const text = (await esbuild.formatMessages(error.errors || [], { kind: "error", color: false })).join("\n");
  console.error(text || String(error));
  process.exit(1);
});

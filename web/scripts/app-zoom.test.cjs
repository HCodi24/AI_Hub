const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

function loadSource(file, imports = {}) {
  const source = fs.readFileSync(path.join(__dirname, "../src", file), "utf8");
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const exports = {};
  new Function("exports", "require", outputText)(exports, name => imports[name] ?? require(name));
  return exports;
}

function createFakeDocument() {
  const properties = new Map();
  const root = {
    dataset: {},
    style: {
      setProperty(name, value) { properties.set(name, String(value)); },
      getPropertyValue(name) { return properties.get(name) ?? ""; },
      removeProperty(name) { properties.delete(name); },
    },
  };
  return { documentElement: root, properties };
}

function createFakeWindow(setZoom) {
  const win = {};
  win.self = win;
  win.top = win;
  if (setZoom) win.__TAURI__ = { webview: { getCurrentWebview: () => ({ setZoom }) } };
  return win;
}

/** Mirrors the layout CSS lookup `var(--app-zoom, 1)`. */
function layoutZoom(doc) {
  const parsed = Number.parseFloat(doc.documentElement.style.getPropertyValue("--app-zoom"));
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 1;
}

function withDom(t, { setZoom } = {}) {
  const doc = createFakeDocument();
  const win = createFakeWindow(setZoom);
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = win;
  globalThis.document = doc;
  t.after(() => {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  });
  return { doc, win, appZoom: loadSource("lib/app-zoom.ts") };
}

test("default state reads 1 before any zoom is applied", t => {
  const { doc, appZoom } = withDom(t);
  assert.equal(doc.documentElement.style.getPropertyValue("--app-zoom"), "");
  assert.equal(layoutZoom(doc), 1);
  assert.equal("appCssZoom" in doc.documentElement.dataset, false);
  assert.equal(appZoom.getCssZoomFactor(), 1);
});

test("native zoom 80% publishes 0.8 to layout CSS without the CSS fallback flag", async t => {
  const calls = [];
  const { doc, appZoom } = withDom(t, {
    setZoom: async scale => { calls.push(scale); },
  });

  assert.equal(await appZoom.applyAppZoom(0.8), "native");
  assert.deepEqual(calls, [0.8]);
  assert.equal(doc.documentElement.style.getPropertyValue("--app-zoom"), "0.8");
  assert.equal(layoutZoom(doc), 0.8);
  assert.equal("appCssZoom" in doc.documentElement.dataset, false);
  assert.equal(doc.documentElement.dataset.appCssZoom, undefined);
  assert.equal(appZoom.getCssZoomFactor(), 1);

  assert.equal(await appZoom.applyAppZoom(1), "native");
  assert.deepEqual(calls, [0.8, 1]);
  assert.equal(doc.documentElement.style.getPropertyValue("--app-zoom"), "");
  assert.equal(layoutZoom(doc), 1);
  assert.equal("appCssZoom" in doc.documentElement.dataset, false);
  assert.equal(appZoom.getCssZoomFactor(), 1);
});

test("native failure falls back to CSS zoom with the flag and restores defaults at 100%", async t => {
  let calls = 0;
  const { doc, appZoom } = withDom(t, {
    setZoom: async () => {
      calls += 1;
      throw new Error("not allowed");
    },
  });

  assert.equal(await appZoom.applyAppZoom(0.8), "css");
  assert.equal(calls, 1);
  assert.equal(doc.documentElement.style.getPropertyValue("--app-zoom"), "0.8");
  assert.equal(layoutZoom(doc), 0.8);
  assert.equal(doc.documentElement.dataset.appCssZoom, "true");
  assert.equal(appZoom.getCssZoomFactor(), 0.8);

  // Native zoom stays disabled after the first failure, so later steps stay on CSS.
  assert.equal(await appZoom.applyAppZoom(0.9), "css");
  assert.equal(calls, 1);
  assert.equal(doc.documentElement.style.getPropertyValue("--app-zoom"), "0.9");
  assert.equal(layoutZoom(doc), 0.9);
  assert.equal(doc.documentElement.dataset.appCssZoom, "true");
  assert.equal(appZoom.getCssZoomFactor(), 0.9);

  assert.equal(await appZoom.applyAppZoom(1), "css");
  assert.equal(calls, 1);
  assert.equal(doc.documentElement.style.getPropertyValue("--app-zoom"), "");
  assert.equal(layoutZoom(doc), 1);
  assert.equal("appCssZoom" in doc.documentElement.dataset, false);
  assert.equal(appZoom.getCssZoomFactor(), 1);
});

test("switching from native to CSS fallback keeps a single zoom source", async t => {
  let calls = 0;
  const { doc, appZoom } = withDom(t, {
    setZoom: async () => {
      calls += 1;
      if (calls > 1) throw new Error("not allowed");
    },
  });

  assert.equal(await appZoom.applyAppZoom(0.8), "native");
  assert.equal(doc.documentElement.dataset.appCssZoom, undefined);
  assert.equal(layoutZoom(doc), 0.8);
  assert.equal(appZoom.getCssZoomFactor(), 1);

  assert.equal(await appZoom.applyAppZoom(0.9), "css");
  assert.equal(calls, 2);
  assert.equal(doc.documentElement.dataset.appCssZoom, "true");
  assert.equal(doc.documentElement.style.getPropertyValue("--app-zoom"), "0.9");
  assert.equal(layoutZoom(doc), 0.9);
  assert.equal(appZoom.getCssZoomFactor(), 0.9);
});

test("publishes the snapped zoom factor on the native path", async t => {
  const calls = [];
  const { doc, appZoom } = withDom(t, { setZoom: async scale => { calls.push(scale); } });
  assert.equal(await appZoom.applyAppZoom(0.79), "native");
  assert.deepEqual(calls, [0.8]);
  assert.equal(doc.documentElement.style.getPropertyValue("--app-zoom"), "0.8");
  assert.equal(layoutZoom(doc), 0.8);
  assert.equal("appCssZoom" in doc.documentElement.dataset, false);
  assert.equal(appZoom.getCssZoomFactor(), 1);
});

test("publishes the snapped zoom factor on the CSS fallback path", async t => {
  const { doc, appZoom } = withDom(t);
  assert.equal(await appZoom.applyAppZoom(0.79), "css");
  assert.equal(doc.documentElement.style.getPropertyValue("--app-zoom"), "0.8");
  assert.equal(layoutZoom(doc), 0.8);
  assert.equal(doc.documentElement.dataset.appCssZoom, "true");
  assert.equal(appZoom.getCssZoomFactor(), 0.8);
});

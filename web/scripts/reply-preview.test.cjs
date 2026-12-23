const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../src/components/features/preview/preview-file-store.ts"), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const saved = new Map();
global.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
global.window = { location: { origin: "http://127.0.0.1:7878" } };
const lib = {};
new Function("exports", "require", outputText)(lib, require);

test("a reply opens the preview the first time only; after the user closes it, only the address follows", () => {
  const view = () => lib.previewStoreFor("chat-1").getState();
  lib.openReplyPreview("chat-1", "xong\npreview: localhost:3000/a");
  assert.equal(view().open, true);
  view().setOpen(false);
  lib.openReplyPreview("chat-1", "xong\npreview: localhost:3000/b");
  assert.equal(view().open, false);
  assert.equal(view().url, "localhost:3000/b");
});

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { test } = require("node:test");
const ts = require("typescript");

const source = fs.readFileSync(path.join(__dirname, "../src/components/features/preview/preview-file-store.ts"), "utf8");
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
const saved = new Map();
global.localStorage = { getItem: key => saved.get(key) ?? null, setItem: (key, value) => saved.set(key, value), removeItem: key => saved.delete(key) };
let storage;
global.window = { location: { origin: "http://127.0.0.1:7878" }, addEventListener: (name, fn) => { if (name === "storage") storage = fn; } };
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

test("CAD deletion waits for confirmation, closes all copies and blocks old chat replies", async t => {
  const session = {};
  const code = fs.readFileSync(path.join(__dirname, "../src/components/features/preview/cad-session.ts"), "utf8");
  const js = ts.transpileModule(code, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  new Function("exports", "require", js.outputText)(session, name => name === "./preview-file-store" ? lib : {});
  const chat = crypto.randomUUID(), token = crypto.randomUUID(), edit = crypto.randomUUID();
  const key = lib.cadDraftPath(chat, token), other = "mscad:v1:" + crypto.randomUUID();
  const project = {current:{name:"QA", parts:[]}, past:[], future:[]};
  const ids = [chat, crypto.randomUUID(), null, ""];
  for (const id of ids) {
    for (const path of [other, key]) lib.openCadFile(id, {path, name:"QA", project});
  }
  lib.recordCadTurn(chat, edit, {path:key, saved:true, text:"QA"});
  const keys = [key, lib.thumbKey(key), "mscad-thumb:" + key];
  for (const k of [...keys, other]) saved.set(k, "QA");
  const seen = [];
  const unsubscribe = lib.onCadDeleted(path => seen.push(path));
  let response = new Response(null, {status:500});
  t.mock.method(global, "fetch", async (url, init) => {
    assert.equal(url,"/api/cad/session");
    assert.deepEqual(JSON.parse(init.body), {op:"delete", chat:null, project:token});
    return response;
  });
  await assert.rejects(session.deleteCadDrawing(key), /500/);
  response = Response.json({});
  await assert.rejects(session.deleteCadDrawing(key), /xác nhận/);
  assert.ok(keys.every(k => saved.has(k)));
  assert.equal(lib.activeCad(chat).path, key);
  assert.equal(lib.cadDeleted(key), false);
  response = Response.json({deleted:true});
  await session.deleteCadDrawing(key);
  unsubscribe();
  assert.deepEqual(seen,[key]);
  assert.ok(keys.every(k => !saved.has(k)));
  assert.equal(saved.get(other),"QA");
  for (const id of ids) assert.deepEqual(lib.previewStoreFor(id).getState().files.map(f=>f.path),[other]);
  lib.recordCadTurn(chat,edit,{path:key,text:"late save"});
  assert.deepEqual(lib.previewStoreFor(chat).getState().turns[edit],{path:key});
  const fresh = {};
  new Function("exports", "require", outputText)(fresh, require);
  assert.ok(fresh.cadDeleted(key));
  fresh.openCadDraft(chat, token, {request:"QA",command:{}}, project);
  fresh.openCadFile(chat, {path:key,name:"QA",project});
  assert.equal(fresh.activeCad(chat), undefined);
  fresh.openCadFile(chat, {path:other,name:"QA",project});
  storage({key:"mscad-deleted:"+other,newValue:"1"});
  assert.equal(fresh.activeCad(chat), undefined);
});

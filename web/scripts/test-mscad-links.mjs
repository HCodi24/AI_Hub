import assert from "node:assert/strict";
import { importCadTab, previewStoreFor, activeCad } from "../src/components/features/preview/preview-file-store.ts";

const chat = crypto.randomUUID();
const store = previewStoreFor(chat);
const open = path => store.getState().openFile({ path, name: "model.mscad" });
const paths = ["base", "space", "auto"].map(dir => "C:/reports/" + dir + "/model.mscad");
const projects = paths.map(() => ({ current: { name: "Furniture" } }));
paths.forEach(open);
paths.forEach((path, i) => importCadTab(chat, path, projects[i]));
assert.equal(activeCad(chat).project, projects[2]);
const keys = new Set(store.getState().files.map(f => f.path));
assert.equal(keys.size, 3);
for (const key of keys) assert.match(key, /^mscad:v1:[a-f0-9-]{36}$/);
for (const [i, path] of paths.entries()) {
  open(path);
  assert.equal(activeCad(chat).project, projects[i]);
  assert.equal(store.getState().files.length, 3);
}
console.log("Three same-name MSCAD links open distinct drafts and refocus on repeat.");

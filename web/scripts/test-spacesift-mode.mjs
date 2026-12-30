import assert from "node:assert/strict";
import { spaceMode, saveSpaceMode } from "../src/lib/cad/spacesift.ts";
const prefs = new Map();
globalThis.localStorage = {getItem:k=>prefs.get(k),setItem:(k,v)=>prefs.set(k,v)};
assert.equal(spaceMode(),"auto");
for(const mode of ["manual","off","auto"]){
  saveSpaceMode(mode);
  assert.equal(spaceMode(),mode);
}

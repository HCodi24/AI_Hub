import assert from "node:assert/strict";
import test from "node:test";
import { unzipSync } from "fflate";
import { start, change, serialize, deserialize, pack, unpack, buildSolid } from "../src/lib/cad/mscad.ts";

const part = {
  id: crypto.randomUUID(), name: "Đế", folder: "Khung", color: "#26735b",
  xyz: [10,20,30], yaw: Math.PI / 2,
  shape: { kind: "box", length: 100, width: 50, height: 20 },
};
const h = start({name: "Cụm thử", parts: [part]});
const resized = { ...part, shape: { ...part.shape, length: 200 } };
const edited = change(h,{ ...h.current, parts: [resized] });
test("archive API uses binary frames and restores the returned manifest", async t => {
  const fake = new Map([[part.id,{step: new ArrayBuffer(12), packet: new ArrayBuffer(4)}]]);
  t.mock.method(globalThis,"fetch",async (url,init) => {
    if (url === "/api/cad/mscad/open") {
      assert.equal(init.body.size,3);
      return new Response(serialize(edited));
    }
    assert.equal(url,"/api/cad/mscad/pack");
    const bytes = Buffer.from(await init.body.arrayBuffer());
    const n = bytes.readUInt32LE();
    assert.deepEqual(deserialize(bytes.subarray(4,4+n).toString()),edited);
    assert.deepEqual([4,8,24].map(i=>bytes.readUInt32LE(n+i)),[0,12,4]);
    return new Response("zip");
  });
  assert.deepEqual(await unpack(await pack(edited,fake)),edited);
});
test("draft, undo, redo, branch and history cap", () => {
  const undone = deserialize(serialize(change(edited,"undo")));
  assert.deepEqual(undone.current,h.current);
  assert.deepEqual(change(undone,"redo"),edited);
  assert.equal(change(undone,h.current).future.length,0);
  let v = edited;
  for (let i=0;i<25;i++) v=change(v,h.current);
  assert.equal(v.past.length,20);
});
test("reject invalid archives, versions, duplicate IDs and dimensions", async t => {
  t.mock.method(globalThis,"fetch",async () => new Response(null,{status:422}));
  await assert.rejects(unpack(new Blob(["broken"])));
  assert.throws(() => deserialize(serialize(h).replace('"version":1','"version":2')));
  assert.throws(() => start({...h.current,parts:[part,part]}));
  assert.throws(() => deserialize(serialize(h).replace('"width":50','"width":0')));
  await assert.rejects(pack(h,new Map()));
});
test("live OCCT builds, saves, reopens and resizes", {skip: !process.env.MSCAD_LOCAL}, async () => {
  const fetchLocal = globalThis.fetch;
  globalThis.fetch = (path,init) => fetchLocal("http://127.0.0.1:7878" + path,init);
  try {
    let history = h;
    for (const length of [100,200]) {
      const p = history.current.parts[0];
      assert.equal(p.shape.length,length);
      const solid = await buildSolid(p,new AbortController().signal);
      const bytes = await pack(history,new Map([[p.id,solid]]));
      const reopened = await unpack(bytes);
      assert.deepEqual(reopened,history);
      const response = await fetchLocal("http://127.0.0.1:7878/api/cad/primitive", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({shape:reopened.current.parts[0].shape}),
      });
      assert.equal(response.status,200);
      assert.ok(Math.abs(Number(response.headers.get("x-volume-mm3"))-p.shape.length*1000)<1e-6);
      const files=unzipSync(new Uint8Array(await bytes.arrayBuffer()));
      const step=files["geometry/"+p.id+".step"];
      assert.equal(new TextDecoder().decode(step.subarray(0,13)),"ISO-10303-21;");
      const read=await fetchLocal("http://127.0.0.1:7878/api/step-engine",{method:"POST",body:step});
      assert.equal(read.status,200);
      assert.ok((await read.arrayBuffer()).byteLength>100);
      history = change(reopened, { ...reopened.current, parts: [{ ...p, shape: { ...p.shape, length: 200 } }] });
    }
  } finally { globalThis.fetch=fetchLocal; }
});

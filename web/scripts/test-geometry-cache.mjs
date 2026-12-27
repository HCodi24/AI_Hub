import test from "node:test";
import assert from "node:assert/strict";
import {decodeParts,GeometryCache} from "../src/lib/cad/geometry-cache.ts";

const solid=()=>({packet:new ArrayBuffer(8),step:new ArrayBuffer(8)});
const model=()=>({meshes:[{positions:new Float32Array(3),faces:[]}],unit:"mm",brep:true});
test("bounded workers, identical parts, warm reuse and one changed part",async()=>{
  const a=solid(),b=solid(),c=solid(),cache=new GeometryCache();
  let active=0,max=0,calls=0;
  async function read(s){
    calls++;max=Math.max(max,++active);
    await new Promise(resolve=>setTimeout(resolve,s===a?10:1));
    active--;
    const result=model();
    result.meshes[0].name=s===a?"first":"other";
    return result;
  }
  async function load(parts){
    const result=[];
    for await(const item of decodeParts(parts,2,cache,read,new AbortController().signal))result.push(item);
    return result;
  }
  const first=await load([a,b,a,c]);
  assert.equal(max,2);
  assert.equal(calls,3);
  assert.equal(first[0].meshes[0].name,"first");
  assert.equal(first[0],first[2]);
  await load([a,b,a,c]);assert.equal(calls,3);
  await load([a,solid(),a,c]);assert.equal(calls,4);
});
test("byte limit, recency, oversize entry and cancellation",async()=>{
  const cache=new GeometryCache(40),a=solid(),b=solid(),c=solid();
  cache.put(a.packet,model());cache.put(b.packet,model());
  assert.ok(cache.get(a.packet));
  cache.put(c.packet,model());
  assert.equal(cache.get(b.packet),undefined);
  cache.put(new ArrayBuffer(100),model());
  assert.ok(cache.get(a.packet));
  const job=new AbortController();
  const stream=decodeParts([b],1,cache,async()=>{job.abort();return model();},job.signal);
  await assert.rejects(stream.next(),{name:"AbortError"});
  assert.equal(cache.get(b.packet),undefined);
});

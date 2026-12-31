import test from "node:test";
import assert from "node:assert/strict";
import {buildSolid} from "../src/lib/cad/mscad/index.ts";
import {measureGeometry,formatMeasurement,DimensionMismatch} from "../src/lib/cad/cad-program/index.ts";

const base=process.env.MUTIS_CAD_TEST_URL;
test("desktop OCCT → dimensions → draft and AI result",{skip:!base},async t=>{
  const native=globalThis.fetch;
  const signal=AbortSignal.timeout(20000);
  t.mock.method(globalThis,"fetch",(path,options)=>native(new URL(path,base),options));
  const items=[];
  for(const [name,xyz,length,width,height] of [
    ["Body",[0,0,0],320,400,170],["Pipe",[-14,-14,0],10,10,170]
  ]){
    const part={id:crypto.randomUUID(),name,xyz,yaw:0,folder:"",color:"#123456",shape:{kind:"box",length,width,height}};
    items.push({part,solid:await buildSolid(part,signal)});
  }
  const expected=[320,400,170],id=items[0].part.id;
  const all=await measureGeometry(items,signal,expected);
  assert.deepEqual(all.overall.map(Math.round),[334,414,170]);
  assert.equal(all.status,"mismatch");
  assert.ok(all.details.every(d=>d.gap>5));
  assert.throws(()=>formatMeasurement(items,all,expected),DimensionMismatch);
  const body=await measureGeometry(items,signal,expected,id);
  assert.equal(body.status,"built");
  assert.match(formatMeasurement(items,body,expected,id),/320 × 400 × 170/);
  await assert.rejects(measureGeometry(items,signal,expected,"missing"),/422/);
});

test("native draft correction is reversible and disappears after a successful rebuild",{skip:!base},async t=>{
  const native=globalThis.fetch;
  const signal=AbortSignal.timeout(20000);
  t.mock.method(globalThis,"fetch",(path,options)=>native(new URL(path,base),options));
  const parts=[0,10,27].map(x=>({id:crypto.randomUUID(),name:"Box "+x,xyz:[x,0,0],yaw:0,folder:"",color:"#123456",
    shape:{kind:"box",length:10,width:10,height:10}}));
  const items=[];
  for(const part of parts)items.push({part,solid:await buildSolid(part,signal)});
  const expected=[30,10,10];
  const result=await measureGeometry(items,signal,expected,undefined,{parts});
  let fixed;
  assert.throws(()=>formatMeasurement(items,result,expected),error=>{
    fixed=error.correction?.part;
    return error instanceof DimensionMismatch;
  });
  assert.equal(parts[2].xyz[0],27);
  assert.equal(fixed.id,parts[2].id);
  assert.ok(Math.abs(fixed.xyz[0]-20)<1e-5);
  items[2]={part:fixed,solid:await buildSolid(fixed,signal)};
  const after=await measureGeometry(items,signal,expected,undefined,{parts:items.map(i=>i.part)});
  assert.equal(after.status,"built");
  assert.equal(after.correction,null);
});

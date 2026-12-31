// node web/scripts/replay-cad.mjs <project.trace.json>  (local geometry service only)
import assert from "node:assert/strict";
import {readFile,stat} from "node:fs/promises";
import {buildProject,projectSchema} from "../src/lib/cad/mscad/index.ts";
import {cadTraceFrame,measureGeometry} from "../src/lib/cad/cad-program/index.ts";
import {meshVerdict} from "./mesh-reference.mjs";
import {projections} from "./drawing-reference.ts";

export async function replayCadTrace(path){
  assert.ok((await stat(path)).size<=8*1024*1024,"Trace exceeds 8 MiB");
  const run=JSON.parse(await readFile(path,"utf8"));
  assert.equal(run.format,1);
  assert.equal(run.toleranceMm,1e-6);
  assert.ok(Array.isArray(run.frames) && run.frames.length>=1 && run.frames.length<=4);
  const results=[];
  let previous;
  for(const [index,{attempt,frame}] of run.frames.entries()){
    assert.equal(attempt,index);
    const input=projectSchema.parse(frame.geometry);
    if(frame.auto.length){
      const original=structuredClone(input);
      for(const fix of frame.auto)original.sketches.find(s=>s.id===fix.id).strokes=fix.strokes;
      const before=await buildProject(projectSchema.parse(original),AbortSignal.timeout(120000),new Map(),false);
      for(const {partId,code,step,id} of frame.auto){
        const diagnostic=before.issues.find(i=>i.part.id===partId)?.error.diagnostic;
        assert.equal(diagnostic?.code,code);
        assert.equal(diagnostic.step,step);
        assert.equal(diagnostic.sketchId,id);
      }
    }
    // Old traces recorded geometry only. Never apply corrections during replay.
    const built=await buildProject(input,AbortSignal.timeout(120000),new Map(),false,
      undefined,undefined,frame.assemblyChecked?"check":undefined);
    const packets=built.items.map(item=>item.solid.packet);
    const bounds=packets.length?projections(packets,null):undefined;
    const check=!built.issues.length && built.items.length && built.items.every(i=>i.solid.bounds)
      ?await measureGeometry(built.items,AbortSignal.timeout(10000),frame.expected,frame.expectedPart):undefined;
    const actual=cadTraceFrame(built,previous,check?{min:[0,0,0],max:check.overall}:bounds,frame.expected,frame.expectedPart,
      check?.status??meshVerdict(built.items,bounds,frame.expected,frame.expectedPart));
    const label="CAD attempt "+attempt+" (original OCCT "+run.engine+")";
    assert.deepEqual(JSON.parse(JSON.stringify(actual.result)),frame.result,label);
    assert.deepEqual(actual.changes,frame.changes,label);
    results.push({attempt,...frame.result,changes:frame.changes,auto:frame.auto.map(s=>s.id)});
    previous=input;
  }
  return results;
}

if(import.meta.main){
  const url=new URL(process.env.MUTIS_CAD_TEST_URL??"http://127.0.0.1:7878");
  assert.ok(url.protocol==="http:" && url.hostname==="127.0.0.1","Only local OCCT is allowed");
  const native=globalThis.fetch;
  globalThis.fetch=(route,options)=>{
    assert.ok(["/api/cad/build-project","/api/cad/dimensions","/api/cad/assembly"].includes(route));
    return native(new URL(route,url),{...options,redirect:"error"});
  };
  console.log(JSON.stringify(await replayCadTrace(process.argv[2]),null,2));
}

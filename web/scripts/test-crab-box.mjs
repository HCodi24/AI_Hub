import test from "node:test";
import assert from "node:assert/strict";
import {buildProject,projectSchema,sideCutCandidate,previewBeforeFailure,change,start,pack,unpack} from "../src/lib/cad/mscad.ts";
import {projections} from "./drawing-reference.ts";
import {mergeStep} from "./step-reference.ts";
import {cadTraceFrame,compileProgram} from "../src/lib/cad/cad-program.ts";
import {verifyGeometry,meshVerdict} from "./mesh-reference.mjs";

// Synthetic reference, not the user's original drawing. Two opposite 4 mm walls.
function fixture(){
  const sketches=[],features=[];
  const rect=(a,b)=>({kind:"rect",a,b,width:1,sweep:90,sides:4,construction:false});
  function op(kind,value,origin,normal,strokes,support="fixed"){
    const id=crypto.randomUUID();
    sketches.push({id,name:"QA",plane:{origin,normal,label:"QA"},strokes});
    features.push({kind,value,axis:0,count:2,sketch:id,support});
  }
  op("extrude",170,[0,0,0],[0,0,1],[rect([0,0],[320,400])]);
  op("cut",155,[0,0,20],[0,0,1],[rect([4,4],[316,396])]);
  for(let i=0;i<5;i++)op("cut",25,[40+i*40,100,0],[0,0,1],[rect([0,0],[8,8])]);
  op("cut",320,[0,0,0],[1,0,0],[rect([50,130],[70,180]),rect([120,150],[140,180]),rect([190,130],[210,180])],"end");
  const body={id:crypto.randomUUID(),name:"Thân",xyz:[0,0,0],folder:"",color:"#113377",yaw:0,shape:null,features};
  const parts=Array.from({length:10},(_,i)=>({folder:"",color:body.color,yaw:0,id:crypto.randomUUID(),name:"Gá "+i,
    xyz:[i*36,i*44,20],shape:{kind:"box",length:8,width:16,height:10}}));
  return projectSchema.parse({name:"QA",parts:[body,...parts],sketches});
}

test("box step 8 identifies incompatible sketch normals",{skip:!process.env.MUTIS_CAD_TEST_URL},async t=>{
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(route,init)=>native(new URL(route,process.env.MUTIS_CAD_TEST_URL),init));
  const result=await buildProject(fixture(),AbortSignal.timeout(30000),new Map(),false,undefined,0);
  assert.equal(result.issues[0].error.diagnostic.code,"INVALID_SUPPORT");
  assert.equal(result.issues[0].error.diagnostic.step,8);
  assert.equal(result.issues[0].error.fixedCut,true);
});

test("no invented prefix at step one, after a second failure, or for a waiting part",async t=>{
  const doc=fixture(),part=doc.parts[0],signal=new AbortController().signal;
  const request=t.mock.method(globalThis,"fetch",async()=>Response.json({code:"INVALID_SOLID",step:3},{status:422}));
  const issue=(step,status="failed")=>({status,part,error:Object.assign(Error("QA"),{diagnostic:{partId:part.id,step}})});
  for(const failure of [issue(1),issue(8,"waiting"),issue(9)]){
    assert.equal(await previewBeforeFailure(doc,failure,signal,new Map()),undefined);
  }
  assert.equal(request.mock.callCount(),0);
  assert.equal(await previewBeforeFailure(doc,issue(8),signal,new Map()),undefined);
  assert.equal(request.mock.callCount(),1);
  assert.equal(request.mock.calls[0].arguments[0],"/api/cad/preview-step");
  const body=JSON.parse(request.mock.calls[0].arguments[1].body);
  assert.equal(body.failed,8);
  assert.equal(body.request.features.length,8);
  assert.equal(part.features.length,8);
});

test("11-part box: broken step 8, repaired slots and protruding accessories",{skip:!process.env.MUTIS_CAD_TEST_URL},async t=>{
  const native=globalThis.fetch,calls=[];
  t.mock.method(globalThis,"fetch",(route,init)=>{
    if(route==="/api/cad/mscad/pack" || route==="/api/cad/mscad/open")return native(new URL(route,process.env.MUTIS_CAD_TEST_URL),init);
    if(route==="/api/cad/preview-step"){
      calls.push("preview");
      return native(new URL(route,process.env.MUTIS_CAD_TEST_URL),init);
    }
    assert.equal(route,"/api/cad/build-project");
    calls.push(JSON.parse(init.body).cached.filter(v=>!v).length);
    return native(new URL(route,process.env.MUTIS_CAD_TEST_URL),init);
  });
  const signal=AbortSignal.timeout(60000),doc=fixture(),began=performance.now();
  const a=await buildProject(doc,signal,new Map(),true);
  assert.equal(a.items.length,10);
  assert.equal(a.issues[0].error.diagnostic.step,8);
  const mid=performance.now();
  const preview=await previewBeforeFailure(doc,a.issues[0],signal,a.cache);
  assert.equal(preview.step,7);
  assert.equal(preview.sketch.id,doc.sketches[7].id);
  assert.equal(preview.part.features.length,7);
  assert.equal(a.cache.size,10);
  assert.equal(a.items.length,10);
  assert.equal(doc.parts[0].features.length,8);
  await assert.rejects(previewBeforeFailure(doc,a.issues[0],AbortSignal.abort(),a.cache),{name:"AbortError"});
  const edit=performance.now();
  const fixed=sideCutCandidate(doc,a.issues[0]);
  assert.equal(doc.parts[0].features[7].support,"end");
  assert.equal(fixed.parts[0].features[7].support,"fixed");
  assert.deepEqual(change(change(start(doc),fixed),"undo").current,doc);
  const b=await buildProject(fixed,signal,a.cache);
  assert.deepEqual(b.issues,[]);
  assert.equal(b.items.length,11);
  // Cavity, five floor holes and two sets of 40/20/40 mm slots.
  const expectedVolume=320*400*170-312*392*150-5*8*8*20-2*4*20*(40+20+40);
  assert.ok(Math.abs(b.items[0].solid.volume-expectedVolume)<.01);
  const bounds=projections(b.items.map(x=>x.solid.packet),null);
  assert.throws(()=>verifyGeometry(b.items,bounds,[320,400,170]),/332 × 412 × 170.*X: Thân → Gá 9.*Y: Thân → Gá 9/);
  const id=doc.parts[0].id;
  assert.match(verifyGeometry(b.items,bounds,[320,400,170],id),/Thân · 320 × 400 × 170 mm · Toàn cụm 332 × 412 × 170/);
  assert.throws(()=>verifyGeometry(b.items,bounds,[320,400,170],crypto.randomUUID()),/Thiếu chi tiết/);
  assert.equal(cadTraceFrame(b,doc,bounds,[320,400,170],id,meshVerdict(b.items,bounds,[320,400,170],id)).result.status,"built");
  assert.equal(cadTraceFrame(b,doc,bounds,[320,400,170],undefined,meshVerdict(b.items,bounds,[320,400,170])).result.status,"mismatch");
  assert.ok(Math.abs(preview.solid.volume-b.items[0].solid.volume-16000)<.01);
  assert.deepEqual(calls,[11,"preview",1]);
  console.log("QA ms: initial / preview / edit",Math.round(mid-began),Math.round(edit-mid),Math.round(performance.now()-edit));
  const cold=[],warm=[];
  for(let n=0;n<(process.env.MSCAD_BENCH?10:1);n++){
    const mark=performance.now();
    const full=process.env.MSCAD_BENCH?await buildProject(fixed,signal,new Map()):b;
    const ready=performance.now(),before=calls.length;
    const reopened=await buildProject(fixed,signal,full.cache);
    warm.push(performance.now()-ready);
    cold.push(ready-mark);
    assert.deepEqual(calls.slice(before),[0]);
    assert.equal(reopened.items.length,11);
    assert.ok(reopened.items.every((item,i)=>item.solid===full.items[i].solid));
  }
  if(process.env.MSCAD_BENCH){
    const median=values=>{values.sort((a,b)=>a-b);return ((values[4]+values[5])/2).toFixed(2);};
    console.log("QA median ms: cold / warm",median(cold),median(warm));
  }
  const history=start(fixed);
  assert.deepEqual(await unpack(await pack(history,new Map(b.items.map(i=>[i.part.id,i.solid])))),history);
  const step=mergeStep(b.items.map(i=>new Uint8Array(i.solid.step)),{
    name:"QA",files:b.items.map((_,i)=>({name:"Item "+i}))
  });
  const read=await native(new URL("/api/step-engine",process.env.MUTIS_CAD_TEST_URL),{method:"POST",body:step});
  assert.equal(read.status,200);
  globalThis.self=globalThis;
  await import("../public/native-step.js");
  const meshes=self.decodeNativeStep(await read.arrayBuffer()).meshes;
  assert.equal(meshes.length,11);
  const body=meshes.find(m=>m.brep_faces.length>6);
  assert.ok(body);
  const positions=body.attributes.position.array;
  for(const y of [50,70,120,140,190,210]){
    const bottom=y===120 || y===140?150:130;
    for(const x of [0,4,316,320])assert.ok(positions.some((v,i)=>i%3===0 && v===x && positions[i+1]===y && positions[i+2]===bottom));
  }
});

test("dimension scope resolves once and never silently falls back to the assembly",()=>{
  const doc=fixture(),id=doc.parts[0].id;
  const compile=part=>compileProgram(doc,{op:"program",parts:[{id,name:"Thân mới"}],
    expect:{part,size:[320,400,170]}},x=>projectSchema.parse(x));
  for(const target of [id,1])assert.equal(compile(target).expectedPart,id);
  for(const target of [0,12,crypto.randomUUID()])assert.throws(()=>compile(target));
  assert.equal(compile(undefined).expectedPart,undefined);
});

test("never detach a shared, outward, bound or through cut",{skip:!process.env.MUTIS_CAD_TEST_URL},async t=>{
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(route,init)=>native(new URL(route,process.env.MUTIS_CAD_TEST_URL),init));
  for(const mode of ["shared","outward","bound","through","offset"]){
    const doc=fixture(),part=doc.parts[0],cut=part.features[7],side=doc.sketches[7];
    if(mode==="shared")part.features.push({...cut});
    if(mode==="outward")cut.value=-10;
    if(mode==="bound")doc.bindings=[{id:side.id,field:"plane.origin.0"}];
    if(mode==="through")cut.support="through";
    if(mode==="offset")side.plane.origin[0]=1;
    const result=await buildProject(doc,AbortSignal.timeout(20000),new Map(),false,undefined,0);
    assert.equal(result.issues.length,1);
    assert.equal(sideCutCandidate(doc,result.issues[0]),undefined,mode);
  }
});

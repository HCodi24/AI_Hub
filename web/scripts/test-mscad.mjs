import frames from "./cad-frames.cjs";
import assert from "node:assert/strict";
import test from "node:test";
import { pathPoints, mirror } from "../src/lib/cad/sketch.ts";
import { unzipSync } from "fflate";
import { start, change, serialize, deserialize, pack, unpack, buildSolid, buildWithRepair, buildProject } from "../src/lib/cad/mscad/index.ts";

const baseUrl=process.env.MUTIS_CAD_TEST_URL??"http://127.0.0.1:7878";
test("Bezier controls survive save, reopen and preview",()=>{
  const curve={kind:"bezier",a:[10,0],b:[0,0],controls:[[10,8],[0,8]],width:1,sides:6,sweep:90,construction:false};
  const sketch={id:crypto.randomUUID(),name:"Cap",plane:{origin:[0,0,0],normal:[0,0,1],label:"XY"},strokes:[curve]};
  const history=start({name:"QA",parts:[],sketches:[sketch]});
  const saved=deserialize(serialize(history)).current.sketches[0].strokes[0];
  assert.deepEqual(saved,curve);
  assert.deepEqual(pathPoints(saved)[64],[5,6]);
  assert.deepEqual(pathPoints(mirror(saved,0))[64],[5,-6]);
});
const part = {
  id: crypto.randomUUID(), name: "Đế", folder: "Khung", color: "#26735b",
  xyz: [10,20,30], yaw: Math.PI / 2,
  shape: { kind: "box", length: 100, width: 50, height: 20 },
};
const h = start({name: "Cụm thử", parts: [part]});
const resized = { ...part, shape: { ...part.shape, length: 200 } };
const edited = change(h,{ ...h.current, parts: [resized] });
const box=(name,length)=>({...part,id:crypto.randomUUID(),name,shape:{...part.shape,length}});
const mounted=(p,parent)=>({...p,mount:{kind:"plane",parent:parent.id,offset:[0,0,0],rotation:[0,0,0],value:0,fixed:false}});
test("partial tray keeps independent solids, retries only rim and attachment, never exports stale parts",async t=>{
  const base=box("Đáy",400), left=box("Thành trái",300), right=box("Thành phải",301);
  const rim=box("Viền sau",315), clip=mounted(box("Gá",25),rim);
  const source=start({name:"Khay",parts:[base,clip,left,rim,right]});
  const original=globalThis.fetch;
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    assert.equal(url,"/api/cad/build-project");
    const input=JSON.parse(init.body);
    calls.push(input);
    if(process.env.MSCAD_LOCAL)return original(baseUrl+url,init);
    const failed=input.parts[3].features?.length;
    return frames([0,3,1,2,4].map(index=>failed && index===3?{index,error:{code:"NO_MATCHING_EDGE",step:1}}:
      failed && index===1?{index,waiting:3}:{index,cached:input.cached[index] && (index!==1 || input.cached[3])}));
  });
  const signal=new AbortController().signal;
  const stream=[];
  const full=await buildProject(source.current,signal,new Map(),false,item=>stream.push(item.part.name));
  assert.deepEqual(stream,["Đáy","Viền sau","Gá","Thành trái","Thành phải"]);
  assert.equal(calls.length,1);
  assert.equal(full.items.length,5);
  const bad={...rim,features:[{kind:"fillet",value:10000,axis:0,count:2}]};
  const draft=deserialize(serialize(change(source,{...source.current,parts:[base,clip,left,bad,right]})));
  const visible=[];
  const partial=await buildProject(draft.current,signal,full.cache,false,item=>visible.push(item.part.name));
  assert.deepEqual(visible,["Đáy","Thành trái","Thành phải"]);
  assert.deepEqual(partial.items.map(i=>i.part.name),["Đáy","Thành trái","Thành phải"]);
  assert.deepEqual(partial.issues.map(i=>[i.part.name,i.status]),[["Gá","waiting"],["Viền sau","failed"]]);
  assert.equal(partial.items[2].solid,full.items[4].solid);
  await assert.rejects(pack(draft,new Map(partial.items.map(i=>[i.part.id,i.solid]))),/Chưa dựng xong/);
  const reopened=await buildProject(draft.current,signal,new Map());
  assert.equal(reopened.items.length,3);
  assert.equal(reopened.issues.length,2);
  calls.length=0;
  const fixed=await buildProject(change(draft,"undo").current,signal,partial.cache);
  assert.deepEqual(calls.map(c=>c.cached),[[true,false,true,false,true]]);
  assert.deepEqual(fixed.items.map(i=>i.part.id),source.current.parts.map(p=>p.id));
  assert.equal(fixed.issues.length,0);
  calls.length=0;
  const wider={...rim,shape:{...rim.shape,length:317}};
  const rebuilt=await buildProject({...source.current,parts:[base,clip,left,wider,right]},signal,fixed.cache);
  // Only Rust can resolve the current placement of the mounted clip.
  assert.deepEqual(calls.map(c=>c.cached),[[true,false,true,false,true]]);
  assert.notEqual(rebuilt.items[1].solid,fixed.items[1].solid);
  const stopped=new AbortController(),seen=[];
  await assert.rejects(buildProject(source.current,stopped.signal,full.cache,false,item=>{
    seen.push(item.part.name);
    stopped.abort();
  }),{name:"AbortError"});
  assert.deepEqual(seen,["Đáy"]);
});

test("shared sketches invalidate only their consumers, cycles and missing parents stay isolated",async t=>{
  const id=crypto.randomUUID();
  const a=box("A",10),b=box("B",20),other=box("Đáy",50);
  const feature=value=>({kind:"extrude",value,sketch:id,count:2,axis:0});
  const consumers=[{...a,shape:null,features:[feature(5)]},{...b,shape:null,features:[feature(10)]}];
  const doc={name:"Test",parts:[...consumers,other],sketches:[{id,plane:{origin:[0,0,0],normal:[0,0,1]},strokes:[{kind:"rect",a:[0,0],b:[10,10],width:1,sides:4,sweep:90,construction:false}]}]};
  const signal=new AbortController().signal;
  const native=globalThis.fetch;
  const calls=t.mock.method(globalThis,"fetch",async(url,init)=>{
    if(process.env.MSCAD_LOCAL)return native(baseUrl+url,init);
    const {cached}=JSON.parse(init.body);
    return frames(cached.length===5?[{index:1,error:{cycle:[1,2],code:"CYCLE"}},{index:2,error:{cycle:[1,2],code:"CYCLE"}},
      {index:3,error:{code:"MISSING_PARENT"}},{index:0,waiting:1},{index:4,cached:true}]:cached.map((hit,index)=>({index,cached:hit})));
  });
  const initial=await buildProject(doc,signal,new Map());
  calls.mock.resetCalls();
  doc.sketches[0].strokes=[{kind:"rect",a:[0,0],b:[20,10],width:1,sides:4,sweep:90,construction:false}];
  const edited=await buildProject(doc,signal,initial.cache);
  assert.equal(calls.mock.callCount(),1);
  assert.deepEqual(JSON.parse(calls.mock.calls[0].arguments[1].body).cached,[false,false,true]);
  assert.equal(edited.items[2].solid,initial.items[2].solid);
  const blocked=mounted(box("Gá",30),a);
  const missing=mounted(box("Thiếu",40),box("Missing",60));
  const cyclic=await buildProject({...doc,parts:[blocked,mounted(a,b),mounted(b,a),missing,other]},signal,edited.cache);
  assert.deepEqual(cyclic.issues.map(i=>i.status),["waiting","failed","failed","failed"]);
  assert.match(cyclic.issues[1].error.message,/vòng/);
  assert.match(cyclic.issues[3].error.message,/Thiếu/);
  assert.equal(cyclic.items[0].part.id,other.id);
  const controller=new AbortController();
  controller.abort();
  await assert.rejects(buildProject(doc,controller.signal,edited.cache),{name:"AbortError"});
});
test("repair is verified once, stays reversible and never changes shared or bound sketches",async t=>{
  const line=(a,b)=>({kind:"line",a,b,width:1,sides:6,sweep:90,construction:false});
  const id=crypto.randomUUID();
  const strokes=[line([0,0],[20,0]),line([20,0],[20,10]),line([20,10],[0,10]),line([0,10],[0,0])];
  const sketch={id,name:"Viền",plane:{origin:[0,0,0],normal:[0,0,1],label:"XY"},
    strokes:[...strokes.slice(0,3),line([0,10],[0,0.000001])]};
  const body={...part,shape:null,features:[{kind:"extrude",sketch:id,value:5,axis:0,count:2}]};
  const history=start({name:"Khay",parts:[body],sketches:[sketch]});
  const initial=serialize(history);
  const signal=new AbortController().signal;
  const failure={code:"OPEN_PROFILE",step:1,sketch:1,repair:{strokes,removed:0,joined:1,maxShiftMm:1e-6}};
  const native=globalThis.fetch;
  let requests=0, reject=false;
  t.mock.method(globalThis,"fetch",async(url,init)=>{
    requests++;
    if(process.env.MSCAD_LOCAL)return native(baseUrl+url,init);
    if(url==="/api/cad/primitive")return Response.json(failure,{status:422});
    const input=JSON.parse(init.body);
    return frames([{index:input.only,...(reject?{error:failure}:input.sketches[0].strokes.at(-1).b[1]!==0?
      {correction:{...failure,id}}:{})}]);
  });
  const {repair,solid}=await buildWithRepair(body,signal,history.current);
  assert.equal(requests,1);
  assert.ok(Math.abs(solid.volume-1000)<1e-6);
  assert.match(repair.summary,/Viền.*0,000001 mm/);
  assert.equal(serialize(history),initial);
  assert.deepEqual(repair.before,sketch);
  assert.deepEqual(repair.after.strokes,strokes);
  const fixed=deserialize(serialize(change(history,{...history.current,sketches:[repair.after]})));
  assert.deepEqual(change(fixed,"undo").current,history.current);
  assert.deepEqual(change(change(fixed,"undo"),"redo"),fixed);
  assert.equal((await buildWithRepair(body,signal,fixed.current)).repair,undefined);
  assert.equal(requests,2);
  reject=true;
  // Once the gap is closed the oversized fillet fails. Keep the original
  // diagnostic and never commit the temporary sketch to the input document.
  const failsAfterRepair={...body,features:[...body.features,{kind:"fillet",value:10000,axis:0,count:2}]};
  await assert.rejects(buildWithRepair(failsAfterRepair,signal,history.current),/OPEN_PROFILE/);
  assert.equal(serialize(history),initial);
  for(const patch of [
    {parts:[body,{...body,id:crypto.randomUUID()}]},
    {bindings:[{id,field:"strokes.0.b.0"}]},
    {sketches:[{...sketch,constraints:[{kind:"horizontal",i:0}]}]},
    {sketches:[{...sketch,outline:[[[0,0],[20,0]]]}]},
  ]){
    requests=0;
    await assert.rejects(buildWithRepair(body,signal,{...history.current,...patch}),/OPEN_PROFILE/);
    assert.equal(requests,1);
  }
  requests=0;
  await assert.rejects(buildSolid(body,signal,[sketch]),/OPEN_PROFILE/);
  assert.equal(requests,1);
});
test("incomplete and duplicate project frames never produce a finished drawing",async t=>{
  const doc={name:"QA",parts:[part,box("Other",12)]};
  let response;
  t.mock.method(globalThis,"fetch",async()=>response);
  for(response of [frames([{index:0}]),frames([{index:0},{index:0}]),frames([{index:0,cached:true}]),new Response(new Uint8Array([1,0]))]){
    await assert.rejects(buildProject(doc,new AbortController().signal,new Map()),{cause:"service"});
  }
});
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
  globalThis.fetch = (path,init) => fetchLocal(baseUrl + path,init);
  try {
    let history = h;
    for (const length of [100,200]) {
      const p = history.current.parts[0];
      assert.equal(p.shape.length,length);
      const solid = await buildSolid(p,new AbortController().signal);
      const bytes = await pack(history,new Map([[p.id,solid]]));
      const reopened = await unpack(bytes);
      assert.deepEqual(reopened,history);
      const response = await fetchLocal(baseUrl+"/api/cad/primitive", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({shape:reopened.current.parts[0].shape}),
      });
      assert.equal(response.status,200);
      assert.ok(Math.abs(Number(response.headers.get("x-volume-mm3"))-p.shape.length*1000)<1e-6);
      const files=unzipSync(new Uint8Array(await bytes.arrayBuffer()));
      const step=files["geometry/"+p.id+".step"];
      assert.equal(new TextDecoder().decode(step.subarray(0,13)),"ISO-10303-21;");
      const read=await fetchLocal(baseUrl+"/api/step-engine",{method:"POST",body:step});
      assert.equal(read.status,200);
      assert.ok((await read.arrayBuffer()).byteLength>100);
      history = change(reopened, { ...reopened.current, parts: [{ ...p, shape: { ...p.shape, length: 200 } }] });
    }
  } finally { globalThis.fetch=fetchLocal; }
});

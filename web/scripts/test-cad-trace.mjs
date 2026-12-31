import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {buildProject,projectSchema} from "../src/lib/cad/mscad/index.ts";
import {cadTraceFrame,repairScope} from "../src/lib/cad/cad-program/index.ts";
import {projections,pageFor} from "./drawing-reference.ts";
import {replayCadTrace} from "./replay-cad.mjs";

globalThis.self=globalThis;
await import("../public/native-step.js");

test("replay verifies the original gap and the corrected sketch",{skip:!process.env.MUTIS_CAD_TEST_URL},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"qa-sketch-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,"local.trace.json");
  const line=(a,b)=>({kind:"line",a,b,width:1,sides:6,sweep:90,construction:false});
  const strokes=[line([0,0],[20,0]),line([20,0],[20,10]),line([20,10],[0,10]),line([0,10],[0,0])];
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",async(route,init)=>{
    assert.ok(["/api/cad/build-project","/api/cad/dimensions"].includes(route));
    return native(new URL(route,base),init);
  });
  const id=uuid();
  const doc=projectSchema.parse({name:"Test",parts:[{id:uuid(),name:"Base",color:"#123456",folder:"",
    xyz:[0,0,0],yaw:0,shape:null,features:[{kind:"extrude",axis:0,count:2,value:3,sketch:id}]}],
    sketches:[{id,name:"Gap",plane:{label:"XY",normal:[0,0,1],origin:[0,0,0]},
      strokes:[...strokes.slice(0,3),line([0,10],[0,1e-6])]}]});
  const built=await buildProject(doc,AbortSignal.timeout(20000),new Map(),true);
  const frame=cadTraceFrame(built,undefined,projections(built.items.map(i=>i.solid.packet),null));
  assert.equal(frame.auto[0].code,"OPEN_PROFILE");
  await writeFile(path,JSON.stringify({format:1,toleranceMm:1e-6,frames:[{attempt:0,frame}]}));
  const [row]=await replayCadTrace(path);
  assert.deepEqual(row.auto,[id]);
  assert.deepEqual(row.size,[20,10,3]);
});

const uuid=()=>crypto.randomUUID();
const base=process.env.MUTIS_CAD_TEST_URL;
test("trace keeps fit references, signed motion and measured failures without labels",()=>{
  const host=uuid(),sketch=uuid(),obstacle=uuid();
  const fits=[{kind:"opening",host,sketch,feature:1,depth:4,ventCuts:[2,3]},
    {kind:"hinge",host,sketch,feature:2,depth:3,clearance:0.2,angle:-90},
    {kind:"latch",host,sketch,feature:3,depth:7,slideAxis:"Y",travel:-8}];
  const part={id:uuid(),name:"private",fits,folder:"private",color:"#123456",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:10,width:8,height:4}};
  const fitErrors=[{index:1,reason:"TRAVEL",angle:-15,obstacle,volumeMm3:0.6123},
    {index:2,reason:"CLEARANCE",gapMm:0,requiredClearanceMm:0.5,travelMm:-2}];
  const assembly={code:"INVALID_FIT",fitErrors,targets:[{name:"private"}]};
  const frame=cadTraceFrame({doc:{name:"private",parts:[part]},items:[],corrections:[],
    issues:[{part,status:"failed",assembly,error:Error("private")}]});
  assert.deepEqual(frame.geometry.parts[0].fits,fits);
  assert.deepEqual(frame.result.issues[0].fitErrors,fitErrors);
  assert.doesNotMatch(JSON.stringify(frame),/private|#123456/);
});

test("replay rechecks assembly fits and detects changed clearance",{skip:!base},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"qa-fit-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,"fit.trace.json");
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(route,init)=>native(new URL(route,base),init));
  const make=(name,shape,xyz)=>({id:uuid(),name,shape,xyz,yaw:0,folder:"",color:"#123456"});
  const body=make("private",null,[0,0,0]),pin=make("pin",{kind:"cylinder",height:10,radius:5},[20,20,-2]);
  const profiles=["rect","circle"].map(kind=>({id:uuid(),name:"private",plane:{label:"private",origin:[0,0,0],normal:[0,0,1]},
    strokes:[{kind,a:kind==="rect"?[0,0]:[20,20],b:kind==="rect"?[100,50]:[26,20],construction:false,width:1,sides:6,sweep:90}]}));
  body.features=[{kind:"extrude",axis:0,count:2,value:5,sketch:profiles[0].id},
    {kind:"cut",axis:0,count:2,value:10,support:"through",sketch:profiles[1].id}];
  pin.fits=[{kind:"through",host:body.id,feature:2,sketch:profiles[1].id,depth:5,clearance:1.1}];
  const doc=projectSchema.parse({name:"private",parts:[body,pin],sketches:profiles});
  const built=await buildProject(doc,AbortSignal.timeout(20000),new Map(),false,undefined,undefined,"check");
  const frame=cadTraceFrame(built,undefined,projections(built.items.map(i=>i.solid.packet),null));
  assert.equal(frame.result.issues[0].code,"INVALID_FIT");
  assert.equal(frame.result.issues[0].fitErrors[0].requiredClearanceMm,1.1);
  const save=()=>writeFile(path,JSON.stringify({format:1,toleranceMm:1e-6,frames:[{attempt:0,frame}]}));
  await save();
  assert.equal((await replayCadTrace(path))[0].status,"failed");
  frame.geometry.parts[1].fits[0].clearance=0.5;
  await save();
  await assert.rejects(replayCadTrace(path),/CAD attempt 0/);
});
test("anonymous opening replay preserves inferred vents and explicit ventCuts",{skip:!base},async t=>{
  const dir=await mkdtemp(join(tmpdir(),"qa-vents-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,"vents.trace.json");
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(route,init)=>native(new URL(route,base),init));
  const sketch=(name,z,kind,a,b)=>({id:uuid(),name,plane:{label:"private",origin:[0,0,z],normal:[0,0,1]},
    strokes:[{kind,a,b,construction:false,width:1,sides:6,sweep:90}]});
  const rect=(z,r)=>sketch("private",z,"rect",[-r,-r],[r,r]);
  const floor=rect(0,30),opening=rect(0,6),cover=rect(5,8);
  const vent=sketch("Lỗ thông gió private",5,"circle",[0,0],[2,0]);
  const part=(features)=>({id:uuid(),name:"private",folder:"",color:"#123456",shape:null,xyz:[0,0,0],yaw:0,features});
  const extrude=s=>({kind:"extrude",value:5,sketch:s.id,axis:0,count:2});
  const cut=s=>({...extrude(s),kind:"cut",value:10,support:"through"});
  const body=part([extrude(floor),cut(opening)]),door=part([extrude(cover),cut(vent)]);
  door.fits=[{host:body.id,kind:"opening",sketch:opening.id,feature:2,depth:5}];
  for(const explicit of [false,true]){
    if(explicit){vent.name="private";door.fits[0].ventCuts=[2];}
    const doc=projectSchema.parse({name:"private",parts:[body,door],sketches:[floor,opening,cover,vent]});
    const built=await buildProject(doc,AbortSignal.timeout(20000),new Map(),false,undefined,undefined,"check");
    assert.deepEqual(built.issues,[]);
    const frame=cadTraceFrame(built,undefined,projections(built.items.map(i=>i.solid.packet),null));
    assert.equal(frame.geometry.sketches[3].name,explicit?"CAD":"CAD vent");
    assert.doesNotMatch(JSON.stringify(frame),/private|#123456/);
    await writeFile(path,JSON.stringify({format:1,toleranceMm:1e-6,frames:[{attempt:0,frame}]}));
    assert.equal((await replayCadTrace(path))[0].status,"built");
  }
});
for(const code of ["INVALID_SUPPORT","INVALID_VALUE"]){
  test("tray replay: "+code+" preserves the bottom and recovers the rear rim",{skip:!base},async t=>{
    const dir=await mkdtemp(join(tmpdir(),"qa-mscad-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const path=join(dir,"rim.trace.json");
    const native=globalThis.fetch;
    t.mock.method(globalThis,"fetch",async(route,init)=>{
      assert.ok(["/api/cad/build-project","/api/cad/dimensions"].includes(route));
      return native(new URL(route,base),init);
    });
    const bottom={id:uuid(),name:"private",folder:"private",color:"#123456",yaw:0,xyz:[0,0,0],
      shape:{kind:"box",length:400,width:315,height:5}};
    const rect=(origin,normal,a,b)=>({id:uuid(),name:"private",plane:{label:"private",origin,normal},
      strokes:[{kind:"rect",a,b,construction:false,sides:4,width:1,sweep:90}]});
    const rim=rect([0,0,5],[0,0,1],[0,0],[315,10]);
    const tab=rect([160,5,15],[0,1,0],[-5,-5],[5,5]);
    const features=[{kind:"extrude",axis:0,count:2,value:code==="INVALID_VALUE"?0:20,sketch:rim.id}];
    if(code==="INVALID_SUPPORT")features.push({kind:"fuse",support:"end",axis:0,count:2,value:20,sketch:tab.id});
    const rear={...bottom,id:uuid(),shape:null,features};
    const doc=projectSchema.parse({name:"private",parts:[bottom,rear],sketches:[rim,tab,rect([0,0,0],[0,0,1],[1,1],[2,2])]});
    const run={format:1,token:uuid(),chat:uuid(),project:uuid(),revision:uuid(),engine:"fixture",toleranceMm:1e-6,frames:[]};
    async function record(input,previous){
      const built=await buildProject(input,AbortSignal.timeout(20000),new Map(),true);
      const packets=built.items.map(i=>i.solid.packet);
      const meshes=packets.flatMap(packet=>self.decodeNativeStep(packet).meshes);
      assert.equal(meshes.length,previous?2:1);
      assert.ok(meshes.every(m=>m.index.array.length && m.brep_faces.length &&
        m.attributes.position.array.every(Number.isFinite)));
      const bounds=projections(packets,null);
      const frame=cadTraceFrame(built,previous,bounds,[400,315,25]);
      run.frames.push({attempt:run.frames.length,frame});
      assert.ok(pageFor(projections(packets,2),{title:"QA",author:"",code:"",cut:2,dimensions:true}).lines.length>10);
      return built;
    }
    const before=await record(doc);
    assert.equal(before.issues.length,1);
    const failure=before.issues[0];
    const step=features.length;
    assert.equal(failure.error.diagnostic.code,code);
    assert.equal(failure.error.diagnostic.step,step);
    assert.equal(failure.part.id,rear.id);
    const fixed=repairScope(doc,failure).apply({op:"repair",partId:rear.id,step,
      feature:step===1?{value:20}:{support:"fixed"}});
    const after=await record(projectSchema.parse(fixed),doc);
    assert.deepEqual(after.issues,[]);
    assert.equal(run.frames[0].frame.geometry.sketches.length,step);
    assert.doesNotMatch(JSON.stringify(run),/private|#123456/);
    await writeFile(path,JSON.stringify(run));
    const replay=await replayCadTrace(path);
    assert.deepEqual(replay.map(x=>x.solids),[1,2]);
    assert.deepEqual(replay.map(x=>x.size),[[400,315,5],[400,315,25]]);
    assert.deepEqual(replay[1].changes,[rear.id]);
    assert.equal(replay[1].status,"built");
    if(step===2){
      const script=fileURLToPath(new URL("./replay-cad.mjs",import.meta.url));
      assert.deepEqual(JSON.parse(execFileSync(process.execPath,[script,path],{encoding:"utf8"})),replay);
    }
    run.frames[0].frame.result.issues[0].step=9;
    await writeFile(path,JSON.stringify(run));
    await assert.rejects(replayCadTrace(path),/CAD attempt 0/);
  });
}

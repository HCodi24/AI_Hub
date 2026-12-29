import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {buildProject,projectSchema} from "../src/lib/cad/mscad.ts";
import {cadTraceFrame,repairScope} from "../src/lib/cad/cad-program.ts";
import {projections,pageFor} from "../src/lib/cad/technical.ts";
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
    assert.equal(route,"/api/cad/primitive");
    if(JSON.parse(init.body).features[0].sketch.strokes.at(-1).b[1]!==0)
      return Response.json({code:"OPEN_PROFILE",step:1,sketch:1,
        repair:{strokes,removed:0,joined:1,maxShiftMm:1e-6}},{status:422});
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
for(const code of ["INVALID_SUPPORT","EXTRUDE_FAILED"]){
  test("tray replay: "+code+" preserves the bottom and recovers the rear rim",{skip:!base},async t=>{
    const dir=await mkdtemp(join(tmpdir(),"qa-mscad-"));
    t.after(()=>rm(dir,{recursive:true,force:true}));
    const path=join(dir,"rim.trace.json");
    const native=globalThis.fetch;
    t.mock.method(globalThis,"fetch",async(route,init)=>{
      assert.equal(route,"/api/cad/primitive");
      const first=JSON.parse(init.body).features?.[0];
      // The native zero-depth guard is tested directly in Rust. Public preflight rejects zero earlier.
      if(first?.value===0)return Response.json({code:"EXTRUDE_FAILED",step:1,sketch:1},{status:422});
      return native(new URL(route,base),init);
    });
    const bottom={id:uuid(),name:"private",folder:"private",color:"#123456",yaw:0,xyz:[0,0,0],
      shape:{kind:"box",length:400,width:315,height:5}};
    const rect=(origin,normal,a,b)=>({id:uuid(),name:"private",plane:{label:"private",origin,normal},
      strokes:[{kind:"rect",a,b,construction:false,sides:4,width:1,sweep:90}]});
    const rim=rect([0,0,5],[0,0,1],[0,0],[315,10]);
    const tab=rect([160,5,15],[0,1,0],[-5,-5],[5,5]);
    const features=[{kind:"extrude",axis:0,count:2,value:code==="EXTRUDE_FAILED"?0:20,sketch:rim.id}];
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

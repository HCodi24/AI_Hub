import test from "node:test";
import assert from "node:assert/strict";
import {prepareStep} from "../src/lib/cad/merge-step.ts";
import {buildSolid,buildProject,inspectAssembly,canSaveFitDraft,start,serialize,deserialize,unpack} from "../src/lib/cad/mscad/index.ts";
import {partsFor,partTree,filterGroups,changeVisibility,isVisible} from "../src/lib/cad/assembly-parts.ts";
import {betterDraft,repairProgress,repairScope,reviewProgram} from "../src/lib/cad/cad-program/index.ts";
import {cadRepairPrompt,cadPrompt,cadPayload} from "../src/lib/cad/ai-cad.ts";
import {pack,projectSchema} from "../src/lib/cad/mscad/index.ts";
import {projections,pageFor,dxf} from "./drawing-reference.ts";
const base=process.env.MUTIS_CAD_TEST_URL;
test("OCCT isolates two broken profiles, repairs the body first and keeps good parts",{skip:!base},async t=>{
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(path,init)=>native(new URL(path,base),init));
  const make=(name,x)=>({id:crypto.randomUUID(),name,folder:"",color:"#112233",xyz:[x,0,0],yaw:0,shape:null});
  const line=(a,b)=>({kind:"line",a,b,sides:6,width:1,sweep:90,construction:false});
  const profile=name=>({id:crypto.randomUUID(),name,plane:{label:"XY",origin:[0,0,0],normal:[0,0,1]},
    strokes:[line([0,0],[70,0]),line([70,0],[70,10]),line([70,10],[0,10]),line([0,10],[0,1])]});
  const lid=profile("Lid"),body=profile("Body");
  const feature=(s,kind,value)=>[{kind,value,axis:1,count:2,sketch:s.id}];
  const box={kind:"box",length:5,width:5,height:5};
  const doc=projectSchema.parse({name:"QA",sketches:[lid,body],parts:[
    {...make("Lid",100),features:feature(lid,"extrude",5)},
    {...make("Handle",200),shape:box},{...make("Spout",250),shape:box},
    {...make("Body",0),features:feature(body,"revolve",360)}
  ]});
  for(const decline of [false,true]){
    const calls=[],builds=[];
    const result=reviewProgram(doc,async candidate=>{
      const built=await buildProject(projectSchema.parse(candidate),AbortSignal.timeout(15000),builds.at(-1)?.cache??new Map(),true);
      builds.push(built);
      return built;
    },async (data,attempt)=>{
      calls.push(data.part.name);
      const id=data.editableSketch;
      if(attempt===1){
        assert.equal(id,body.id);
        assert.equal(data.otherFailures[0].partId,doc.parts[0].id);
        assert.match(cadRepairPrompt(data,attempt,"qa"),/otherFailures/);
        if(decline)return null;
      }
      const strokes=structuredClone(data.sketches.find(s=>s.id===id).strokes);
      strokes[3].b=[0,0];
      return {op:"repair",partId:data.part.id,step:1,sketch:{id,strokes}};
    },()=>{});
    if(decline){
      await assert.rejects(result,/AI không có phương án/);
      assert.deepEqual(builds.at(-1).issues.map(i=>i.part.name),["Body"]);
    }else{
      const completed=await result;
      assert.equal(completed.items.length,4);
      const bounds=completed.items.find(i=>i.part.name==="Body").solid.bounds;
      assert.ok(Math.abs(bounds[3]-bounds[0]-140)<1e-5);
    }
    assert.deepEqual(calls,["Body","Lid"]);
    assert.deepEqual(builds.map(b=>b.items.length),decline?[2,3]:[2,3,4]);
    for(const good of builds[0].items){
      assert.equal(builds.at(-1).items.find(i=>i.part.id===good.part.id).solid,good.solid);
    }
  }
});
test("nested MSCAD program moves one assembly, preserves IDs and reopens at its new position",
  {skip:!base || !process.env.MSCAD_LOCAL},async t=>{
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(path,init)=>native(new URL(path,base),init));
  const compile=async(doc,command)=>{
    const result=await (await fetch("/test/compile",{method:"POST",headers:{"Content-Type":"application/json"},
      body:JSON.stringify({doc,command})})).json();
    assert.equal(result.error,undefined);
    return projectSchema.parse(result.doc);
  };
  const empty={name:"Projector",parts:[]};
  const prompt=cadPrompt(empty,undefined,"Dựng cụm ống kính","p4");
  const example=prompt.split("For assemblies use nested groups")[1].split("Example: ")[1];
  const cmd=cadPayload("CAD_p4\n"+example,"p4");
  cmd.groups.unshift({id:"Stand"});
  cmd.groups[1].parent="Stand";
  cmd.parts.push({name:"Base",group:"Stand",shape:{kind:"box",length:40,width:40,height:4}});
  const doc=await compile(empty,cmd);
  const before=await buildProject(doc,t.signal,new Map());
  assert.equal(before.items.length,3);
  const parts=before.items.flatMap(({part,treePath},i)=>partsFor(part.id,[{name:part.name}],i,treePath,true));
  const stand=partTree(parts).children.get("group:Stand");
  const lens=stand.children.get("group:Body").children.get("group:Lens");
  assert.deepEqual(lens.all.map(p=>p.label).sort(),["Glass","Rim"]);
  const hidden=changeVisibility(new Set(),lens.all,false);
  assert.deepEqual(parts.filter(p=>isVisible(p,hidden)).map(p=>p.label),["Base"]);
  assert.equal(changeVisibility(hidden,lens.all,true).size,0);
  const edit=cadPayload("CAD_p4\n"+example.split("Move a group with ")[1],"p4");
  const moved=await compile(doc,edit);
  assert.deepEqual(moved.parts.map(p=>p.id),doc.parts.map(p=>p.id));
  assert.deepEqual(moved.sketches,doc.sketches);
  const built=await buildProject(moved,t.signal,before.cache);
  const archive=await pack(start(moved),new Map(built.items.map(x=>[x.part.id,x.solid])));
  const reopened=(await unpack(archive)).current;
  assert.deepEqual(reopened.groups,moved.groups);
  const after=await buildProject(reopened,t.signal,new Map());
  assert.equal(after.items.length,3);
  for(const item of after.items){
    const prior=before.items.find(x=>x.part.id===item.part.id);
    assert.deepEqual(item.treePath,prior.treePath);
    const dy=item.part.group==="Lens"?3:0;
    for(let i=0;i<6;i++)assert.ok(Math.abs(item.solid.bounds[i]-prior.solid.bounds[i]-(i%3===1?dy:0))<1e-5);
  }
});
test("MSCAD tree keeps mesh indexes, search, visibility and separate folder paths",()=>{
  const groups=["A","B","C"].map((name,i)=>{
    const file=name+"-12345678.step";
    return {file,parts:partsFor(file,[{name}],i,[i===1?"Thân máy":"Ống kính","Vòng"])};
  });
  const parts=groups.flatMap(g=>g.parts),root=partTree(parts);
  const branch=[...root.children.values()][0];
  assert.deepEqual(branch.all.map(x=>x.index),[0,2]);
  assert.deepEqual(filterGroups(groups,"ong kinh").flatMap(g=>g.matches),branch.all);
  const hidden=changeVisibility(new Set(),branch.all,false);
  assert.deepEqual(parts.map(p=>isVisible(p,hidden)),[false,true,false]);
  assert.equal(changeVisibility(hidden,branch.all,true).size,0);
});
test("saved MSCAD projector trees survive rebuild and geometry cache reuse",
  {skip:!base || !process.env.MSCAD_TREE_FILES},async t=>{
  const {readFileSync}=await import("node:fs");
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(path,init)=>native(new URL(path,base),init));
  for(const file of JSON.parse(process.env.MSCAD_TREE_FILES)){
    const {current:doc}=await unpack(new Blob([readFileSync(file)]));
    const original=serialize(start(doc));
    const built=await buildProject(doc,t.signal,new Map());
    assert.equal(built.items.length,doc.parts.length);
    const cached=await buildProject(doc,t.signal,built.cache);
    assert.deepEqual(cached.items.map(x=>x.treePath),built.items.map(x=>x.treePath));
    const parts=built.items.flatMap(({part,treePath},i)=>partsFor(part.id,[{name:part.name}],i,treePath));
    const branches=[...partTree(parts).children.values()];
    console.log("MSCAD tree",parts.length,branches.map(b=>b.name+" "+b.all.length).join(", "));
    assert.equal(branches.reduce((n,b)=>n+b.all.length,0),parts.length);
    for(const name of ["Chỉnh nét","Ống kính","Chân đế","Nút điều khiển","Thân máy"])
      assert.ok(branches.some(b=>b.name===name),name);
    assert.equal(serialize(start(doc)),original);
  }
});
test("fit progress compares shortfalls, uncovered area and collision volume separately",()=>{
  const errors=[
    {reason:"DEPTH",requiredDepthMm:7,engagementMm:5},
    {reason:"CLEARANCE",requiredClearanceMm:0.5,gapMm:0.1},
    {reason:"COVERAGE",missingAreaMm2:991.449},
    {reason:"TRAVEL",volumeMm3:0.6123}
  ];
  const score=fitErrors=>({...repairProgress([{status:"waiting"},{status:"failed",
    assembly:{code:"SOLID_OVERLAP",fit:fitErrors[0],fitErrors}}]),warnings:0});
  const original=score(errors);
  assert.deepEqual(original,{failures:5,warnings:0,fitMetrics:{shortfallMm:2.4,missingAreaMm2:991.449,volumeMm3:0.6123}});
  assert.deepEqual(score([...errors].reverse()),original);
  assert.equal(betterDraft(score(errors.slice(1)),original),true);
  errors[0].engagementMm=6;
  assert.equal(betterDraft(score(errors),original),true);
  errors[3].volumeMm3=1;
  assert.equal(betterDraft(score(errors),original),false);
  delete errors[3].volumeMm3;
  assert.equal(betterDraft(score(errors),original),false);
});
test("repair chooses the latch in either issue and fit order, skipping a blocked hinge",async()=>{
  const id=()=>crypto.randomUUID(),host={id:id()},door={id:id()};
  const latch={id:id(),xyz:[0,0,0],fits:[
    {host:host.id,kind:"latch",feature:2,slideAxis:"X",depth:4,travel:-5},
    {host:host.id,kind:"slot",feature:3,clearance:0.5}]};
  const doc={parts:[host,door,latch]};
  const failed=(part,errors)=>({part,status:"failed",error:Error("blocked"),
    assembly:{code:"INVALID_FIT",partId:part.id,locked:false,fit:errors[0],fitErrors:errors}});
  const blocked=failed(door,[{index:0,reason:"TRAVEL"}]);
  const entry={index:0,reason:"NO_ENTRY"},gap={index:1,reason:"CLEARANCE",gapMm:0,requiredClearanceMm:0.5};
  for(const errors of [[entry,gap],[gap,entry]]){
    const issue=failed(latch,errors);
    assert.equal(repairScope(doc,issue).data.fitRepair.advanceLimit,5);
    for(const issues of [[blocked,issue],[issue,blocked]]){
      let calls=0;
      await assert.rejects(reviewProgram(doc,async()=>({doc,issues}),async (data,_attempt,_error,failures)=>{
        calls++;
        assert.equal(failures,3);
        assert.equal(data.diagnostic.fitMetrics.shortfallMm,0.5);
        assert.equal(data.part.id,latch.id);
        assert.equal(data.assembly.fit.reason,"NO_ENTRY");
        assert.equal(data.assembly.fitErrors.length,2);
        throw Error("selected");
      },()=>{}),/selected/);
      assert.equal(calls,1);
    }
    assert.equal(issue.assembly.fit,errors[0]);
  }
});
test("failed hosts precede dependent parts regardless of report order",async()=>{
  const make=()=>({id:crypto.randomUUID(),features:[{kind:"cut",value:3}]});
  const host=make(),child={...make(),mount:{parent:host.id}},pin={...make(),fits:[{host:child.id}]};
  const doc={parts:[pin,child,host]};
  const failed=part=>({part,status:"failed",error:Object.assign(Error("bad"),{
    diagnostic:{code:"CUT_NO_EFFECT",partId:part.id,step:1}})});
  const calls=[];
  await assert.rejects(reviewProgram(doc,async()=>({doc,issues:doc.parts.map(failed)}),async data=>{
    calls.push(data.part.id);
    return null;
  },()=>{}),/AI không có phương án/);
  assert.deepEqual(calls,[host.id]);
  for(const issues of [doc.parts.map(failed),doc.parts.map(failed).reverse()]){
    await assert.rejects(reviewProgram(doc,async()=>({doc,issues}),async data=>{
      assert.equal(data.part.id,host.id);
      throw Error("host selected");
    },()=>{}),/host selected/);
  }
});
test("sliding latch keeps signed stroke and reports linear collisions in millimetres",async t=>{
  const make=name=>({id:crypto.randomUUID(),name,folder:"",color:"#112233",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:40,width:40,height:10}});
  const host=make("Base"),part=make("Bolt");
  const fit={host:host.id,kind:"latch",feature:2,sketch:crypto.randomUUID(),depth:2,clearance:0.5,slideAxis:"Y",travel:-8};
  part.fits=[fit];
  const doc=deserialize(serialize(start({name:"Test",parts:[host,part]}))).current;
  assert.deepEqual(doc.parts[1].fits,[fit]);
  assert.throws(()=>start({...doc,parts:[host,{...part,fits:[{...fit,travel:0}]}]}));
  const detail={index:0,reason:"SLIDE",travelMm:-3.5,obstacle:host.id,volumeMm3:0.1};
  t.mock.method(globalThis,"fetch",async()=>Response.json({corrections:[],issues:[{
    partId:part.id,code:"INVALID_FIT",bounds:[0,0,0,40,40,10],outside:false,locked:false,targets:[],fit:detail,fitErrors:[detail]}]}));
  const {inspectAssembly}=await import("../src/lib/cad/mscad/index.ts");
  const report=await inspectAssembly(doc,AbortSignal.timeout(3000));
  assert.match(report.issues[0].error.message,/Base.*-3.500 mm.*Y/);
  assert.throws(()=>repairScope(doc,report.issues[0]),/trượt/);
  Object.assign(detail,{reason:"DEPTH",engagementMm:1.9996,requiredDepthMm:2});
  const {issues}=await inspectAssembly(doc,AbortSignal.timeout(3000));
  assert.match(issues[0].error.message,/1\.999600 mm.*thiếu 0\.0004 mm/);
  const patch=advanceMm=>({op:"repair",partId:part.id,step:2,fit:{advanceMm}});
  const scope=repairScope(doc,issues[0]);
  const moved=scope.apply(patch(0.0004));
  assert.deepEqual(moved.parts[1].xyz,[0,0.0004,0]);
  assert.deepEqual(moved.parts[1].fits,[fit]);
  assert.deepEqual(doc.parts[1].xyz,[0,0,0]);
  for(const n of [-1,0,0.001,8.01])assert.throws(()=>scope.apply(patch(n)));
  let builds=0;
  await assert.rejects(reviewProgram(doc,async candidate=>{
    builds++;
    assert.ok(builds<=2);
    return {doc:candidate,issues:[{...issues[0],part:candidate.parts[1]}]};
  },async()=>patch(0.0004),()=>{}),/thiếu 0\.0004 mm/);
  assert.equal(builds,2);
  assert.throws(()=>repairScope({...doc,bindings:[{id:part.id}]},issues[0]));
  assert.throws(()=>repairScope(doc,{...issues[0],assembly:{...issues[0].assembly,locked:true}}));
});
test("coverage keeps separate edge and interior outlines for the viewer",async t=>{
  const body={id:crypto.randomUUID(),name:"Body",folder:"",color:"#112233",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:200,width:200,height:5}};
  const panel={...body,id:crypto.randomUUID(),name:"Door",fits:[{host:body.id,kind:"opening",
    feature:2,sketch:crypto.randomUUID(),depth:5}]};
  const missingRegions=[
    {edge:true,corners:[[0,0,5],[1,0,5],[1,100,5],[0,100,5]]},
    {edge:false,corners:[[20,20,5],[25,20,5],[25,25,5],[20,25,5]]}
  ];
  const fit={index:0,reason:"COVERAGE",coverage:0.9622,missingAreaMm2:991.449,missingRegions,missingRegionCount:2};
  t.mock.method(globalThis,"fetch",async()=>Response.json({corrections:[],issues:[{
    partId:panel.id,code:"INVALID_FIT",bounds:[0,0,0,200,200,5],outside:false,locked:false,targets:[],fit,fitErrors:[fit]}]}));
  const {inspectAssembly}=await import("../src/lib/cad/mscad/index.ts");
  const {issues}=await inspectAssembly({name:"Door",parts:[body,panel]},AbortSignal.timeout(3000));
  assert.deepEqual(issues[0].assembly.fitErrors[0].missingRegions,missingRegions);
  assert.match(issues[0].error.message,/96\.22%.*991\.449.*đỏ: hở mép.*cam: vùng hở bên trong/);
});
test("assembly sees recovered corners and reordered finishes exactly as saved",async t=>{
  const make=name=>({id:crypto.randomUUID(),name,folder:"",color:"#112233",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:40,width:40,height:10},features:[
      {kind:"fuse",value:10,axis:0,count:2},
      {kind:"fillet",edges:["xmin+ymax|xmax+ymax"],value:2,axis:0,count:2}]});
  const doc={name:"Box",parts:[make("A"),make("B")]};
  let inspected;
  t.mock.method(globalThis,"fetch",async (path,init)=>{
    if(path==="/api/cad/assembly"){
      inspected=JSON.parse(init.body).parts;
      return Response.json({issues:[],corrections:[]});
    }
    return new Response(new Blob([0,1].flatMap(index=>{
      const frame=JSON.stringify({index,bytes:2,stepSize:1,volume:16000,bounds:[0,0,0,40,40,10],
        finishCorrections:[{method:index?"move":"reference",step:2,before:1}]});
      return [new Uint32Array([frame.length]),frame,new Uint8Array(2)];
    })));
  });
  const result=await buildProject(doc,AbortSignal.timeout(3000),new Map(),true,undefined,undefined,"check");
  assert.equal(inspected[0].features[1].edgeBase,1);
  assert.equal(inspected[1].features[0].kind,"fillet");
  assert.equal(doc.parts[1].features[0].kind,"fuse");
  assert.deepEqual(deserialize(serialize(start(result.doc))).current.parts,result.doc.parts);
});
test("finish corrections persist without mutating the source or skipping mandatory steps",async t=>{
  const finish={kind:"fillet",edges:["xmin+ymax|xmax+ymax"],value:2,axis:0,count:2,optional:true};
  const part={id:crypto.randomUUID(),name:"Body",folder:"",color:"#112233",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:40,width:40,height:10},features:[finish]};
  const doc={name:"Body",parts:[part]};
  const frame=JSON.stringify({index:0,bytes:2,stepSize:1,volume:16000,bounds:[0,0,0,40,40,10],
    finishCorrections:[{method:"suppress",step:1}]});
  t.mock.method(globalThis,"fetch",async()=>new Response(new Blob([new Uint32Array([frame.length]),frame,new Uint8Array(2)])));
  const build=()=>buildProject(doc,AbortSignal.timeout(3000),new Map(),true);
  const result=await build();
  assert.equal(result.warnings.length,1);
  assert.equal(finish.suppressed,undefined);
  assert.equal(deserialize(serialize(start(result.doc))).current.parts[0].features[0].suppressed,true);
  delete finish.optional;
  await assert.rejects(build(),/bước bo/);
});
test("only a tagged cosmetic seam may be skipped and the warning survives reopening",{skip:!base},async t=>{
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(path,init)=>native(new URL(path,base),init));
  const sketch={id:crypto.randomUUID(),name:"Seam",plane:{label:"XY",origin:[0,0,8],normal:[0,0,1]},
    strokes:[{kind:"rect",a:[1,2],b:[35,2.5],width:1,sides:6,sweep:90,construction:false}]};
  const cut={kind:"cut",value:0.2,axis:0,count:2,sketch:sketch.id};
  const part={id:crypto.randomUUID(),name:"Panel",folder:"",color:"#112233",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:40,width:30,height:5},features:[cut]};
  const doc={name:"Draft",parts:[part],sketches:[sketch]},signal=AbortSignal.timeout(10000);
  const mandatory=await buildProject(doc,signal,new Map(),true);
  assert.equal(mandatory.issues[0].error.diagnostic.code,"CUT_NO_EFFECT");
  cut.optional=true;
  const fixed=await buildProject(doc,signal,new Map(),true);
  assert.equal(fixed.issues.length,0);
  assert.equal(fixed.warnings.length,1);
  assert.equal(cut.suppressed,undefined);
  const replay=await buildProject(deserialize(serialize(start(fixed.doc))).current,signal,new Map());
  assert.equal(replay.doc.parts[0].features[0].suppressed,true);
  assert.deepEqual(replay.warnings,fixed.warnings);
  assert.ok(Math.abs(replay.items[0].solid.volume-6000)<1e-5);
});
test("photo contours survive reopening and a failed projection stays visible as a draft",async t=>{
  const profileLocks=[{photo:2,kind:"inclined",essential:true,plane:"YZ",side:"min",samples:[[0.1,0.02],[0.5,0.1],[0.9,0.18]]}];
  const part={id:crypto.randomUUID(),name:"Body",folder:"",color:"#112233",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:5,width:60,height:40},profileLocks};
  const doc=deserialize(serialize(start({name:"Draft",parts:[part]}))).current;
  assert.deepEqual(doc.parts[0].profileLocks,profileLocks);
  const frame=JSON.stringify({index:0,bytes:2,stepSize:1,volume:12000,bounds:[0,0,0,5,60,40],profileError:"YZ slope"});
  t.mock.method(globalThis,"fetch",async()=>new Response(new Blob([new Uint32Array([frame.length]),frame,new Uint8Array(2)])));
  const result=await buildProject(doc,AbortSignal.timeout(3000),new Map(),true);
  assert.equal(result.items.length,1);
  assert.equal(result.cache.size,0);
  assert.equal(result.issues[0].error.diagnostic.code,"PROFILE_MISMATCH");
  assert.match(result.issues[0].error.message,/YZ slope/);
  assert.throws(()=>repairScope(result.doc,result.issues[0]));
});
test("PROFILE_MISMATCH with shapeStep opens scoped step repair while preserving profileLocks",async t=>{
  const baseId=crypto.randomUUID(),slotId=crypto.randomUUID(),partId=crypto.randomUUID();
  const profileLocks=[{photo:2,kind:"step",essential:true,shapeStep:2,plane:"ZY",side:"max",samples:[[0.15,1],[0.5,0.7],[0.85,1]]}];
  const sketches=[
    {id:baseId,name:"Outer",plane:{label:"XY",origin:[0,0,0],normal:[0,0,1]},
      strokes:[{kind:"rect",a:[0,0],b:[320,400],construction:false,sides:6,width:1,sweep:90}]},
    {id:slotId,name:"SideSlots",plane:{label:"YZ",origin:[320,0,0],normal:[1,0,0]},
      strokes:[{kind:"rect",a:[120,120],b:[200,152],construction:false,sides:6,width:1,sweep:90}]}
  ];
  const part={id:partId,name:"Housing",folder:"",color:"#112233",xyz:[0,0,0],yaw:0,shape:null,profileLocks,
    features:[
      {kind:"extrude",sketch:baseId,value:150,axis:0,count:2},
      {kind:"cut",sketch:slotId,support:"fixed",value:-10,axis:0,count:2}
    ]};
  const doc=deserialize(serialize(start({name:"Box",parts:[part],sketches}))).current;
  assert.deepEqual(doc.parts[0].profileLocks,profileLocks);
  let calls=0;
  t.mock.method(globalThis,"fetch",async(_url,init)=>{
    calls++;
    const body=JSON.parse(init.body);
    const depth=body.parts[0].features[1].value;
    const ok=depth<=-320;
    const frame=new TextEncoder().encode(JSON.stringify({index:0,bytes:2,stepSize:1,volume:12000,bounds:[0,0,0,320,400,150],
      ...(ok?{}:{profileError:"Ảnh 2 · ZY max · \"step\" · Mốc 2 lệch 29.60 mm: Mất chuyển tiếp bậc",
        profileErrorStep:2,profileErrorLock:0,profileErrorMm:29.6})}));
    return new Response(new Blob([new Uint32Array([frame.byteLength]),frame,new Uint8Array(2)]));
  });
  const first=await buildProject(doc,AbortSignal.timeout(3000),new Map(),true);
  assert.equal(first.issues.length,1);
  const issue=first.issues[0];
  assert.equal(issue.error.diagnostic.code,"PROFILE_MISMATCH");
  assert.equal(issue.error.diagnostic.step,2);
  assert.equal(issue.error.diagnostic.sketchId,slotId);
  assert.equal(issue.error.diagnostic.errorMm,29.6);
  assert.deepEqual(issue.error.diagnostic.profileLock,profileLocks[0]);
  assert.deepEqual(issue.error.diagnostic.bounds,[0,0,0,320,400,150]);
  assert.match(issue.error.message,/bước 2 \(cut\)/);
  assert.equal(first.preview,undefined);
  const scope=repairScope(first.doc,issue);
  const prompt=cadRepairPrompt(scope.data,1,"tok");
  assert.match(prompt,/PROFILE_MISMATCH/);
  assert.match(prompt,/both opposite walls/);
  assert.throws(()=>scope.apply({op:"repair",partId,step:1,feature:{value:200}}));
  assert.throws(()=>scope.apply({op:"repair",partId,step:2,feature:{value:-320},profileLocks:[]}));
  const repaired=await reviewProgram(doc,candidate=>buildProject(candidate,AbortSignal.timeout(3000),new Map(),true),
    async(data)=>{
      assert.equal(data.diagnostic.code,"PROFILE_MISMATCH");
      assert.equal(data.diagnostic.step,2);
      return {op:"repair",partId,step:2,feature:{value:-320}};
    },()=>{});
  assert.equal(repaired.issues.length,0);
  assert.equal(repaired.doc.parts[0].features[1].value,-320);
  assert.deepEqual(repaired.doc.parts[0].profileLocks,profileLocks);
  assert.equal(calls,3);
});
test("estimated slope and size allow saving while assembly inspection still runs",async t=>{
  const make=name=>({id:crypto.randomUUID(),name,folder:"",color:"#112233",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:320,width:415,height:150}});
  const doc={name:"Box",parts:[make("Body"),make("Door")],dimensionTarget:{source:"photo",size:[320,395,150]}};
  let inspected=false;
  t.mock.method(globalThis,"fetch",async path=>{
    if(path==="/api/cad/assembly"){inspected=true;return Response.json({issues:[],corrections:[]});}
    return new Response(new Blob([0,1].flatMap(index=>{
      const frame=JSON.stringify({index,bytes:2,stepSize:1,volume:12000,bounds:[0,0,0,320,415,150],
        profileWarnings:index?[]:["55.07 vs 27.92"]});
      return [new Uint32Array([frame.length]),frame,new Uint8Array(2)];
    })));
  });
  const result=await buildProject(doc,AbortSignal.timeout(3000),new Map(),true,undefined,undefined,"align");
  assert.ok(inspected);
  assert.equal(result.issues.length,0);
  assert.equal(result.warnings.length,2);
  assert.match(result.warnings[1],/395.*415/);
  assert.deepEqual(deserialize(serialize(start(result.doc))).current.dimensionTarget,doc.dimensionTarget);
});
test("OCCT keeps the prefix and repairs only the missed upper groove on a sloping housing",{skip:!base},async t=>{
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(path,init)=>native(new URL(path,base),init));
  const rect={kind:"rect",construction:false,sides:6,width:1,sweep:90};
  const points=[[-92,46],[92,46],[92,121],[91.3,127],[89,133],[-92,133]];
  const body={id:crypto.randomUUID(),name:"Body",plane:{label:"XZ",origin:[0,135,0],normal:[0,-1,0]},
    strokes:points.map((a,i)=>({...rect,kind:"line",a,b:points[(i+1)%points.length]}))};
  const grooves={id:crypto.randomUUID(),name:"Joints",plane:{label:"YZ",origin:[91.85,0,0],normal:[1,0,0]},
    strokes:[70,128].map(z=>({...rect,a:[7,z],b:[115,z+0.45]}))};
  const part={id:crypto.randomUUID(),name:"Housing",folder:"",color:"#112233",xyz:[0,0,0],yaw:0,shape:null,
    features:[{kind:"extrude",sketch:body.id,value:135,axis:0,count:2},{kind:"cut",sketch:grooves.id,value:0.15,axis:0,count:2}]};
  const doc={name:"Projector",parts:[part],sketches:[body,grooves]},signal=AbortSignal.timeout(20000);
  const failed=await buildProject(doc,signal,new Map(),false,()=>{});
  assert.equal(failed.issues[0].error.diagnostic.code,"CUT_NO_EFFECT");
  const preview=failed.preview;
  assert.equal(preview.step,1);
  assert.equal(preview.solid.step.byteLength,0);
  assert.ok(preview.solid.packet.byteLength>0);
  assert.equal(failed.items.length,0);
  assert.equal(failed.cache.size,0);
  const fixed=await buildProject(doc,signal,new Map(),true);
  assert.equal(fixed.issues.length,0);
  assert.equal(fixed.corrections.length,1);
  assert.equal(grooves.strokes.length,2);
  assert.deepEqual(fixed.doc.sketches[1],{...grooves,strokes:grooves.strokes.slice(0,1)});
  assert.equal(fixed.doc.parts[0].features.length,3);
  const replay=await buildProject(deserialize(serialize(start(fixed.doc))).current,signal,new Map());
  assert.ok(Math.abs(replay.items[0].solid.volume-fixed.items[0].solid.volume)<1e-6);
  assert.equal(replay.issues.length,0);
  const prefix=await buildSolid({...part,features:part.features.slice(0,1)},signal,[body]);
  assert.ok(replay.items[0].solid.volume<prefix.volume-108*0.45*0.15);
  const locked={...doc,parts:[{...part,fits:[{kind:"contact",host:part.id}]}]};
  assert.equal((await buildProject(locked,signal,new Map(),true)).issues[0].error.diagnostic.code,"CUT_NO_EFFECT");
});
test("raw build-project recovers the original projector without a client retry",{skip:!base || !process.env.MSCAD_PROJECTOR},async()=>{
  const {readFileSync}=await import("node:fs");
  const doc=JSON.parse(readFileSync(process.env.MSCAD_PROJECTOR,"utf8"));
  const response=await fetch(new URL("/api/cad/build-project",base),{method:"POST",headers:{"Content-Type":"application/json"},
    body:JSON.stringify({...doc,cached:doc.parts.map(()=>false),repair:true,preview:true})});
  assert.equal(response.status,200);
  const data=Buffer.from(await response.arrayBuffer());
  const frames=[];
  for(let offset=0;offset<data.length;){
    const n=data.readUInt32LE(offset);offset+=4;
    const m=JSON.parse(data.toString("utf8",offset,offset+n));
    assert.ok(!m.error && m.stepSize>0 && m.bytes>m.stepSize,JSON.stringify(m.error));
    frames.push(m);offset+=n+m.bytes;
  }
  assert.equal(frames.length,41);
  const housing=frames.find(m=>m.index===0);
  assert.equal(housing.grooveCorrection.step,7);
  assert.equal(housing.grooveCorrection.features.length,8);
  assert.ok(Math.abs(housing.volume-2346584.27785724)<0.001);
});
test("a verified cut updates the persisted feature and sketch without altering the input",async t=>{
  const id=crypto.randomUUID();
  const sketch={id,name:"Bore",plane:{label:"XY",origin:[0,0,9],normal:[0,0,1]},
    strokes:[{kind:"circle",a:[20,20],b:[26,20],construction:false,sides:6,width:1,sweep:90}]};
  const part={id:crypto.randomUUID(),name:"Body",folder:"",color:"#112233",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:40,width:40,height:5},features:[{kind:"cut",sketch:id,value:5,axis:0,count:2}]};
  const doc={name:"Draft",parts:[part],sketches:[sketch]};
  const meta=JSON.stringify({index:0,bytes:2,stepSize:1,volume:7434.5,bounds:[0,0,0,40,40,5],
    cutCorrection:{step:1,id,method:"shift",origin:[0,0,5],value:-5,removedMm3:565.487}});
  t.mock.method(globalThis,"fetch",async()=>new Response(new Blob([new Uint32Array([meta.length]),meta,new Uint8Array(2)])));
  const result=await buildProject(doc,AbortSignal.timeout(3000),new Map(),true);
  const saved=deserialize(serialize(start(result.doc))).current;
  assert.equal(saved.parts[0].features[0].value,-5);
  assert.deepEqual(saved.sketches[0].plane.origin,[0,0,5]);
  assert.equal(result.items[0].part,result.doc.parts[0]);
  assert.match(result.repairs[0],/565\.487/);
  assert.equal(part.features[0].value,5);
  assert.equal(sketch.plane.origin[2],9);
  await assert.rejects(buildProject(doc,AbortSignal.timeout(3000),new Map(),false),/xác nhận/);
  const second={...part,id:crypto.randomUUID()};
  const frame=JSON.parse(meta);
  const other={...sketch,id:crypto.randomUUID()};
  const pair={...doc,sketches:[sketch,other],parts:[{...part,features:[
    ...part.features,{...part.features[0],sketch:other.id}]}]};
  const change={...frame.cutCorrection,method:"reverse",origin:sketch.plane.origin};
  const batch=JSON.stringify({...frame,cutCorrection:undefined,cutCorrections:[change,{...change,step:2,id:other.id}]});
  t.mock.restoreAll();
  t.mock.method(globalThis,"fetch",async()=>new Response(new Blob([new Uint32Array([batch.length]),batch,new Uint8Array(2)])));
  const two=await buildProject(pair,AbortSignal.timeout(3000),new Map(),true);
  assert.deepEqual(deserialize(serialize(start(two.doc))).current.parts[0].features.map(f=>f.value),[-5,-5]);
  assert.deepEqual(pair.parts[0].features.map(f=>f.value),[5,5]);
  Object.assign(frame.cutCorrection,{method:"linked",value:5,center:[12,15],end:[18,15]});
  const bytes=[0,1].flatMap(index=>{
    const header=JSON.stringify({...frame,index});
    return [new Uint32Array([header.length]),header,new Uint8Array(2)];
  });
  t.mock.restoreAll();
  t.mock.method(globalThis,"fetch",async()=>new Response(new Blob(bytes)));
  const linked=await buildProject({...doc,parts:[part,second]},AbortSignal.timeout(3000),new Map(),true);
  const reopened=deserialize(serialize(start(linked.doc))).current;
  assert.deepEqual(reopened.sketches[0].strokes[0],{...sketch.strokes[0],a:[12,15],b:[18,15]});
  assert.deepEqual(sketch.strokes[0].a,[20,20]);
  assert.equal(reopened.parts[1].features[0].sketch,id);
  assert.deepEqual(linked.corrections[1].before.strokes[0].a,[20,20]);
  // Multi-circle sketch: update only strokeIndex and preserve auxiliary circles.
  const aux={kind:"circle",a:[6,6],b:[8,6],construction:false,sides:6,width:1,sweep:90};
  const multiSketch={...sketch,strokes:[aux,sketch.strokes[0]]};
  const multiDoc={name:"Draft",parts:[part],sketches:[multiSketch]};
  const multiFrame=JSON.parse(meta);
  Object.assign(multiFrame.cutCorrection,{method:"linked",strokeIndex:1,value:5,center:[12,15],end:[18,15]});
  const makeSingle=header=>new Response(new Blob([new Uint32Array([header.length]),header,new Uint8Array(2)]));
  t.mock.restoreAll();
  t.mock.method(globalThis,"fetch",async()=>makeSingle(JSON.stringify(multiFrame)));
  const multiRepaired=await buildProject(multiDoc,AbortSignal.timeout(3000),new Map(),true);
  const multiSaved=deserialize(serialize(start(multiRepaired.doc))).current;
  assert.deepEqual(multiSaved.sketches[0].strokes[0],aux);
  assert.deepEqual(multiSaved.sketches[0].strokes[1],{...sketch.strokes[0],a:[12,15],b:[18,15]});
  for(const bad of [undefined,2]){
    const invalid=structuredClone(multiFrame);
    if(bad===undefined)delete invalid.cutCorrection.strokeIndex;
    else invalid.cutCorrection.strokeIndex=bad;
    t.mock.restoreAll();
    t.mock.method(globalThis,"fetch",async()=>makeSingle(JSON.stringify(invalid)));
    await assert.rejects(buildProject(multiDoc,AbortSignal.timeout(3000),new Map(),true),/Thiếu dữ liệu căn tâm lỗ/);
  }
});
test("verified reversal changes both hinge signs and rechecks without moving the leaf",async t=>{
  const make=name=>({id:crypto.randomUUID(),name,folder:"",color:"#112233",xyz:[1,2,3],yaw:0,
    shape:{kind:"box",length:20,width:20,height:5}});
  const host=make("Host"),door=make("Door");
  door.fits=[{kind:"contact",host:host.id},...[90,-90].map((angle,i)=>({
    kind:"hinge",angle,host:host.id,feature:i+2,depth:5,clearance:0.3,sketch:crypto.randomUUID()
  }))];
  let checks=0;
  t.mock.method(globalThis,"fetch",async (path,init)=>{
    const {parts}=JSON.parse(init.body);
    if(path==="/api/cad/build-project"){
      return new Response(new Blob(parts.flatMap((_,index)=>{
        const meta=JSON.stringify({index,bytes:2,stepSize:1,volume:1,bounds:[0,0,0,1,1,1]});
        return [new Uint32Array([meta.length]),meta,new Uint8Array(2)];
      })));
    }
    assert.equal(path,"/api/cad/assembly");
    if(++checks===1)return Response.json({issues:[],corrections:[{partId:door.id,reverseHinges:true}]});
    assert.deepEqual(parts[1],{...door,fits:door.fits.map(f=>f.angle?{...f,angle:-f.angle}:f)});
    return Response.json({issues:[],corrections:[]});
  });
  const result=await buildProject({name:"Draft",parts:[host,door]},AbortSignal.timeout(3000),new Map(),false,undefined,undefined,"align");
  assert.equal(checks,2);
  assert.equal(result.doc.parts[1].fits[1].angle,-90);
  assert.equal(door.fits[1].angle,90);
  checks=0;
  t.mock.restoreAll();
  const moved=[1,2,3.03];
  t.mock.method(globalThis,"fetch",async (path,init)=>{
    const {parts}=JSON.parse(init.body);
    if(path==="/api/cad/build-project")return new Response(new Blob(parts.flatMap((_,index)=>{
      const meta=JSON.stringify({index,bytes:2,stepSize:1,volume:1,bounds:[0,0,0,1,1,1]});
      return [new Uint32Array([meta.length]),meta,new Uint8Array(2)];
    })));
    if(++checks===1)return Response.json({issues:[],corrections:[{partId:door.id,hingePosition:moved,reverseHinges:false}]});
    assert.deepEqual(parts[1],{...door,xyz:moved});
    return Response.json({issues:[],corrections:[]});
  });
  const adjusted=await buildProject({name:"Draft",parts:[host,door]},AbortSignal.timeout(3000),new Map(),true,undefined,undefined,"align");
  assert.deepEqual(adjusted.doc.parts[1].xyz,moved);
  assert.equal(checks,2);
  checks=0;
  t.mock.restoreAll();
  const latch=make("Latch"),id=door.fits[1].sketch;
  const sketch={id,name:"Bore",plane:{label:"XY",origin:[0,0,0],normal:[0,0,1]},
    strokes:[{kind:"circle",a:[20,20],b:[26,20],construction:false,sides:6,width:1,sweep:90}]};
  const draft={name:"Draft",parts:[host,door,latch],sketches:[sketch]};
  t.mock.method(globalThis,"fetch",async(path,init)=>{
    const {parts}=JSON.parse(init.body);
    if(path==="/api/cad/build-project")return new Response(new Blob(parts.flatMap((_,index)=>{
      const meta=JSON.stringify({index,bytes:2,stepSize:1,volume:1,bounds:[0,0,0,1,1,1]});
      return [new Uint32Array([meta.length]),meta,new Uint8Array(2)];
    })));
    if(++checks===1)return Response.json({issues:[],corrections:[
      {partId:door.id,hingePosition:[1.5,2,3],reverseHinges:false,bores:[{id,origin:[0.5,0,0]}]},
      {partId:latch.id,latchPosition:[1,2,5]}]});
    return Response.json({issues:[],corrections:[]});
  });
  const fixed=await buildProject(draft,AbortSignal.timeout(3000),new Map(),true,undefined,undefined,"align");
  assert.deepEqual(fixed.doc.sketches[0].plane.origin,[0.5,0,0]);
  assert.deepEqual(fixed.doc.parts[2].xyz,[1,2,5]);
  assert.deepEqual(sketch.plane.origin,[0,0,0]);
  assert.deepEqual(door.xyz,[1,2,3]);
  assert.equal(checks,2);
});
test("fit repair preserves the mount, travel, other fits and constrained geometry",()=>{
  const id=()=>crypto.randomUUID(),hole=id(),other=id();
  const host={id:id(),features:[{kind:"extrude"},{kind:"cut",sketch:hole},{kind:"cut",sketch:other}]};
  const fit={kind:"hinge",host:host.id,feature:2,sketch:hole,angle:90,clearance:0.3,depth:5};
  const part={id:id(),mount:{parent:host.id,offset:[0,5,9]},fits:[{kind:"contact",host:host.id},fit]};
  const sketch={id:hole,strokes:[{kind:"circle",a:[1,0],b:[4.6,0]}]};
  const doc={parts:[host,part],sketches:[sketch]};
  const failure={index:1,reason:"PIN",delta:[-1,0],offsetMm:1,pinDiameterMm:7,clearanceMm:-0.9};
  const issue={part,error:Error("fit"),assembly:{code:"INVALID_FIT",partId:part.id,fit:failure}};
  const {data,apply}=repairScope(doc,issue);
  assert.match(cadRepairPrompt(data,1,"qa"),/alignBore/);
  const patch={op:"repair",partId:part.id,step:2};
  const aligned=apply({...patch,fit:{alignBore:true}});
  assert.deepEqual(aligned.sketches[0].strokes[0],{kind:"circle",a:[0,0],b:[3.8,0]});
  assert.deepEqual(aligned.parts,doc.parts);
  assert.deepEqual(apply({...patch,fit:{feature:3}}).parts[1],
    {...part,fits:[part.fits[0],{...fit,feature:3,sketch:other}]});
  for(const bad of [{mount:part.mount},{fit:{feature:1}},{fit:{feature:3,clearance:0}},{fit:{angle:1}}])
    assert.throws(()=>apply({...patch,...bad}));
  const bound=repairScope({...doc,bindings:[{id:hole}]},issue);
  assert.throws(()=>bound.apply({...patch,fit:{alignBore:true}}));
  // Bore fits exclude non-circle cut sketches from alternatives.
  const rectCut=id();
  const withRectHost={...host,features:[...host.features,{kind:"cut",sketch:rectCut}]};
  const withRectSketches=[sketch,{id:other,strokes:[{kind:"circle",a:[10,0],b:[12,0]}]},
    {id:rectCut,strokes:[{kind:"rect",a:[0,0],b:[10,10]}]}];
  const filtered=repairScope({parts:[withRectHost,part],sketches:withRectSketches},issue);
  assert.deepEqual(filtered.data.fitRepair.alternatives,[{feature:3,sketch:other}]);
  // Already-coaxial PIN errors with canAdjust=false do not offer irrelevant cut alternatives.
  const coaxial={...failure,offsetMm:0.00014,clearanceMm:0.29986,requiredClearanceMm:0.3};
  const coaxialIssue={part,error:Error("coaxial"),assembly:{code:"INVALID_FIT",partId:part.id,fit:coaxial}};
  assert.throws(()=>repairScope({parts:[withRectHost,part],sketches:withRectSketches,bindings:[{id:hole}]},coaxialIssue),/coaxial/);
  // When editable, an already-coaxial PIN error only exposes alignBore (no cut switching).
  const coaxialEditable=repairScope({parts:[withRectHost,part],sketches:withRectSketches},coaxialIssue);
  assert.equal(coaxialEditable.data.fitRepair.canAdjust,true);
  assert.deepEqual(coaxialEditable.data.fitRepair.alternatives,[]);
  // Engaged fit mismatches (DEPTH/COVERAGE/CLEARANCE/CONTACT/BLOCKED) never offer cut switching.
  const openFit={kind:"opening",host:host.id,feature:2,sketch:hole,depth:4};
  const doorPart={id:id(),xyz:[0,0,0],fits:[openFit]};
  const doorDoc={parts:[withRectHost,doorPart],sketches:withRectSketches};
  for(const reason of ["DEPTH","COVERAGE","CLEARANCE","CONTACT","BLOCKED"]){
    const engaged={part:doorPart,error:Error(reason),assembly:{code:"INVALID_FIT",partId:doorPart.id,
      fit:{index:0,reason,engagementMm:3.999,requiredDepthMm:4}}};
    assert.throws(()=>repairScope(doorDoc,engaged),new RegExp(reason));
  }
  // True reference/entry misses still expose cut alternatives.
  for(const reason of ["REFERENCE","NO_ENTRY"]){
    const missed=repairScope(doorDoc,{part:doorPart,error:Error(reason),assembly:{code:"INVALID_FIT",partId:doorPart.id,
      fit:{index:0,reason}}});
    assert.ok(missed.data.fitRepair.alternatives.length>0);
  }
  // Sliding latch DEPTH still exposes advanceMm without irrelevant cut alternatives.
  const sliderPart={id:id(),xyz:[0,0,0],fits:[{kind:"latch",host:host.id,feature:2,sketch:hole,depth:5,slideAxis:"Z",travel:-4}]};
  const sliderScope=repairScope({parts:[withRectHost,sliderPart],sketches:withRectSketches},{
    part:sliderPart,error:Error("depth"),assembly:{code:"INVALID_FIT",partId:sliderPart.id,locked:false,
      fit:{index:0,reason:"DEPTH",engagementMm:3,requiredDepthMm:5}}
  });
  assert.equal(sliderScope.data.fitRepair.advanceLimit,2);
  assert.deepEqual(sliderScope.data.fitRepair.alternatives,[]);
  failure.reason="TRAVEL";
  assert.throws(()=>repairScope(doc,issue),/fit/);
});
test("sub-millimetre PIN shortfalls display six decimals instead of contradicting required values",async()=>{
  const native=globalThis.fetch;
  const host={id:crypto.randomUUID(),name:"Box",folder:"",color:"#112233",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:20,width:20,height:10}};
  const door={id:crypto.randomUUID(),name:"Door",folder:"",color:"#eeeeee",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:10,width:10,height:2},
    fits:[{host:host.id,kind:"hinge",feature:13,sketch:crypto.randomUUID(),depth:9,clearance:0.3,angle:90}]};
  globalThis.fetch=async()=>new Response(JSON.stringify({
    issues:[{partId:door.id,code:"INVALID_FIT",bounds:[0,0,0,10,10,2],outside:false,locked:false,targets:[],fitErrors:[
      {index:0,reason:"PIN",offsetMm:0.00014,clearanceMm:0.29986,requiredClearanceMm:0.3,engagementMm:9,requiredDepthMm:9}
    ]}],corrections:[]
  }),{status:200,headers:{"content-type":"application/json"}});
  try{
    const {issues}=await inspectAssembly({name:"Draft",parts:[host,door]},AbortSignal.timeout(5000));
    assert.match(issues[0].error.message,/lệch tâm 0\.000140 mm/);
    assert.match(issues[0].error.message,/khe hở 0\.299860 mm \(cần 0\.3 mm\)/);
    assert.match(issues[0].error.message,/chiều sâu 9\.000 mm \(cần 9 mm\)/);
  }finally{globalThis.fetch=native;}
});
test("TRAVEL repair edits only colliding editable sketches and tracks endpoint volume progress",async()=>{
  const id=()=>crypto.randomUUID();
  const outer=id(),opening=id(),bore=id(),panel=id(),armL=id(),armR=id(),pin=id();
  const host={id:id(),name:"Housing",folder:"",color:"#112233",xyz:[0,0,0],yaw:0,shape:null,
    features:[{kind:"extrude",sketch:outer,value:100},{kind:"cut",sketch:opening,value:-6},{kind:"cut",sketch:bore,value:5}]};
  const door={id:id(),name:"FrontDoor",folder:"",color:"#eeeeee",xyz:[0,0,0],yaw:0,shape:null,
    features:[
      {kind:"extrude",sketch:panel,value:3.5},
      {kind:"fuse",sketch:armL,value:4},
      {kind:"fuse",sketch:armR,value:4},
      {kind:"fuse",sketch:pin,value:16}
    ],
    fits:[
      {host:host.id,kind:"opening",feature:2,sketch:opening,depth:3},
      {host:host.id,kind:"hinge",feature:3,sketch:bore,depth:3,clearance:0.3,angle:-45}
    ]};
  const makeSketch=(sid,name,plane,strokes)=>({id:sid,name,plane,strokes});
  const sketches=[
    makeSketch(outer,"Outer",{label:"YZ",origin:[0,0,0],normal:[1,0,0]},[{kind:"rect",a:[0,0],b:[120,150]}]),
    makeSketch(opening,"Opening",{label:"Slope",origin:[0,-0.8,70.6],normal:[0,-0.8,0.6]},[{kind:"rect",a:[10,16],b:[90,74]}]),
    makeSketch(bore,"Bore",{label:"YZ",origin:[-1,0,0],normal:[1,0,0]},[{kind:"circle",a:[56.8,132.4],b:[60.1,132.4]}]),
    makeSketch(panel,"Panel",{label:"Slope",origin:[0,0,70],normal:[0,-0.8,0.6]},[{kind:"rect",a:[6,6],b:[94,78]}]),
    makeSketch(armL,"ArmL",{label:"YZ",origin:[13,0,0],normal:[1,0,0]},[{kind:"rect",a:[40,120],b:[55,125]}]),
    makeSketch(armR,"ArmR",{label:"YZ",origin:[83,0,0],normal:[1,0,0]},[{kind:"rect",a:[40,120],b:[55,125]}]),
    makeSketch(pin,"Pin",{label:"YZ",origin:[0,0,0],normal:[1,0,0]},[{kind:"circle",a:[56.8,132.4],b:[59.8,132.4]}])
  ];
  const doc={name:"Draft",parts:[host,door],sketches};
  const native=globalThis.fetch;
  globalThis.fetch=async()=>new Response(JSON.stringify({
    issues:[{partId:door.id,code:"INVALID_FIT",bounds:[0,0,0,100,100,150],outside:false,locked:false,targets:[],fitErrors:[
      {index:1,hingeIndices:[1],reason:"TRAVEL",angle:-15,volumeMm3:0.0037,endpointVolumeMm3:25.4,
        movingSteps:[2,3],obstacle:host.id,pointMm:[50,46.79,127.41],movingFace:10,obstacleFace:43,reverseClear:false}
    ]}],corrections:[]
  }),{status:200,headers:{"content-type":"application/json"}});
  let issue;
  try{
    const inspected=await inspectAssembly(doc,AbortSignal.timeout(5000));
    issue=inspected.issues[0];
    assert.match(issue.error.message,/bước va chạm 2, 3/);
    assert.match(issue.error.message,/tại -45\.0°: 25\.4000 mm³/);
  }finally{globalThis.fetch=native;}

  const {data,apply}=repairScope(doc,issue);
  assert.deepEqual(data.travelRepair.movingSteps,[2,3]);
  assert.deepEqual(data.travelRepair.sketches.map(s=>s.id),[armL,armR]);
  assert.equal(data.travelRepair.hinges.length,1);
  assert.equal(data.travelRepair.obstacle.id,host.id);
  const prompt=cadRepairPrompt(data,1,"qa");
  assert.match(prompt,/travelRepair\.sketches/);
  assert.match(prompt,/Never change fits, hinge angle/);

  const trimmed=[{kind:"rect",a:[40,118],b:[55,121]}];
  const next=apply({op:"repair",partId:door.id,step:2,sketches:[{id:armL,strokes:trimmed},{id:armR,strokes:trimmed}]});
  assert.deepEqual(next.parts,doc.parts);
  assert.equal(next.sketches.find(s=>s.id===armL).strokes[0].b[1],121);
  assert.equal(next.sketches.find(s=>s.id===armR).strokes[0].b[1],121);
  assert.deepEqual(next.sketches.find(s=>s.id===panel),doc.sketches.find(s=>s.id===panel));

  // Reject edits to non-colliding sketches, duplicate ids, fit overrides, and locked/bound targets.
  assert.throws(()=>apply({op:"repair",partId:door.id,step:2,sketches:[{id:panel,strokes:trimmed}]}),/phạm vi/);
  assert.throws(()=>apply({op:"repair",partId:door.id,step:2,sketches:[{id:bore,strokes:trimmed}]}),/phạm vi/);
  assert.throws(()=>apply({op:"repair",partId:door.id,step:2,sketches:[{id:armL,strokes:trimmed},{id:armL,strokes:trimmed}]}),/phạm vi/);
  assert.throws(()=>apply({op:"repair",partId:door.id,step:2,fit:{angle:-10},sketches:[{id:armL,strokes:trimmed}]}),/phạm vi/);
  assert.throws(()=>repairScope(doc,{...issue,assembly:{...issue.assembly,locked:true}}));
  assert.throws(()=>repairScope({...doc,bindings:[{id:armL}]},issue));
  assert.throws(()=>repairScope({...doc,sketches:sketches.map(s=>s.id===armL?{...s,constraints:[{kind:"equal"}]}:s)},issue));

  // Progress tracks max(first-hit, endpoint) volume so clearing -15° into a smaller -40° hit counts as progress.
  const startProg={...repairProgress([issue]),warnings:0};
  const betterIssue={...issue,assembly:{...issue.assembly,fitErrors:[{...issue.assembly.fitErrors[0],
    angle:-40,volumeMm3:0.12,endpointVolumeMm3:0.8}]}};
  const worseIssue={...issue,assembly:{...issue.assembly,fitErrors:[{...issue.assembly.fitErrors[0],
    angle:-40,volumeMm3:0.12,endpointVolumeMm3:30.0}]}};
  assert.equal(startProg.fitMetrics.volumeMm3,25.4);
  assert.equal(betterDraft({...repairProgress([betterIssue]),warnings:0},startProg),true);
  assert.equal(betterDraft({...repairProgress([worseIssue]),warnings:0},startProg),false);
});
test("unverified fits preserve draft constraints without requesting AI repair",async()=>{
  const body={id:crypto.randomUUID(),name:"Body",folder:"",color:"#112233",xyz:[0,0,0],yaw:0,
    shape:{kind:"box",length:20,width:20,height:5}};
  const panel={...body,id:crypto.randomUUID(),name:"Panel",fits:[{host:body.id,kind:"opening",
    feature:2,sketch:crypto.randomUUID(),depth:5,ventCuts:[3]}]};
  const doc={name:"Draft",parts:[body,panel]};
  const issue={part:panel,status:"failed",error:Error("manual"),assembly:{partId:panel.id,
    code:"UNVERIFIED_FIT",locked:false,targets:[{id:body.id}]}};
  let calls=0;
  await assert.rejects(reviewProgram(doc,async()=>({doc,issues:[issue]}),async()=>{calls++},()=>{}),/manual/);
  assert.equal(calls,0);
  assert.ok(canSaveFitDraft([issue]));
  assert.ok(canSaveFitDraft([issue,{...issue,assembly:{code:"SOLID_OVERLAP"}}]));
  assert.ok(!canSaveFitDraft([issue,{...issue,assembly:undefined}]));
  assert.deepEqual(deserialize(serialize(start(doc))).current,doc);
});
test("OCCT checks the assembly after automatic and scoped AI mounts",{skip:!base},async t=>{
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(path,init)=>native(new URL(path,base),init));
  const make=(name,x,z,shape={kind:"cylinder",radius:5,height:10})=>({
    id:crypto.randomUUID(),name,xyz:[x,20,z],shape,yaw:0,folder:"",color:"#112233"
  });
  const body={...make("Base",0,0,{kind:"box",length:100,width:50,height:5}),xyz:[0,0,0]};
  const a=make("Ống thoát",20,5),b=make("Ống tràn",70,5),grid=make("Lưới lọc",0,15);
  const build=doc=>buildProject(doc,AbortSignal.timeout(20000),new Map(),false,undefined,undefined,"align");
  const single=await build({name:"Box",parts:[body,a,grid]});
  assert.deepEqual(single.issues,[]);
  assert.equal(single.doc.parts[2].mount.parent,a.id);
  assert.equal(grid.mount,undefined);
  const doc={name:"Box",parts:[body,a,b,grid]};
  const draft=await build(doc);
  assert.equal(draft.items.length,4);
  assert.equal(draft.issues[0].assembly.code,"UNSEATED_FILTER");
  const scope=repairScope(draft.doc,draft.issues[0]);
  const patch={op:"repair",partId:grid.id,step:1,mount:single.doc.parts[2].mount};
  assert.throws(()=>scope.apply({...patch,feature:{value:3}}));
  assert.throws(()=>scope.apply({...patch,mount:{...patch.mount,parent:body.id}}));
  const wrong=await build(scope.apply({...patch,mount:{...patch.mount,offset:[0,0,20]}}));
  assert.equal(wrong.issues.length,1);
  let calls=0;
  const result=await reviewProgram(doc,build,async data=>{
    assert.equal(++calls,1);
    assert.equal(data.assembly.targets.length,2);
    return patch;
  },()=>{});
  assert.equal(calls,1);
  assert.deepEqual(result.issues,[]);
});
async function post(path,data,status=200){
  const binary=data instanceof Blob;
  const r=await fetch(new URL("/api/"+path,base),{method:"POST",headers:{"Content-Type":binary?"application/octet-stream":"application/json"},
    body:binary?data:JSON.stringify(data),signal:AbortSignal.timeout(30000)});
  assert.equal(r.status,status,path+" status "+r.status);
  return r;
}
const part={id:crypto.randomUUID(),shape:{kind:"box",length:10,width:20,height:30},xyz:[0,0,0],yaw:0};
test("Rust rejects perpendicular support and through cuts on revolve",{skip:!base},async()=>{
  const sketch={plane:{label:"XY",origin:[0,0,0],normal:[0,0,1]},strokes:[{kind:"rect",a:[1,1],b:[10,10],width:1,sides:4,sweep:90}]};
  for(const kind of ["extrude","revolve"]){
    const cut={...sketch,plane:{...sketch.plane,normal:kind==="extrude"?[0,-1,0]:[0,0,1]}};
    const response=await post("cad/primitive",{features:[{kind,value:20,sketch},{kind:"cut",value:-20,support:"through",sketch:cut}]},422);
    assert.equal((await response.json()).code,"INVALID_SUPPORT");
  }
});
test("Rust mates, OCCT interference and sketch constraints",{skip:!base},async t=>{
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(path,init)=>native(new URL(path,base),init));
  const b={...part,id:crypto.randomUUID(),mount:{kind:"distance",parent:part.id,fixed:false,value:10,rotation:[0,0,0],offset:[0,0,0]}};
  const stream=await post("cad/build-project",{parts:[part,b],cached:[false,true],transforms:[null,[0,0,999,0,0,0,1]]});
  const data=Buffer.from(await stream.arrayBuffer());
  let offset=0;
  function frame(){
    const size=data.readUInt32LE(offset);offset+=4;
    const meta=JSON.parse(data.toString("utf8",offset,offset+size));
    offset+=size+meta.bytes;
    return meta;
  }
  assert.equal(frame().index,0);
  const mounted=frame();
  assert.equal(mounted.index,1);
  assert.deepEqual(mounted.bounds.map(Math.round),[0,0,10,10,20,40]);
  const signal=AbortSignal.timeout(20000);
  const solid=await buildSolid(b,signal,[],[part,b]);
  assert.deepEqual(solid.bounds,mounted.bounds);
  const broken={...b,features:[{kind:"fillet",value:10000}]};
  const {preview}=await buildProject({parts:[part,broken]},signal,new Map(),false,()=>{});
  assert.deepEqual(preview.solid.bounds,mounted.bounds);
  const hits=await (await post("cad/collisions",{parts:[part,b],only:0})).json();
  assert.equal(hits[0].index,1);assert.ok(Math.abs(hits[0].volume-4000)<1e-5);
  b.mount.value=31;
  assert.deepEqual(await (await post("cad/collisions",{parts:[part,b],only:0})).json(),[]);
  b.mount.parent=b.id;
  await post("cad/collisions",{parts:[part,b],only:0},422);
  const strokes=[{kind:"line",a:[0,0],b:[100,5],width:10,sides:6,sweep:90,construction:false}];
  const solved=await (await post("cad/sketch/solve",{strokes,constraints:[{kind:"horizontal",i:0}]})).json();
  assert.ok(Math.abs(solved.points[0][0][1]-solved.points[0][1][1])<1e-5);
  await post("cad/sketch/solve",{strokes,constraints:[{kind:"horizontal",i:9}]},422);
});
test("native packet to Rust views, section, DXF, PDF and STEP assembly round trip",{skip:!base},async()=>{
  const r=await post("cad/primitive",{shape:part.shape});
  const buffer=await r.arrayBuffer(),n=Number(r.headers.get("x-step-size"));
  const packet=buffer.slice(n),source=new Uint8Array(buffer,0,n);
  const body=new Blob([new Uint32Array([packet.byteLength]),packet]);
  const views=await (await post("cad/drawing?cut=15",body)).json();
  const ref=projections([packet],15);
  assert.deepEqual(views.max,ref.max);
  for(const [i,segments] of views.views.entries())assert.deepEqual(segments.sort(),ref.views[i].sort());
  assert.equal((await (await post("cad/drawing?cut=35",body)).json()).views[3].length,0);
  await post("cad/drawing?cut=15",body.slice(0,20),422);
  const page=pageFor(views,{title:"Đế",author:"QA",code:"01",dimensions:true,cut:15});
  const actual=(await (await post("cad/drawing/dxf",page)).text()).split("\r\n"),expected=dxf(page).split("\r\n");
  assert.equal(actual.length,expected.length);
  expected.forEach((v,i)=>{
    if(i%2 && ["10","20","11","21"].includes(expected[i-1]))assert.ok(Math.abs(+actual[i]-Number(v))<1e-10,actual[i]+" vs "+v);
    else assert.equal(actual[i],v);
  });
  const {default:sharp}=await import("sharp");
  const path=page.lines.map(([x,y,u,v])=>"M"+x+" "+y+"L"+u+" "+v).join("");
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="3564" height="2520" viewBox="0 0 297 210"><path stroke="black" stroke-width=".22" fill="none" d="'+path+'"/></svg>';
  const jpeg=await sharp(Buffer.from(svg)).flatten({background:"white"}).jpeg().toBuffer();
  const bytes=Buffer.from(await (await post("cad/drawing/pdf",new Blob([jpeg]))).arrayBuffer());
  assert.ok(bytes.includes(jpeg));
  const pdf=bytes.toString("latin1");
  assert.match(pdf,/MediaBox \[0 0 841\.89 595\.28\]/);
  const start=Number(pdf.split("startxref\n")[1].split("\n")[0]);
  assert.equal(pdf.slice(start,start+4),"xref");
  pdf.slice(start).split("\n").slice(3,8).forEach((line,i)=>assert.ok(pdf.slice(Number(line.slice(0,10))).startsWith(i+1+" 0 obj")));
  const plan=prepareStep([source,source],{name:"Cụm QA",files:[{name:"A",group:"G"},{name:"B"}]});
  const step=await (await post("cad/export-step",plan)).blob();
  assert.match(await step.text(),/NEXT_ASSEMBLY_USAGE_OCCURRENCE/);
  const packet2=await (await post("step-engine",step)).arrayBuffer();
  globalThis.self=globalThis;
  await import("../public/native-step.js");
  const {meshes,root}=decodeNativeStep(packet2);
  assert.match(JSON.stringify(root),/Cụm QA/);
  assert.equal(meshes.length,2);
  assert.ok(meshes.every(m=>m.brep_faces.length===6));
});

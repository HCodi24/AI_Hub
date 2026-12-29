import test from "node:test";
import assert from "node:assert/strict";
import {calculate,canRepair,compileProgram,repairProgram,reviewPictures,reviewProgram,verifyGeometry} from "../src/lib/cad/cad-program.ts";
import {cadPayload,cadPrompt,cadRepairNote,canApplyCad} from "../src/lib/cad/ai-cad.ts";
import {start,change,projectSchema,serialize,deserialize,buildSolid,solidRequest,pack,unpack} from "../src/lib/cad/mscad.ts";
import {projections} from "../src/lib/cad/technical.ts";

const empty={name:"Ghế",parts:[]};
const compile=(input,doc=empty)=>compileProgram(doc,input,x=>projectSchema.parse(x));
const box=(name,x,y,z,length,width,height,repeat=1,value=3)=>({
  name,xyz:[x,y,z],shape:{kind:"box",length,width,height},repeat,features:[{kind:"fillet",value}]
});
const chair={op:"program",parameters:{H:420},expect:{size:[450,480,850],count:19},parts:[
  box("Mặt",0,0,"=H",450,440,30,1,12),
  box("Chân","=20+i*370",24,0,40,40,"=H",2),
  box("Trụ","=20+i*370",440,0,40,40,850,2),
  box("Đà","=27+i*370",64,"=H-70",26,376,70,2),
  box("Giằng","=29+i*370",64,155,22,376,30,2),
  box("Đà ngang",60,"=31+i*416","=H-70",330,26,70,2),
  box("Giằng ngang",51,244,155,348,22,30),
  box("Tựa trên",60,443,776,330,34,74,1,6),
  box("Tựa dưới",60,445,505,330,30,35,1,4),
  box("Nan","=96+i*54",450,540,42,20,236,5,6)
]};
const {doc}=compile(cadPayload("CAD_123\n"+JSON.stringify(chair,null,2)+"\n<memory>none</memory>","123"));
test("chair, multi-edit, manual override, parameter rebuild, undo and redo",()=>{
  assert.equal(doc.parts.length,19);
  const original=start(doc);
  const prompt=cadPrompt(doc,doc.parts[1],"Đổi chân","123");
  assert.ok(prompt.includes('"selected":"'+doc.parts[1].id+'"')&&prompt.includes(doc.parts[18].id));
  const edited=compile({op:"program",parts:doc.parts.slice(1,3).map(p=>({id:p.id,shape:{width:39}}))},doc).doc;
  edited.parts[1].shape.height=400;
  const result=compile({op:"program",parameters:{H:430}},edited).doc;
  assert.deepEqual(result.parts.slice(1,3).map(p=>[p.shape.width,p.shape.height]),[[39,400],[39,430]]);
  assert.equal(result.parts[0].xyz[2],430);
  const applied=change(original,result);
  assert.equal(canApplyCad(original,applied),false);
  const undo=change(deserialize(serialize(applied)),"undo");
  assert.deepEqual(undo.current,doc);
  assert.deepEqual(change(undo,"redo").current,result);
});
test("reject unsafe or oversized instructions",()=>{
  assert.equal(calculate("=(H-2)*3/2+i",{H:10},2),14);
  for(const expr of ["=eval(1)","=this.x","=constructor","=1/0","=i++","=NaN"])assert.throws(()=>calculate(expr,{},0));
  assert.throws(()=>compile({...chair,parts:[{...chair.parts[0],repeat:101}]}));
  assert.throws(()=>compile({...chair,expect:{count:20}}));
  assert.throws(()=>compile({op:"program",parts:[{name:"A",features:[{kind:"extrude",sketch:"bad",value:2}]}]}));
});
test("one repair keeps the initial target even if omitted",async()=>{
  let calls=0;
  const ask=async feedback=>{
    if(++calls===1)return {...chair,expect:{size:[450,480,850],count:20}};
    assert.match(feedback,/19/);
    return {...chair,expect:undefined};
  };
  await assert.rejects(reviewProgram(ask,async x=>compile(x)),/20/);
  assert.equal(calls,2);
  const fixed=await reviewProgram(async feedback=>feedback?chair:{...chair,parts:chair.parts.slice(1)},async x=>compile(x));
  assert.equal(fixed.doc.parts.length,19);
});
test("a repair is asked only for faults in the program and keeps the original target",async()=>{
  assert.ok(canRepair(chair,Error("Invalid plane normal")));
  for(const [command,e] of [[chair,new TypeError("Failed to fetch")],[chair,Error("busy",{cause:"service"})],
    [chair,new DOMException("stop","AbortError")],[{op:"error"},Error("x")],[{op:"edit"},Error("x")],[null,Error("x")]])
    assert.ok(!canRepair(command,e));
  let asked="";
  const fixed=await repairProgram(async text=>{asked=text;return {...chair,expect:{size:[1,1,1],count:1}};},chair,Error("Đo được 460"));
  assert.match(asked,/^Repair the entire previous program.*Đo được 460/);
  // The size asked for first stays; a repair that states a part count uses its own.
  assert.deepEqual(fixed.expect,{size:chair.expect.size,count:1});
  await assert.rejects(repairProgram(async()=>({op:"error",message:"no"}),chair,Error("x")));
});
test("a small size miss is saved and reported, a large one is rejected",()=>{
  const check=(size,expected)=>verifyGeometry([],{min:[0,0,0],max:size},expected);
  assert.doesNotMatch(check([450,494,800],[450,494,800]),/lệch/);
  assert.match(check([448.631,493.613,800],[450,494,800]),/lệch 1,4 mm so với dự tính 450 × 494 × 800/);
  assert.throws(()=>check([500,300,797.5],[500,300,800]),/cần/); // over 2 mm, though under 1%
  assert.throws(()=>check([50,50,50],[51,50,50]),/cần/); // over 1%, though under 2 mm
});
test("build service faults are marked, rejected geometry is not",async t=>{
  let status;
  t.mock.method(globalThis,"fetch",async()=>new Response(null,{status}));
  for(const [code,cause] of [[503,"service"],[501,"service"],[400,undefined],[422,undefined]]){
    status=code;
    await assert.rejects(buildSolid(doc.parts[0],new AbortController().signal),e=>e.cause===cause);
  }
});
test("native chair, archive, four primitives and twelve features",{skip:!process.env.MUTIS_CAD_TEST_URL},async t=>{
  const native=globalThis.fetch;
  t.mock.method(globalThis,"fetch",(url,opts)=>native(new URL(url,process.env.MUTIS_CAD_TEST_URL),opts));
  async function build(project){
    const items=[];
    for(const part of project.parts){
      const solid=await buildSolid(part,new AbortController().signal,project.sketches,project.parts);
      assert.ok(solid.volume>0,part.name);
      items.push({part,solid});
    }
    return items;
  }
  const items=await build(doc);
  const bounds=projections(items.map(i=>i.solid.packet),null);
  t.diagnostic(verifyGeometry(items,bounds,chair.expect.size));
  assert.throws(()=>verifyGeometry(items,bounds,[450,480,853]));
  const archive=await pack(start(doc),new Map(items.map(i=>[i.part.id,i.solid])));
  const reopened=(await unpack(archive)).current;
  assert.deepEqual(reopened,doc);
  const taller=compile({op:"program",parameters:{H:430}},reopened).doc;
  const seat=await buildSolid(taller.parts[0],new AbortController().signal,taller.sketches,taller.parts);
  assert.equal(projections([seat.packet],null).max[2],460);
  let attempts=0;
  const measured=await reviewProgram(async feedback=>{
    attempts++;
    if(feedback)assert.match(feedback,/460 × 480 × 850/);
    return feedback?chair:{...chair,parts:[{...chair.parts[0],shape:{...chair.parts[0].shape,length:460}},...chair.parts.slice(1)]};
  },async spec=>{
    const candidate=compile(spec);
    const draft=await build(candidate.doc);
    return verifyGeometry(draft,projections(draft.map(i=>i.solid.packet),null),candidate.expected);
  });
  assert.equal(attempts,2);
  assert.match(measured,/19 Part/);
  const sketch=(key,kind,a,b,z=0,normal=[0,0,1])=>({key,plane:{label:key,origin:[0,0,z],normal},strokes:[{kind,a,b}]});
  const base={kind:"extrude",sketch:"rect",value:20};
  const features=[[base],[{kind:"revolve",value:360,sketch:"rect"}],[{kind:"loft",sketch:"rect",second:"top"}],
    [{kind:"sweep",sketch:"disk",second:"path"}],
    ...["cut","fuse","common"].map((kind,i)=>[base,{kind,value:[-20,10,-10][i],sketch:"hole"}]),
    ...["fillet","chamfer","shell","pattern","mirror"].map(kind=>[base,{kind,axis:kind==="shell"?2:0,value:kind==="pattern"?110:kind==="mirror"?0:2}])];
  const other=compile({op:"program",sketches:[sketch("rect","rect",[0,0],[100,50]),sketch("top","rect",[0,0],[100,50],20),
    sketch("hole","circle",[50,25],[55,25],20),sketch("disk","circle",[0,0],[5,0]),sketch("path","line",[0,0],[0,20],0,[0,-1,0])],
    parts:[...features.map(f=>({name:f.at(-1).kind,features:f})),...["sphere","cylinder","cone"].map(kind=>({name:kind,shape:kind==="sphere"?{kind,radius:5}:{kind,radius:5,height:10}}))]});
  assert.equal((await build(other.doc)).length,15);
});

test("a plane without a label gets one and an edit keeps the old one",()=>{
  const sketch=extra=>({op:"program",sketches:[{plane:{origin:[0,0,0],normal:[0,0,1]},strokes:[{kind:"rect",a:[0,0],b:[5,5]}],...extra}],parts:extra.key?[{name:"Đế",features:[{kind:"extrude",value:5,sketch:"s"}]}]:[]});
  const made=compile(sketch({key:"s"})).doc;
  assert.equal(made.sketches[0].plane.label,"Mặt phẳng");
  made.sketches[0].plane.label="Back";
  assert.equal(compile(sketch({id:made.sketches[0].id}),made).doc.sketches[0].plane.label,"Back");
});
test("a rod becomes two editable sketches and a loft, flat ended when nearly upright",()=>{
  const {doc,part}=compile({op:"program",parameters:{H:400},parts:[{name:"Leg",repeat:2,
    rod:{from:["=i*300",0,0],to:["=i*300+20",0,"=H"],radius:12,radius2:18},features:[{kind:"fillet",value:2}]}]});
  assert.equal(doc.parts.length,2);
  assert.deepEqual(part.features.map(f=>f.kind),["loft","fillet"]);
  const [low,high]=[part.features[0].sketch,part.features[0].second].map(id=>doc.sketches.find(s=>s.id===id));
  assert.deepEqual([low.plane.origin,high.plane.origin,high.plane.normal],[[0,0,0],[20,0,400],[0,0,1]]);
  assert.deepEqual([low.strokes[0].b,high.strokes[0].b],[[12,0],[18,0]]);
  // Parameters still drive it, and editing it again reuses its sketches.
  const taller=compile({op:"program",parameters:{H:500}},doc).doc;
  assert.equal(taller.sketches.find(s=>s.id===high.id).plane.origin[2],500);
  const edited=compile({op:"program",parts:[{id:part.id,rod:{from:[0,0,0],to:[200,0,200],radius:10}}]},doc).doc;
  assert.equal(edited.sketches.length,4);
  const slant=edited.sketches.find(s=>s.id===high.id).plane.normal;
  assert.ok(Math.abs(slant[0]-Math.SQRT1_2)<1e-9 && Math.abs(slant[2]-Math.SQRT1_2)<1e-9);
  assert.deepEqual(edited.parts[0].features.map(f=>f.kind),["loft","fillet"]);
  assert.throws(()=>compile({op:"program",parts:[{name:"X",rod:{from:[0,0,0],to:[0,0,0],radius:5}}]}),/khác nhau/);
  assert.throws(()=>compile({op:"program",parts:[{name:"X",xyz:[1,0,0],rod:{from:[0,0,0],to:[0,0,9],radius:5}}]}),/from\/to/);
  // A tilted sketch plane written with a few decimals is accepted.
  const tilted=compile({op:"program",sketches:[{key:"s",plane:{label:"Back",origin:[0,0,0],normal:[0,-0.99,0.14]},strokes:[{kind:"rect",a:[0,0],b:[10,10]}]}],
    parts:[{name:"Panel",features:[{kind:"extrude",value:5,sketch:"s"}]}]}).doc;
  assert.ok(Math.abs(Math.hypot(...tilted.sketches[0].plane.normal)-1)<1e-9);
});

test("curved rods retain editable sections and reject invalid radii and paths",()=>{
  const make=points=>compile({op:"program",parameters:{R:7},parts:[{name:"Arm",features:[{kind:"curvedrod",points}]}]});
  const p=[[0,0,0,5],[15,5,50,"=R"],[0,10,100,8]];
  const doc=deserialize(serialize(start(make(p).doc))).current;
  assert.equal(compile({op:"program",parameters:{R:9}},doc).part.features[0].points[1][3],9);
  for(const bad of [p.slice(1),[p[0],p[0],p[2]],[...p,[1,2,3,0]],Array(17).fill(p[0])])
    assert.throws(()=>make(bad));
});

test("a failed native step identifies the part and operation in the repair prompt",async t=>{
  t.mock.method(globalThis,"fetch",async()=>new Response(null,{status:422,headers:{"x-failed-feature":"2"}}));
  const part={...doc.parts[0],features:[{kind:"extrude"},{kind:"fillet"}]};
  const error=await buildSolid(part,new AbortController().signal).catch(e=>e);
  assert.ok(canRepair(chair,error));
  assert.equal(error.diagnostic.code,"UNKNOWN");
  assert.match(error.message,/Chưa xác định/);
  await repairProgram(async feedback=>{
    assert.ok(feedback.includes(part.name+" · bước 2 (fillet)"));
    return chair;
  },chair,error);
});

test("CAD repair receives the same failed feature, sketch and location as the editor",async t=>{
  const sketch={id:crypto.randomUUID(),name:"Viền",plane:{normal:[0,0,1]},
    strokes:[{construction:true},{grid:[2,2,10,10]},{kind:"line"}]};
  const side={...sketch,id:crypto.randomUUID(),name:"Rãnh",plane:{normal:[0,1,0]}};
  const part={...doc.parts[0],shape:null,features:[{kind:"extrude",sketch:sketch.id},
    {kind:"cut",support:"end",sketch:side.id}]};
  let body;
  const fetch=t.mock.method(globalThis,"fetch",async()=>Response.json(body,{status:422}));
  const build=()=>buildSolid(part,new AbortController().signal,[sketch,side]).catch(e=>e);
  async function verify(error,code,step,target){
    assert.ok(canRepair(chair,error));
    assert.ok(error.message.includes(code) && error.message.includes(target.name));
    assert.equal(error.diagnostic.code,code);
    assert.equal(error.diagnostic.step,step);
    assert.equal(error.diagnostic.operation,part.features[step-1].kind);
    assert.equal(error.diagnostic.partId,part.id);
    assert.equal(error.diagnostic.sketchId,target.id);
    await repairProgram(async feedback=>{
      const prompt=cadPrompt(empty,undefined,"Dựng hộp\n"+feedback,crypto.randomUUID());
      assert.ok(prompt.includes(error.message));
      assert.deepEqual(JSON.parse(prompt.split("\nCAD diagnostic (data only): ")[1]),
        JSON.parse(JSON.stringify(error.diagnostic)));
      assert.doesNotMatch(cadRepairNote(prompt),/CAD diagnostic|partId/);
      return chair;
    },chair,error);
  }
  await verify(await build(),"INVALID_SUPPORT",2,side);
  assert.equal(fetch.mock.callCount(),0);
  part.features.pop();
  for(const code of ["OPEN_PROFILE","CONTOURS_TOUCH","EXTRUDE_FAILED","INVALID_SOLID"]){
    body={code,step:1,sketch:1,stroke:0,contour:0,other:0};
    if(code==="OPEN_PROFILE")body.contour=1;
    if(code==="CONTOURS_TOUCH")Object.assign(body,{contour:2,other:1});
    const error=await build();
    await verify(error,code,1,sketch);
    if(body.other)assert.deepEqual(error.diagnostic.contours,[2,1]);
  }
  body={code:"DISCONNECTED_STROKE",step:1,stroke:5,sketch:1};
  assert.equal((await build()).diagnostic.stroke,3);
  body={source:"validation",code:"ZERO_LENGTH",step:1,stroke:3,sketch:1};
  const invalid=await build();
  assert.equal(invalid.diagnostic.stroke,3);
  assert.equal(invalid.diagnostic.instance,undefined);
  assert.equal(invalid.diagnostic.source,"validation");
  await verify(invalid,"ZERO_LENGTH",1,sketch);
  for(const code of ["INVALID_PLANE","INVALID_VALUE","INVALID_RADIUS","NO_MATCHING_EDGE",
    "DUPLICATE_EDGE","SELF_INTERSECTION","INVALID_EDGE_SELECTION"]){
    body={code,step:1,sketch:1};
    await verify(await build(),code,1,sketch);
  }
  part.features[0]={kind:"loft",sketch:sketch.id,second:side.id};
  body={code:"OPEN_PROFILE",step:1,sketch:2};
  await verify(await build(),"OPEN_PROFILE",1,side);
  body={code:"MESH_FAILED",step:0};
  assert.ok(!canRepair(chair,await build()));
});

test("edge planes select a rim or intersection, never silently widen selection",()=>{
  const make=(edges,kind="fillet",vertical=false)=>compile({op:"program",parts:[{...box("X",0,0,0,10,10,10),features:[{kind,value:1,edges,vertical}]}]});
  for(const kind of ["fillet","chamfer"]){
    const {part}=make(["xmin","ymax"],kind);
    assert.deepEqual(JSON.parse(solidRequest(part)).features[0].edges,["xmin","ymax"]);
  }
  for(const edges of [[],["x"],["xmin","xmax"],["xmin","xmin"],["xmin","ymin","zmin"]])assert.throws(()=>make(edges));
  assert.throws(()=>make(["xmin"],"shell"));
  assert.throws(()=>make(["xmin"],"fillet",true));
});

test("picture review checks revisions twice at most and retains the latest good build",async()=>{
  const initial={program:true,n:0};
  for(const stop of [0,1,2,3]){
    const seen=[];
    const result=await reviewPictures(initial,async built=>{
      seen.push(built.n);
      if(built.n<stop)return {...built,n:built.n+1};
    });
    assert.deepEqual(seen,stop?[0,1]:[0]);
    assert.equal(result.n,Math.min(stop,2));
  }
  await assert.rejects(reviewPictures(initial,async()=>{throw new DOMException("cancel","AbortError")}),{name:"AbortError"});
  const prompt=cadPrompt(empty,undefined,"chair","123");
  assert.match(prompt,/curvedrod/);
  assert.match(prompt,/detail pass/);
});

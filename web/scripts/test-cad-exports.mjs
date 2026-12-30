import test from "node:test";
import assert from "node:assert/strict";
import {prepareStep} from "../src/lib/cad/merge-step.ts";
import {buildSolid,previewBeforeFailure,buildProject} from "../src/lib/cad/mscad.ts";
import {repairScope,reviewProgram} from "../src/lib/cad/cad-program.ts";
import {projections,pageFor,dxf} from "./drawing-reference.ts";
const base=process.env.MUTIS_CAD_TEST_URL;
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
  const issue={part:broken,status:"failed",error:{diagnostic:{step:1,partId:b.id}}};
  const preview=await previewBeforeFailure({parts:[part,broken]},issue,signal,new Map());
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

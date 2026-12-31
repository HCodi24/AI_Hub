import test from "node:test";
import assert from "node:assert/strict";
import {start,change,serialize,deserialize} from "../src/lib/cad/mscad/index.ts";
import {assemblyTransform} from "./mate-reference.ts";
import {projections,pageFor,dxf,pdfFromJpeg} from "./drawing-reference.ts";

const part={id:crypto.randomUUID(),shape:{kind:"box",length:10,width:20,height:30},folder:"",name:"Base",color:"#000000",xyz:[10,20,30],yaw:0};
const sheet={title:"Đế",author:"Test",code:"A1",dimensions:true,cut:15};
const mount={parent:part.id,kind:"distance",rotation:[0,0,0],offset:[2,3,5],value:7,fixed:false};
const child={...part,id:crypto.randomUUID(),xyz:[0,0,0],mount};
test("four local mates, chained move, cycle rejection and history",()=>{
  for(const [kind,expected] of [["distance",[12,23,37]],["plane",[12,23,30]],["concentric",[10,20,35]],["angle",[12,23,35]]]){
    const mate={...child,mount:{...mount,kind,value:kind==="angle"?90:7}};
    const tr=assemblyTransform(mate,[part,mate]);
    assert.deepEqual(tr.slice(0,3),expected);
    if(kind==="angle")assert.ok(Math.abs(tr[3]-Math.SQRT1_2)<1e-7);
  }
  const h=start({parts:[part,child],sheet,name:"Assembly"});
  const moved={...part,mount:{...mount,kind:"free",fixed:true,parent:undefined,offset:[50,10,5]}};
  const next=deserialize(serialize(change(h,{...h.current,parts:[moved,child]})));
  assert.deepEqual(assemblyTransform(child,next.current.parts).slice(0,3),[52,13,12]);
  assert.deepEqual(change(next,"undo").current,h.current);
  assert.throws(()=>assemblyTransform(child,[child,{...part,mount:{...mount,parent:child.id}}]),/vòng/);
});

function packet(height){
  const words=[1,0,1,0,0];
  const points=[[0,0,0],[10,0,0],[10,20,0],[0,20,0],[0,0,height],[10,0,height],[10,20,height],[0,20,height]];
  for(const face of [[0,1,2,3],[4,5,6,7],[0,1,5,4],[1,2,6,5],[2,3,7,6],[3,0,4,7]]){
    words.push(1,0,48,0,24,...new Uint32Array(new Float32Array(face.flatMap(i=>points[i])).buffer),0,1,2,0,2,3);
  }
  return new Uint32Array([...words,0,0,0]).buffer;
}
test("orthographic views and section follow geometry, export DXF",()=>{
  const a=projections([packet(30)],15);
  assert.deepEqual(a.max,[10,20,30]);
  assert.ok(a.views.every(view=>view.length>0));
  assert.equal(a.views[3].length,8);
  const b=projections([packet(12)],15);
  assert.equal(b.views[3].length,0);
  const page=pageFor(a,sheet);
  assert.ok(page.texts.some(t=>t[2]==="30"));
  assert.ok(pageFor(b,sheet).texts.some(t=>t[2]==="12"));
  assert.ok(dxf(page).endsWith("0\r\nEOF\r\n"));
  assert.equal(dxf(page).split("\r\nLINE\r\n").length-1,page.lines.length);
});
test("PDF binary stream offsets and A4 media box",async()=>{
  const pdf=pdfFromJpeg(new Blob([new Uint8Array([255,216,255,217])]));
  const text=new TextDecoder("latin1").decode(await pdf.arrayBuffer());
  assert.match(text,/MediaBox \[0 0 841.89 595.28\]/);
  const at=Number(text.split("startxref\n")[1].split("\n")[0]);
  assert.equal(text.slice(at,at+4),"xref");
  text.slice(at).split("\n").slice(3,8).forEach((line,i)=>{
    const pos=Number(line.slice(0,10));assert.ok(text.slice(pos).startsWith(i+1+" 0 obj"));
  });
});

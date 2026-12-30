// Offline only. Compare like-for-like assemblies in the same axis orientation.
import {readFileSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {createRequire} from "node:module";
import assert from "node:assert/strict";
globalThis.self={};
await import("../public/native-step.js");

const N=384;
function shape(meshes){
  const lo=[Infinity,Infinity,Infinity],hi=lo.map(x=>-x);
  for(const mesh of meshes){
    const p=mesh.attributes.position.array;
    for(let i=0;i<p.length;i++){
      lo[i%3]=Math.min(lo[i%3],p[i]);
      hi[i%3]=Math.max(hi[i%3],p[i]);
    }
  }
  const size=hi.map((h,i)=>h-lo[i]);
  assert(size.every(n=>Number.isFinite(n)&&n>0),"Missing or degenerate mesh");
  return {meshes,size,center:lo.map((l,i)=>l+size[i]/2)};
}

function silhouette({meshes,center},x,y,scale){
  const mask=new Uint8Array(N*N);
  for(const mesh of meshes){
    const pos=mesh.attributes.position.array,ids=mesh.index.array;
    const pixel=(k,axis)=>(pos[3*ids[k]+axis]-center[axis])*scale+N/2;
    for(let k=0;k<ids.length;k+=3){
      const ax=pixel(k,x),ay=pixel(k,y),bx=pixel(k+1,x),by=pixel(k+1,y),cx=pixel(k+2,x),cy=pixel(k+2,y);
      const det=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);
      if(Math.abs(det)<1e-10)continue;
      for(let v=Math.ceil(Math.min(ay,by,cy));v<=Math.max(ay,by,cy);v++){
        for(let u=Math.ceil(Math.min(ax,bx,cx));u<=Math.max(ax,bx,cx);u++){
          const a=((u-ax)*(cy-ay)-(v-ay)*(cx-ax))/det;
          const b=((v-ay)*(bx-ax)-(u-ax)*(by-ay))/det;
          if(a>=0 && b>=0 && a+b<=1)mask[v*N+u]=1;
        }
      }
    }
  }
  return mask;
}

function compare(a,b){
  const scale=(N-2)/Math.max(...a.size,...b.size);
  const iou=[[0,1],[0,2],[1,2]].map(([x,y])=>{
    const ref=silhouette(a,x,y,scale),test=silhouette(b,x,y,scale);
    let union=0,intersection=0;
    for(let i=0;i<ref.length;i++){
      union+=ref[i]|test[i];
      intersection+=ref[i]&test[i];
    }
    return union?intersection/union:null;
  });
  return {absolute_error_mm:a.size.map((v,i)=>Math.abs(v-b.size[i])),iou_xy_xz_yz:iou};
}

const [dir,step]=process.argv.slice(2);
if(dir==="--self-test"){
  const tetra=x=>shape([{attributes:{position:{array:[0,0,0,x,0,0,0,1,0,0,0,1]}},index:{array:[0,1,2,0,1,3,0,2,3,1,2,3]}}]);
  assert.deepEqual(compare(tetra(1),tetra(1)).iou_xy_xz_yz,[1,1,1]);
  const changed=compare(tetra(1),tetra(2));
  assert.deepEqual(changed.absolute_error_mm,[1,0,0]);
  assert(changed.iou_xy_xz_yz[0]<0.6 && changed.iou_xy_xz_yz[2]===1);
  const occt=await createRequire(import.meta.url)("occt-import-js")();
  const fixture=new URL("../node_modules/occt-import-js/test/testfiles/rounded-cube/rounded-cube.step",import.meta.url);
  const cube=shape(occt.ReadStepFile(readFileSync(fixture),{linearUnit:"millimeter"}).meshes);
  assert.deepEqual(compare(cube,cube).iou_xy_xz_yz,[1,1,1]);
  console.log("Identical and stretched mesh checks passed");
}else{
  const report=JSON.parse(readFileSync(join(dir,"report.json"),"utf8"));
  assert.deepEqual(report.runs.map(r=>r.arm),["A","B","C","D"]);
  assert(!report.scripted && !report.preview,"Control and preview runs are ineligible for reference scoring");
  const occt=await createRequire(import.meta.url)("occt-import-js")();
  const imported=occt.ReadStepFile(readFileSync(step),{linearUnit:"millimeter"});
  assert(imported.success);
  const reference=shape(imported.meshes);
  const scores=[];
  for(const {arm,frames} of report.runs){
    for(const {round,geometry} of frames){
      if(!geometry)continue;
      const meshes=geometry.parts.flatMap(({index})=>{
        const bytes=readFileSync(join(dir,arm+"-"+round,index+".mesh"));
        return self.decodeNativeStep(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.length)).meshes;
      });
      scores.push({arm,round,...compare(reference,shape(meshes))});
    }
  }
  writeFileSync(join(dir,"scores.json"),JSON.stringify({reference_mm:reference.size,scores},null,2));
}

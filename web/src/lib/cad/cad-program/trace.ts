import type { z } from "zod";
import type { Project, Part, SketchRepair, TraceRoles } from "../mscad/index.ts";
import type { Measurements } from "./measure.ts";
import type { location } from "./repair.ts";
import type { Built } from "./review.ts";

// Resolved operations are enough to rebuild. Leave chat, expressions and user labels out.
export function cadTraceFrame(built:Built & {items:{part:Part}[];corrections:SketchRepair[];traceRoles?:TraceRoles}, previous:Project|undefined,
  bounds:Measurements|undefined, expected?:number[],expectedPart?:string, verdict?:"built"|"mismatch"){
  const {doc,issues,items,traceRoles:roles}=built;
  const refs=new Set(doc.parts.flatMap(p=>p.features?.flatMap(f=>[f.sketch,f.second])??[]));
  const geometry={
    name:"CAD",
    parts:doc.parts.map(({id,shape,features,xyz,yaw,mount,fits})=>({
      id,shape,features,xyz,yaw,mount,fits,folder:"",color:"#888888",
      name:roles?.filters.includes(id)?"CAD strainer":roles?.pipes.includes(id)?"CAD drain":"CAD"
    })),
    sketches:doc.sketches?.filter(s=>refs.has(s.id)).map(({id,plane,strokes,constraints})=>({
      id,name:roles?.vents.includes(id)?"CAD vent":"CAD",plane:{...plane,label:"CAD"},strokes,constraints
    }))??[]
  };
  const changes:string[]=[];
  if(previous){
    const prior=new Map([...previous.parts,...previous.sketches??[]].map(item=>[item.id,item]));
    for(const item of [...doc.parts,...doc.sketches??[]])
      if(JSON.stringify(prior.get(item.id))!==JSON.stringify(item))changes.push(item.id);
  }
  const auto=built.corrections.map(({before,failure})=>({id:before.id,strokes:before.strokes,...failure}));
  const size=bounds?.max.map((v,i)=>+(v-bounds.min[i]).toFixed(5))??null;
  const result={solids:items.length,size,status:issues.length?"failed":verdict??"built",
    issues:issues.map(({part,status,error,assembly})=>{
      const d=("diagnostic" in error?error.diagnostic:null) as Partial<z.infer<typeof location>>|null;
      return {partId:part.id,status,code:assembly?.code??d?.code??"UNKNOWN",step:d?.step,sketchId:d?.sketchId,
        stroke:d?.stroke,instance:d?.instance,contours:d?.contours,errorMm:d?.errorMm,
        fitErrors:assembly?.fitErrors??(assembly?.fit?[assembly.fit]:undefined)};
    })};
  return {geometry,assemblyChecked:!!roles || issues.some(i=>i.assembly),expected,expectedPart,changes,auto,result};
}

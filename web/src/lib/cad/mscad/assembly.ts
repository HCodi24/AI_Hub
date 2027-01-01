import { z } from "zod";
import { point, vector, type Part, type Project } from "./schema.ts";
import { geometryError } from "./geometry.ts";

const missingRegion=z.object({edge:z.boolean(),corners:z.tuple([vector,vector,vector,vector])});
export type MissingRegion=z.infer<typeof missingRegion>;

const fitError=z.object({
  host:z.string().uuid().optional(),feature:z.number().int().positive().optional(),
  missingRegions:z.array(missingRegion).max(32).optional(),missingRegionCount:z.number().int().nonnegative().optional(),
  missingAreaMm2:z.number().nonnegative().optional(),missingCenterMm:vector.optional(),
  hingeIndices:z.array(z.number().int().nonnegative()).optional(),
  movingSteps:z.array(z.number().int().positive()).max(32).optional(),endpointVolumeMm3:z.number().nonnegative().optional(),
  movingFace:z.number().int().nonnegative().optional(),obstacleFace:z.number().int().nonnegative().optional(),
  reverseMovingFace:z.number().int().nonnegative().optional(),reverseObstacleFace:z.number().int().nonnegative().optional(),
  axialShift:vector.optional(),reverseShift:vector.optional(),
  travelMm:z.number().optional(),
  index:z.number().int().nonnegative(),reason:z.enum(["REFERENCE","GEOMETRY","PIN","TRAVEL","SLIDE","HINGE_AXIS",
    "DEPTH","CONTACT","COVERAGE","BLOCKED","NO_ENTRY","CLEARANCE","UNMEASURED"]),
  gapMm:z.number().optional(),coverage:z.number().optional(),volumeMm3:z.number().optional(),pointMm:vector.optional(),
  reverseClear:z.boolean().optional(),reverseObstacle:z.string().uuid().optional(),reverseAngle:z.number().optional(),
  reverseVolumeMm3:z.number().optional(),reversePointMm:vector.optional(),
  pinDiameterMm:z.number().optional(),boreDiameterMm:z.number().optional(),offsetMm:z.number().optional(),
  delta:point.optional(),clearanceMm:z.number().optional(),engagementMm:z.number().optional(),
  requiredClearanceMm:z.number().optional(),requiredDepthMm:z.number().optional(),
  angle:z.number().optional(),obstacle:z.string().uuid().optional()
});
const assemblyIssue=z.object({
  fit:fitError.nullish(),fitErrors:z.array(fitError).optional(),
  partId:z.string().uuid(),code:z.enum(["INVALID_FIT","UNVERIFIED_FIT","SOLID_OVERLAP","OFF_AXIS","UNSEATED_FILTER","INVALID_ATTACHMENT","DETACHED_PART","OUTSIDE_ASSEMBLY"]),
  bounds:z.array(z.number()).length(6),outside:z.boolean(),locked:z.boolean(),
  targets:z.array(z.object({id:z.string().uuid(),volumeMm3:z.number().positive().optional()}).passthrough())
});
export type PartIssue = {part:Part; primary?:boolean; status:"failed"|"waiting"; assembly?:z.infer<typeof assemblyIssue>; error:Error & {diagnostic?:ReturnType<typeof geometryError>["diagnostic"];fixedCut?:boolean}};

const roleIds=z.array(z.string().uuid()).max(100);
export const traceRoles=z.object({filters:roleIds,pipes:roleIds,vents:roleIds});
export type TraceRoles=z.infer<typeof traceRoles>;

export async function inspectAssembly({parts,sketches,bindings}:Project,signal:AbortSignal){
  const response=await fetch("/api/cad/assembly",{method:"POST",signal,headers:{"Content-Type":"application/json"},
    body:JSON.stringify({parts,sketches,bindings})});
  if(!response.ok)throw Error("Chưa kiểm tra được lắp ráp ("+response.status+"). Kiểm tra backend MutiS.",{cause:"service"});
  const report=z.object({traceRoles:traceRoles.optional(),issues:z.array(assemblyIssue),corrections:z.array(z.union([z.object({
    partId:z.string().uuid(),mount:z.object({parent:z.string().uuid(),kind:z.enum(["concentric","angle"])}).passthrough()
  }),z.object({partId:z.string().uuid(),latchPosition:vector}),
    z.object({partId:z.string().uuid(),hingePosition:vector,reverseHinges:z.boolean(),
      bores:z.array(z.object({id:z.string().uuid(),origin:vector})).optional()}),
    z.object({partId:z.string().uuid(),reverseHinges:z.literal(true)}).strict()]))}).parse(await response.json());
  const messages={
    INVALID_FIT:"Kiểm tra lại bước khoét, tâm, độ sâu và khe hở của mối lắp.",
    UNVERIFIED_FIT:"Chưa đủ dữ liệu hình học để xác minh mối lắp. Hãy kiểm tra thủ công.",
    SOLID_OVERLAP:"Hai chi tiết chiếm cùng một phần thể tích.",
    OFF_AXIS:"Tâm trụ thoát lệch so với lỗ xuyên gần nhất.",
    UNSEATED_FILTER:"Lưới lọc chưa lắp đồng tâm đúng vị trí trên ống.",
    INVALID_ATTACHMENT:"Chi tiết không tiếp xúc với chi tiết được liên kết.",
    OUTSIDE_ASSEMBLY:"Chi tiết rời nằm ngoài cụm.",
    DETACHED_PART:"Chi tiết lơ lửng trong cụm."
  };
  const issues=report.issues.map((assembly):PartIssue=>{
    const part=parts.find(p=>p.id===assembly.partId);
    if(!part)throw Error("Kết quả lắp ráp không khớp bản vẽ.");
    const details=assembly.fitErrors?.map(f=>{
      const fit=part.fits?.[f.index];
      const role=fit?({hinge:"Bản lề",latch:"Ngàm khóa",slot:"Khe",contact:"Tiếp xúc",opening:"Ô mở",through:"Lỗ xuyên",clearance:"Lỗ lắp",embed:"Gắn liền"})[fit.kind]:"Mối lắp";
      const indices=f.hingeIndices??[f.index];
      const cuts=indices.map(k=>part.fits?.[k]?.feature).filter(Boolean);
      const label=role+" "+indices.map(k=>k+1).join(", ")+(cuts.length?" · bước khoét "+cuts.join(", "):"");
      if(f.reason==="SLIDE")return label+" · va chạm với "+(parts.find(p=>p.id===f.obstacle)?.name??"chi tiết khác")+
        " khi trượt "+f.travelMm?.toFixed(3)+" mm theo "+fit?.slideAxis+" · "+f.volumeMm3?.toFixed(4)+" mm³";
      if(f.reason==="TRAVEL"){
        const hit=(id?:string,angle?:number,volume?:number,point?:number[])=>
          (parts.find(p=>p.id===id)?.name??"chi tiết khác")+" tại "+angle?.toFixed(1)+"°"+
          (point?" · tâm vùng giao ["+point.map(x=>x.toFixed(2)).join(", ")+"] mm · "+volume?.toFixed(4)+" mm³":"");
        const faces=(a?:number,b?:number)=>a&&b?" · mặt "+a+" chạm mặt "+b:"";
        const steps=f.movingSteps?.length?" · bước va chạm "+f.movingSteps.join(", "):"";
        const peak=f.endpointVolumeMm3!==undefined && fit?.angle!==undefined
          ?" · tại "+fit.angle.toFixed(1)+"°: "+f.endpointVolumeMm3.toFixed(4)+" mm³":"";
        return label+" · va chạm với "+hit(f.obstacle,f.angle,f.volumeMm3,f.pointMm)+steps+peak+faces(f.movingFace,f.obstacleFace)+
          (f.reverseObstacle?" · chiều ngược va chạm với "+hit(f.reverseObstacle,f.reverseAngle,f.reverseVolumeMm3,f.reversePointMm)+faces(f.reverseMovingFace,f.reverseObstacleFace):
            f.reverseClear?" · chiều ngược không va chạm tại các góc đã kiểm tra":" · chưa xác minh chiều ngược");
      }
      if(f.reason==="HINGE_AXIS")return label+" · các chốt không đồng trục hoặc góc quay khai báo không nhất quán";
      if(f.reason==="DEPTH"){
        const measured=f.engagementMm,required=f.requiredDepthMm;
        if(measured===undefined || required===undefined)return label+" · chưa đủ dữ liệu chiều sâu";
        const missing=required-measured;
        return label+" · sâu "+measured.toFixed(missing<0.001?6:3)+" mm, cần "+required+" mm"+
          (missing>0?" · thiếu "+Number(missing.toFixed(6))+" mm":"");
      }
      if(f.reason==="CONTACT")return label+" · cách mặt đỡ "+f.gapMm?.toFixed(3)+" mm";
      if(f.reason==="COVERAGE")return label+" · che được "+((f.coverage??0)*100).toFixed(2)+"% ô mở"+
        (f.missingAreaMm2!==undefined?" · thiếu "+f.missingAreaMm2.toFixed(3)+" mm²":"")+
        (f.missingRegions?.length?[
          f.missingRegions.some(r=>r.edge)?"đỏ: hở mép":"",
          f.missingRegions.some(r=>!r.edge)?"cam: vùng hở bên trong":"",
          (f.missingRegionCount??0)>f.missingRegions.length?"hiện 32/"+f.missingRegionCount+" vùng":""
        ].filter(Boolean).map(t=>" · "+t).join(""):f.missingCenterMm?" · tâm ["+f.missingCenterMm.map(v=>v.toFixed(2)).join(", ")+"] mm":"");
      if(f.reason==="BLOCKED")return label+" · vật liệu còn chắn ô mở";
      if(f.reason==="NO_ENTRY")return label+" · chi tiết chưa đi vào vùng khoét";
      if(f.reason==="CLEARANCE")return label+(f.travelMm===undefined?"":" · khi trượt "+f.travelMm.toFixed(3)+" mm theo "+fit?.slideAxis)+
        " · khe hở "+f.gapMm?.toFixed(3)+" mm, cần "+f.requiredClearanceMm+" mm";
      if(f.reason==="UNMEASURED")return label+" · chưa xác minh được hình học hoặc hành trình";
      if(f.reason==="REFERENCE")return label+" · sai tham chiếu";
      if(f.reason!=="PIN")return label;
      const fmt=(v?:number,limit?:number)=>v===undefined?"undefined":v.toFixed(
        (limit!==undefined && limit-v>0 && limit-v<0.001) || (limit===undefined && v>0 && v<0.001)?6:3);
      return label+" · lệch tâm "+fmt(f.offsetMm)+" mm · khe hở "+fmt(f.clearanceMm,f.requiredClearanceMm)+
        " mm (cần "+f.requiredClearanceMm+" mm) · chiều sâu "+fmt(f.engagementMm,f.requiredDepthMm)+" mm (cần "+f.requiredDepthMm+" mm)";
    });
    const overlaps=assembly.targets.flatMap(t=>t.volumeMm3===undefined?[]:[
      "Giao với "+(parts.find(p=>p.id===t.id)?.name??t.id)+" "+Number(t.volumeMm3.toPrecision(6))+" mm³"
    ]);
    return {part,status:"failed",assembly,error:Error(["Chưa đạt lắp ráp",part.name,messages[assembly.code],...overlaps,...details??[]].join(" · "))};
  });
  return {issues,corrections:report.corrections,traceRoles:report.traceRoles??{filters:[],pipes:[],vents:[]}};
}

export function sideCutCandidate(doc:Project,{part,error}:PartIssue):Project|undefined{
  const step=error.diagnostic?.step;
  if(!error.fixedCut || !step || !doc.parts.includes(part))return;
  const features=part.features?.map((f,i)=>i===step-1?{...f,support:"fixed" as const}:f);
  return {...doc,parts:doc.parts.map(p=>p===part?{...part,features}:p)};
}

export function canSaveFitDraft(issues:PartIssue[]){
  return issues.length>0 && issues.every(i=>i.status==="failed" && !!i.assembly);
}

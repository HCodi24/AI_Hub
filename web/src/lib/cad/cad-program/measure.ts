import { z } from "zod";
import type { Project, Part, Solid } from "../mscad/index.ts";

type Bounds={min:number[];max:number[]};
export type Measurements=Bounds & {perPart?:Bounds[]};
export class DimensionMismatch extends Error {
  details: {part:Part;axes:string;gap:number}[]=[];
  correction?:{part:Part;label:string};
}

function mm(size:number[]){return size.map(v=>+v.toFixed(3)).join(" × ")+" mm";}
const sizes=z.tuple([z.number().positive(),z.number().positive(),z.number().positive()]);
const measurement=z.object({
  correction:z.union([z.object({id:z.string(),resize:sizes}),
    z.object({id:z.string(),axis:z.number().int().min(0).max(2),delta:z.number().finite()})]).nullish(),
  status:z.enum(["built","mismatch"]),size:sizes,overall:sizes,deviation:z.number().nonnegative(),
  edges:z.array(z.object({axis:z.string(),min:z.array(z.string()),max:z.array(z.string())})),
  details:z.array(z.object({id:z.string(),axes:z.array(z.string()),gap:z.number().nonnegative()}))
});
type Item={part:Part;solid:Solid};
export async function measureGeometry(items:Item[],signal:AbortSignal,expected?:number[],expectedPart?:string,review?:Project){
  const parts=items.map(({part,solid})=>({id:part.id,bounds:solid.bounds,
    model:review?{shape:part.shape,yaw:part.yaw,mount:part.mount,steps:part.features?.length??0,bound:!!review.bindings?.length}:undefined}));
  if(parts.some(p=>!p.bounds))throw Error("Thiếu số đo OCCT. Cập nhật backend MutiS rồi mở lại bản vẽ.",{cause:"service"});
  const response=await fetch("/api/cad/dimensions",{method:"POST",signal,headers:{"Content-Type":"application/json"},
    body:JSON.stringify({parts,expected,expectedPart})});
  if(!response.ok)throw Error("Không kiểm tra được kích thước ("+response.status+"). Kiểm tra backend MutiS.",{cause:"service"});
  const result=measurement.parse(await response.json());
  signal.throwIfAborted();
  return result;
}

export function formatMeasurement(items:Item[],result:z.infer<typeof measurement>,expected?:number[],expectedPart?:string){
  const byId=new Map(items.map(({part})=>[part.id,part]));
  const scope=expectedPart?byId.get(expectedPart)?.name:"Toàn cụm";
  const dims=mm(result.size);
  const overall=expectedPart?" · Toàn cụm "+mm(result.overall):"";
  if(result.status==="mismatch"){
    const edges=expectedPart||items.length<2?[]:result.edges.map(e=>e.axis+": "+byId.get(e.min[0])?.name+" → "+byId.get(e.max[0])?.name);
    const mismatch=new DimensionMismatch(scope+" · Đo được "+dims+", cần "+expected!.join(" × ")+" mm."+overall+(edges.length?" Biên "+edges.join(", "):""));
    const fix=result.correction;
    if(fix){
      const original=byId.get(fix.id);
      if(!original)throw Error("Không tìm thấy chi tiết cần sửa.");
      if("resize" in fix){
        const [length,width,height]=fix.resize;
        mismatch.correction={part:{...original,shape:{kind:"box",length,width,height}},label:"Thử đặt khối theo "+mm(fix.resize)};
      }else{
        const xyz:Part["xyz"]=[...original.xyz];
        xyz[fix.axis]+=fix.delta;
        mismatch.correction={part:{...original,xyz},label:`Thử dời ${original.name} · ${"XYZ"[fix.axis]} ${+fix.delta.toFixed(3)} mm`};
      }
    }
    mismatch.details=result.details.map(d=>({part:byId.get(d.id)!,axes:d.axes.join(", "),gap:d.gap}));
    throw mismatch;
  }
  const miss=result.deviation && expected
    ?" · lệch "+result.deviation.toLocaleString("vi-VN",{maximumSignificantDigits:2})+" mm so với dự tính "+expected.join(" × ")+" mm":"";
  const volume=items.every(x=>x.solid.volume)?items.reduce((v,item)=>v+(item.solid.volume??0),0):0;
  return items.length+" Part · "+(expectedPart?scope+" · ":"")+dims+miss+overall+(volume?" · Σ "+Math.round(volume).toLocaleString("vi-VN")+" mm³":"");
}

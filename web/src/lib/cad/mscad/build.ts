import { z } from "zod";
import type { BuiltItem } from "./geometry.ts";
import { axis, point, vector, featureSchema, sketchSchema, projectSchema, type Sketch, type Part, type Project } from "./schema.ts";
import { failureReasons, locationIndex, nativeFailure, geometryError, solidRequest, type Solid, type SketchRepair } from "./geometry.ts";
import { inspectAssembly, traceRoles, type TraceRoles, type PartIssue } from "./assembly.ts";

export async function buildSolid(part: Part, signal: AbortSignal, sketches:Sketch[]=[],parts:Part[]=[part]): Promise<Solid> {
  if(part.mount){
    const all=parts.filter(p=>p.id!==part.id).concat(part);
    const result=await buildProject({name:part.name,parts:all,sketches},signal,new Map(),false,undefined,all.length-1);
    if(result.issues.length)throw result.issues[0].error;
    return result.items[0].solid;
  }
  signal.throwIfAborted();
  const body=solidRequest(part,sketches);
  if (new Blob([body]).size>2*1024*1024) throw Error("Dữ liệu dựng hình vượt 2 MiB.");
  const response = await fetch("/api/cad/primitive", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body,
  });
  if(response.status===422){
    const parsed=nativeFailure.safeParse(await response.json().catch(()=>null));
    const location=parsed.data;
    const step=location?.step || Number(response.headers.get("x-failed-feature"));
    const code=location && Object.hasOwn(failureReasons,location.code)
      ? location.code as keyof typeof failureReasons : "UNKNOWN";
    throw geometryError(part,sketches,Number.isInteger(step) && step>0?step:0,code,location?.source??"native",location);
  }
  if (!response.ok) throw Error([404,405,501].includes(response.status) ? "Cần backend MutiS có OCCT Native." :
    response.status===400 ? "Kiểm tra thông số, thứ tự lệnh và phiên bản backend." :
    "Không dựng được " + part.name + ". Kiểm tra biên kín, hướng đùn, giao nhau và kích thước.",
    [400,422].includes(response.status) ? undefined : { cause: "service" });
  const n = Number(response.headers.get("x-step-size"));
  const bytes = await response.arrayBuffer();
  if (!Number.isSafeInteger(n) || n <= 0 || n >= bytes.byteLength) throw Error("Dữ liệu hình học không hợp lệ.", { cause: "service" });
  const volume=Number(response.headers.get("x-volume-mm3"));
  const bounds=response.headers.get("x-bounds-mm")?.split(",").map(Number);
  return { step: bytes.slice(0,n), packet: bytes.slice(n),volume:volume>0?volume:undefined,
    bounds:bounds?.length===6 && bounds.every(Number.isFinite)?bounds:undefined };
}

// Only explicit edits may change sketches. Opening, exporting and undoing a
// document must always rebuild exactly what was saved.
export async function buildWithRepair(part:Part,signal:AbortSignal,doc:Project){
  const parts=doc.parts.filter(p=>p.id!==part.id).concat(part);
  const result=await buildProject({...doc,parts},signal,new Map(),true,undefined,parts.length-1);
  if(result.issues.length)throw result.issues[0].error;
  return {solid:result.items[0].solid,repair:result.corrections[0]};
}

const cutChange=z.object({id:z.string(),step:z.number().int().positive().max(32),method:z.enum(["reverse","extend","shift","linked"]),
  strokeIndex:z.number().int().nonnegative().optional(),center:point.optional(),end:point.optional(),
  value:axis,origin:vector,removedMm3:z.number().positive()});
const buildFrame=z.object({
  primary:z.boolean().optional(),
  treePath:z.array(z.string()).max(100).optional(),
  preview:z.object({step:z.number().int().min(0).max(31),bounds:z.array(z.number()).length(6),volume:z.number().positive()}).optional(),
  grooveCorrection:z.object({id:z.string().uuid(),step:z.number().int().positive().max(32),
    features:z.array(featureSchema).min(1).max(32),sketches:z.array(sketchSchema).min(1).max(2)}).optional(),
  index:z.number().int().nonnegative(),bytes:z.number().int().min(0).max(256*1024*1024),
  cached:z.boolean().optional(),waiting:locationIndex.optional(),profileError:z.string().optional(),
  profileErrorStep:z.number().int().positive().max(32).optional(),
  profileErrorLock:z.number().int().nonnegative().max(9).optional(),
  profileErrorMm:z.number().nonnegative().optional(),
  profileWarnings:z.array(z.string()).max(10).optional(),
  finishCorrections:z.array(z.object({step:z.number().int().positive(),method:z.enum(["reference","move","suppress"]),
    before:z.number().int().positive().optional()})).max(32).optional(),
  stepSize:z.number().int().positive().optional(),volume:z.number().positive().optional(),
  bounds:z.array(z.number().finite()).length(6).optional(),
  error:nativeFailure.extend({status:locationIndex.optional(),fixedCut:z.boolean().optional(),cycle:z.array(locationIndex).optional()}).optional(),
  correction:z.object({id:z.string(),code:z.string(),step:locationIndex,repair:nativeFailure.shape.repair}).optional(),
  cutCorrection:cutChange.optional(),
  cutCorrections:z.array(cutChange).min(1).max(4).optional()
});

async function* frames(stream:ReadableStream<Uint8Array>,signal:AbortSignal){
  const reader=stream.getReader(),decoder=new TextDecoder();
  let chunk:Uint8Array=new Uint8Array(),offset=0;
  async function take(n:number){
    const out=new Uint8Array(n);
    for(let pos=0;pos<n;){
      signal.throwIfAborted();
      if(offset===chunk.length){
        const next=await reader.read();
        if(next.done)throw Error("Dữ liệu dựng hình bị ngắt.",{cause:"service"});
        chunk=next.value;offset=0;
      }
      const count=Math.min(chunk.length-offset,n-pos);
      out.set(chunk.subarray(offset,offset+count),pos);
      offset+=count;pos+=count;
    }
    return out;
  }
  try{
    while(true){
      if(offset===chunk.length){
        const next=await reader.read();
        if(next.done)return;
        chunk=next.value;offset=0;
      }
      const len=new DataView((await take(4)).buffer).getUint32(0,true);
      if(!len || len>2*1024*1024)throw Error("Khung dữ liệu MSCAD không hợp lệ.",{cause:"service"});
      const meta=buildFrame.parse(JSON.parse(decoder.decode(await take(len))));
      const data=await take(meta.bytes);
      signal.throwIfAborted();
      yield {meta,data};
    }
  }finally{await reader.cancel().catch(()=>{});}
}

type ProjectBuild={doc:Project;items:BuiltItem[];issues:PartIssue[];cache:Map<string,Solid>;repairs:string[];corrections:SketchRepair[];warnings:string[];traceRoles?:TraceRoles;preview?:{part:Part;solid:Solid;step:number;sketch?:Sketch}};
export async function buildProject(project:Project,signal:AbortSignal,previous:Map<string,Solid>,repair=false,
  onReady?:(item:BuiltItem)=>void,only?:number,assembly?:"check"|"align"):Promise<ProjectBuild>{
  signal.throwIfAborted();
  const doc={...project,parts:[...project.parts]},parts=doc.parts;
  const warnings:string[]=[];
  const cache=new Map<string,Solid>(),corrections:SketchRepair[]=[];
  const items:BuiltItem[]=[],issues:PartIssue[]=[];
  if(!parts.length)return {doc,items,issues,cache,repairs:[] as string[],corrections,warnings};
  const hits=parts.map(p=>{
    if(p.mount || !previous.size)return;
    try{return previous.get(solidRequest(p,doc.sketches));}catch{return;}
  });
  const response=await fetch("/api/cad/build-project",{method:"POST",signal,headers:{"Content-Type":"application/json"},
    body:JSON.stringify({parts,groups:doc.groups,sketches:doc.sketches,bindings:doc.bindings,primaryPart:doc.dimensionTarget?.part,cached:hits.map(Boolean),repair,only,preview:!!onReady})});
  let preview:ProjectBuild["preview"];
  if(!response.ok || !response.body)throw Error("Không dựng được dự án ("+response.status+"). Kiểm tra backend MutiS.",{cause:"service"});
  const seen=new Set<number>();
  for await(const {meta:m,data} of frames(response.body,signal)){
    const i=m.index;
    let part=parts[i];
    if(!part || seen.has(i) || (only!==undefined && only!==i))throw Error("Sai thứ tự dữ liệu MSCAD.",{cause:"service"});
    seen.add(i);
    if(m.waiting!==undefined){
      issues.push({part,status:"waiting",error:Error("Chờ "+parts[m.waiting].name)});
      continue;
    }
    const e=m.error;
    if(e){
      if(e.status && e.status>=500)throw Error("Dịch vụ dựng hình không sẵn sàng ("+e.status+").",{cause:"service"});
      const code=Object.hasOwn(failureReasons,e.code)?e.code as keyof typeof failureReasons:"UNKNOWN";
      const error=e.cycle?Error("Liên kết vòng giữa "+e.cycle.map(j=>parts[j].name).join(" → ")+"."):
        e.code==="MISSING_PARENT"?Error("Thiếu chi tiết chuẩn để lắp ráp."):
        e.code==="INVALID_MOUNT"?Error("Kiểm tra chi tiết chuẩn và trạng thái cố định."):
        Object.assign(geometryError(part,doc.sketches??[],e.step,code,e.source,e),{fixedCut:e.fixedCut});
      if(error.cause==="service")throw error;
      if(m.preview && m.preview.step+1===e.step && data.length && onReady){
        const {step,volume,bounds}=m.preview;
        preview={step,part:{...part,features:part.features?.slice(0,step),color:"#d89232",name:part.name+" · Tạm đến bước "+step},
          solid:{step:new ArrayBuffer(0),packet:data.buffer.slice(0),volume,bounds},
          sketch:!part.mount && !part.shape?doc.sketches?.find(s=>s.id===part.features?.[step]?.sketch):undefined};
      }
      issues.push({part,status:"failed",error,primary:m.primary});
      continue;
    }
    const solid=m.cached?hits[i]:m.stepSize && m.stepSize<data.length && m.volume && m.bounds?
      {step:data.buffer.slice(0,m.stepSize),packet:data.buffer.slice(m.stepSize),volume:m.volume,bounds:m.bounds}:undefined;
    if(!solid)throw Error("Thiếu hình học MSCAD.",{cause:"service"});
    const fix=m.correction;
    if(m.grooveCorrection){
      const {id,step,features,sketches}=m.grooveCorrection;
      const before=doc.sketches?.find(s=>s.id===id);
      if(!repair || only!==undefined || !before || part.features?.[step-1]?.sketch!==id ||
        sketches[0].id!==id || m.cached || fix || m.cutCorrection || m.finishCorrections)
        throw Error("Không thể xác nhận bản sửa rãnh.",{cause:"service"});
      doc.sketches=doc.sketches!.map(s=>s===before?sketches[0]:s).concat(sketches.slice(1));
      part=parts[i]={...part,features};
      corrections.push({before,after:sketches[0],summary:"Đã căn lại dao cắt rãnh theo bề mặt · "+before.name,
        failure:{partId:part.id,step,code:"CUT_NO_EFFECT"}});
    }
    if(m.finishCorrections){
      const features=[...part.features??[]];
      let last=0;
      for(const {step,method,before} of m.finishCorrections){
        const f=features[step-1];
        if(!repair || only!==undefined || m.cached || fix || m.cutCorrection || step<=last ||
          !f || (!["fillet","chamfer"].includes(f.kind) && !(method==="suppress" && f.kind==="cut")) || f.suppressed ||
          doc.bindings?.some(b=>b.id===part.id && (method==="move" || b.field.startsWith("features."+(step-1)+"."))) ||
          (method==="suppress"? !f.optional || before!==undefined :
            !before || before>=step || !f.edges || f.edgeBase || !features.slice(before-1,step-1).every(v=>["cut","fuse"].includes(v.kind)) ||
            (method==="move" && (step!==features.length || part.profileLocks || parts.some(p=>p.fits?.some(v=>v.host===part.id))))))
          throw Error("Không thể xác nhận bước bo hoặc vát cạnh.",{cause:"service"});
        last=step;
        if(method==="suppress")features[step-1]={...f,suppressed:true};
        else if(method==="reference")features[step-1]={...f,edgeBase:before};
        else {
          features.splice(step-1,1);
          features.splice(before!-1,0,f);
          warnings.push(part.name+" · Đã chuyển "+f.kind+" "+f.value+" mm từ bước "+step+" lên trước bước "+before);
        }
      }
      part=parts[i]={...part,features};
    }
    part.features?.forEach((f,k)=>{
      const label=part.name+" · bước "+(k+1)+" ("+f.kind+" "+f.value+" mm)";
      if(f.suppressed)warnings.push(label+" · Đã bỏ qua bước tùy chọn, giữ lại trong lịch sử.");
      else if(f.edgeBase)warnings.push(label+" · Dùng cạnh còn lại theo biên trước bước "+f.edgeBase+".");
    });
    if(m.cutCorrections && (m.cached || m.cutCorrection || m.grooveCorrection || m.finishCorrections))
      throw Error("Dữ liệu sửa phép cắt không nhất quán.",{cause:"service"});
    for(const cut of m.cutCorrections ?? (m.cutCorrection?[m.cutCorrection]:[])){
      const feature=part.features?.[cut.step-1],current=doc.sketches?.find(s=>s.id===cut.id);
      const before=cut.method==="linked"?project.sketches?.find(s=>s.id===cut.id):current;
      if(!repair || only!==undefined || fix || !before || feature?.kind!=="cut" || feature.sketch!==cut.id)
        throw Error("Không thể xác nhận phép khoét đã sửa.",{cause:"service"});
      const linked=cut.method==="linked";
      const strokeIndex=cut.strokeIndex??0;
      const target=before.strokes[strokeIndex];
      if(linked && (!cut.center || !cut.end || !target || target.kind!=="circle" ||
        (cut.strokeIndex===undefined && before.strokes.length!==1)))
        throw Error("Thiếu dữ liệu căn tâm lỗ.",{cause:"service"});
      const after=sketchSchema.parse(linked?{...before,strokes:before.strokes.map((s,idx)=>idx===strokeIndex?{...s,a:cut.center!,b:cut.end!}:s)}:
        {...before,plane:{...before.plane,origin:cut.origin}});
      if(linked && current!==before && JSON.stringify(current)!==JSON.stringify(after))
        throw Error("Tâm lỗ trên Sketch dùng chung không khớp.",{cause:"service"});
      doc.sketches=doc.sketches?.map(s=>s===current?after:s);
      part=parts[i]={...part,features:part.features?.map((f,k)=>k===cut.step-1?{...f,value:cut.value}:f)};
      const action={reverse:"Đảo hướng khoét",extend:"Tăng chiều sâu khoét",shift:"Dịch mặt phẳng khoét",linked:"Căn tâm nhóm lỗ"}[cut.method];
      corrections.push({before,after,summary:action+" · "+before.name+" · đã loại bỏ "+cut.removedMm3.toFixed(3)+" mm³",
        failure:{partId:part.id,step:cut.step,code:"CUT_NO_EFFECT"}});
    }
    if(fix){
      const before=doc.sketches?.find(s=>s.id===fix.id),r=fix.repair;
      if(!repair || !before || !r)throw Error("Không thể xác nhận Sketch đã sửa.",{cause:"service"});
      const after=sketchSchema.parse({...before,strokes:r.strokes});
      doc.sketches=doc.sketches?.map(s=>s===before?after:s);
      const edits=[r.removed && "bỏ "+r.removed+" nét trùng",r.joined && "nối "+r.joined+" đầu mút (dịch tối đa "+r.maxShiftMm.toLocaleString("vi-VN",{maximumSignificantDigits:5})+" mm)"].filter(Boolean);
      corrections.push({before,after,summary:"Đã sửa "+before.name+" · "+(edits.join(", ")||"sắp lại đường biên"),
        failure:{partId:part.id,code:fix.code,step:fix.step}});
    }
    for(const warning of m.profileWarnings??[])warnings.push(part.name+" · "+warning);
    if(m.profileError){
      const step=m.profileErrorStep && part.features?.[m.profileErrorStep-1]?m.profileErrorStep:0;
      const profileLock=m.profileErrorLock!==undefined?part.profileLocks?.[m.profileErrorLock]:undefined;
      const error=geometryError(part,doc.sketches??[],step,"PROFILE_MISMATCH","native",
        {errorMm:m.profileErrorMm,profileError:m.profileError,profileLock,bounds:solid.bounds},m.profileError);
      issues.push({part,status:"failed",error,primary:m.primary});
    }else if(!part.mount)cache.set(solidRequest(part,doc.sketches),solid);
    // Identical solids can share a cache entry while belonging to different folders.
    const item:BuiltItem={part,solid};
    if(m.treePath)item.treePath=m.treePath;
    items.push(item);
    onReady?.(item);
    signal.throwIfAborted();
  }
  signal.throwIfAborted();
  if(seen.size!==(only===undefined?parts.length:1))throw Error("Thiếu kết quả dựng MSCAD.",{cause:"service"});
  let roles:TraceRoles|undefined;
  if(assembly && only===undefined && !issues.length && parts.length>1){
    const report=await inspectAssembly(doc,signal);
    roles=report.traceRoles;
    if(assembly==="align" && report.corrections.length){
      const bores=report.corrections.flatMap(c=>"bores" in c ? c.bores??[] : []);
      const fixed=projectSchema.parse({...doc,sketches:doc.sketches?.map(s=>{
        const bore=bores.find(b=>b.id===s.id);
        return bore?{...s,plane:{...s.plane,origin:bore.origin}}:s;
      }),parts:parts.map(p=>{
        const fix=report.corrections.find(c=>c.partId===p.id);
        if(!fix)return p;
        if("latchPosition" in fix)return {...p,xyz:fix.latchPosition};
        if("reverseHinges" in fix)return {...p,xyz:"hingePosition" in fix?fix.hingePosition:p.xyz,
          fits:p.fits?.map(f=>fix.reverseHinges && f.kind==="hinge" && f.angle?{...f,angle:-f.angle}:f)};
        return {...p,mount:fix.mount};
      })});
      const rebuilt:ProjectBuild=await buildProject(fixed,signal,cache,false,undefined,undefined,"check");
      if(rebuilt.issues.length || rebuilt.warnings.some(w=>!warnings.includes(w)))
        return {doc,items,issues:report.issues,cache,repairs:corrections.map(c=>c.summary),corrections,warnings,traceRoles:roles};
      rebuilt.corrections=corrections;
      rebuilt.repairs=[...corrections.map(c=>c.summary),"Đã căn chỉnh "+report.corrections.length+" chi tiết lắp ghép"];
      return rebuilt;
    }
    issues.push(...report.issues);
  }
  const order=(a:{part:Part},b:{part:Part})=>parts.indexOf(a.part)-parts.indexOf(b.part);
  const target=doc.dimensionTarget;
  if(target && only===undefined && items.length===parts.length && ["photo","assumed"].includes(target.source)){
    const selected=items.filter(x=>!target.part || x.part.id===target.part);
    if(selected.length && selected.every(x=>x.solid.bounds)){
      const size=target.size.map((_,k)=>Math.max(...selected.map(x=>x.solid.bounds![k+3]))-Math.min(...selected.map(x=>x.solid.bounds![k])));
      if(size.some((v,k)=>Math.abs(v-target.size[k])>0.05))
        warnings.push((target.source==="photo"?"Ước lượng từ ảnh":"Giả định của AI")+" · "+(target.part?selected[0].part.name:"Toàn cụm")+" · "+target.size.join(" × ")+" mm, đo được "+size.map(v=>+v.toFixed(2)).join(" × ")+" mm");
    }
  }
  return {doc,items:items.sort(order),issues:issues.sort(order),cache,repairs:corrections.map(c=>c.summary),corrections,warnings,traceRoles:roles,preview};
}

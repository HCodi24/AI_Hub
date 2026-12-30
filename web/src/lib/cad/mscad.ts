import { z } from "zod";

const mm = z.number().min(0.001).max(1e6);
const name = z.string().trim().min(1).max(80).regex(/^[^\\/:*?"<>|\x00-\x1f]+$/);
const shape = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("box"), length: mm, width: mm, height: mm }).strict(),
  z.object({ kind: z.literal("cylinder"), radius: mm, height: mm }).strict(),
  z.object({ kind: z.literal("cone"), radius: mm, height: mm }).strict(),
  z.object({ kind: z.literal("sphere"), radius: mm }).strict(),
]);
const axis = z.number().min(-1e7).max(1e7);
const featureSchema = z.object({
  kind:z.enum(["extrude","cut","fuse","common","revolve","loft","sweep","curvedrod","fillet","chamfer","shell","pattern","mirror"]),
  value:axis, axis:z.number().int().min(0).max(2), count:z.number().int().min(2).max(64),
  sketch:z.string().uuid().optional(), second:z.string().uuid().optional(),
  support:z.enum(["fixed","end","through"]).optional(),
  vertical:z.boolean().optional(),
  edges:z.array(z.enum(["xmin","ymin","zmin","xmax","ymax","zmax"])).min(1).max(2).optional(),
  points:z.array(z.tuple([axis,axis,axis,mm])).min(3).max(16).optional(),
}).strict().refine(f=>!f.edges || (!f.vertical && ["fillet","chamfer"].includes(f.kind) &&
  new Set(f.edges.map(e=>e[0])).size===f.edges.length)).refine(f=>(f.kind==="curvedrod")===!!f.points && (!f.points || f.points.every(([x,y,z],i,p)=>
  !i || Math.hypot(x-p[i-1][0],y-p[i-1][1],z-p[i-1][2])>=0.001)));
export type Feature = z.infer<typeof featureSchema>;
export const partSchema = z.object({
  fits:z.array(z.object({
    host:z.string().uuid(),kind:z.enum(["contact","opening","through","clearance","slot","hinge"]),
    feature:z.number().int().min(1).max(32).optional(),sketch:z.string().uuid().optional(),
    depth:mm.optional(),clearance:z.number().min(0).max(1e6).optional(),angle:axis.optional()
  }).strict()).max(16).optional(),
  mount:z.object({
    parent:z.string().uuid().optional(),kind:z.enum(["free","concentric","plane","distance","angle"]),
    offset:z.tuple([axis,axis,axis]), rotation:z.tuple([axis,axis,axis]), value:axis, fixed:z.boolean()
  }).strict().optional(),
  id: z.string().uuid(), name, folder: name.or(z.literal("")),
  color: z.string().regex(/^#[a-f0-9]{6}$/i), shape:shape.nullable(),
  features:z.array(featureSchema).max(32).optional(),
  xyz: z.tuple([axis, axis, axis]), yaw: z.number().finite(),
}).strict().refine(p=>p.shape!==null || !!p.features?.length);
const point = z.tuple([axis,axis]);
const vector = z.tuple([axis,axis,axis]);
const stroke = z.object({
  kind: z.enum(["line","rect","circle","arc","polygon","slot"]),
  a: point, b: point, construction: z.boolean(),
  sides: z.number().int().min(3).max(64), width: mm, sweep: z.number().min(-360).max(360),
  // [columns, rows, step u, step v]: this closed stroke repeated over a lattice.
  grid: z.tuple([z.number().int().min(1).max(100),z.number().int().min(1).max(100),axis,axis]).optional(),
}).strict().refine(s => !s.grid || (s.kind !== "line" && s.kind !== "arc" && s.grid[0]*s.grid[1] <= 1000)).refine(s => Math.hypot(s.b[0]-s.a[0],s.b[1]-s.a[1]) >= 0.0001 &&
  (s.kind !== "rect" || (s.a[0] !== s.b[0] && s.a[1] !== s.b[1])) && (s.kind !== "arc" || s.sweep !== 0));
const index = z.number().int().min(0).max(999);
const constraint = z.object({
  kind: z.enum(["horizontal","vertical","parallel","perpendicular","coincident","concentric","tangent","equal","length","radius","diameter","angle","distance","fix","width","height"]),
  i:index, j:index.optional(), end:z.boolean().optional(), other:z.boolean().optional(),
  value:axis.optional(), y:axis.optional(),
}).strict();
export type Constraint = z.infer<typeof constraint>;
export const sketchSchema = z.object({
  id: z.string().uuid(), name,
  plane: z.object({ label: z.string().max(160), origin: vector, normal: vector.refine(n => Math.abs(Math.hypot(...n)-1)<1e-5) }),
  strokes: z.array(stroke).max(1000),
  constraints: z.array(constraint).max(64).optional(),
  outline: z.array(z.tuple([point,point])).max(2048).optional(),
}).strict().refine(s => !s.constraints || s.constraints.every(c =>
  c.i<s.strokes.length && (c.j===undefined || (c.i!==c.j && c.j<s.strokes.length))));
export type Sketch = z.infer<typeof sketchSchema>;
export type Stroke = z.infer<typeof stroke>;
export const projectSchema = z.object({
  parameters:z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/),axis).optional(),
  bindings:z.array(z.object({id:z.string().uuid(),field:z.string().max(100),
    expression:z.string().max(128),index:z.number().int().min(0).max(99),last:axis})).max(3000).optional(),
  sheet:z.object({title:z.string().max(80),author:z.string().max(80),code:z.string().max(40),
    cut:axis,dimensions:z.boolean()}).strict().optional(),
  name, parts: z.array(partSchema).max(100),
  sketches: z.array(sketchSchema).max(100).optional(),
}).strict().refine(p => new Set(p.parts.map(x => x.id)).size === p.parts.length &&
  (!p.sketches || new Set(p.sketches.map(s=>s.id)).size === p.sketches.length));
export type Part = z.infer<typeof partSchema>;
export type Project = z.infer<typeof projectSchema>;
export const historySchema = z.object({
  past: z.array(projectSchema).max(20), current: projectSchema, future: z.array(projectSchema).max(20),
}).strict();
export type History = z.infer<typeof historySchema>;
export function start(current: Project): History {
  return { past: [], current: projectSchema.parse(current), future: [] };
}
export function change(h: History, next: Project | "undo" | "redo"): History {
  const { past, current, future } = h;
  if (next === "undo") return past.length ? { past: past.slice(0,-1), current: past.at(-1)!, future: [current,...future].slice(0,20) } : h;
  if (next === "redo" && !future.length) return h;
  return { past: [...past,current].slice(-20), current: next === "redo" ? future[0] : projectSchema.parse(next),
    future: next === "redo" ? future.slice(1) : [] };
}
const format = z.object({ format: z.literal("mscad"), version: z.literal(1), unit: z.literal("mm"), history: historySchema }).strict();
export function serialize(history: History) {
  return JSON.stringify({ format: "mscad", version: 1, unit: "mm", history });
}
export function deserialize(text: string): History {
  const data = format.safeParse(JSON.parse(text));
  if (!data.success) throw Error("Dự án .mscad không hợp lệ hoặc phiên bản chưa hỗ trợ.");
  return data.data.history;
}
export const maxFile = 64 * 1024 * 1024;
async function archive(action: "pack" | "open", body: Blob) {
  const response = await fetch("/api/cad/mscad/" + action, {
    method: "POST", body, headers: { "Content-Type": "application/octet-stream" },
  });
  if ([404,405].includes(response.status)) throw Error("Cần cập nhật và khởi động lại backend MutiS.");
  if (response.status === 503) throw Error("Bộ xử lý dự án đang bận. Hãy thử lại.");
  if (response.status === 413) throw Error("Dữ liệu dự án quá lớn.");
  if (!response.ok) throw Error("Không xử lý được dự án .mscad v1. Hãy kiểm tra dữ liệu và giới hạn 64 MiB.");
  return response;
}

export async function unpack(data: Blob): Promise<History> {
  if (data.size > maxFile) throw Error("Dự án vượt quá 64 MiB.");
  return deserialize(await (await archive("open", data)).text());
}

export type Solid = { step: ArrayBuffer; packet: ArrayBuffer; volume?:number; bounds?:number[] };
const failureReasons = {
  INVALID_PLANE: "Kiểm tra gốc mặt phẳng và vectơ pháp tuyến đơn vị của Sketch.",
  INVALID_SKETCH: "Sketch phải có từ 1 đến 1.000 nét dựng sau khi nhân bản.",
  INVALID_STROKE: "Thông số nét vẽ không hợp lệ.",
  INVALID_CONSTRAINTS: "Sketch chưa thỏa mãn các ràng buộc.",
  INVALID_OPERATION: "Kiểm tra loại và thứ tự thao tác dựng hình.",
  INVALID_VALUE: "Thông số dựng hình nằm ngoài phạm vi cho phép.",
  INVALID_RADIUS: "Kích thước bo hoặc vát phải từ 0,001 đến 1.000.000 mm.",
  INVALID_EDGE_SELECTION: "Tổ hợp mặt chọn cạnh bo hoặc vát không hợp lệ.",
  NO_MATCHING_EDGE: "Không tìm thấy cạnh phù hợp để bo hoặc vát.",
  FILLET_FAILED: "Không bo được cạnh đã chọn. Kiểm tra bán kính và vùng lân cận.",
  CHAMFER_FAILED: "Không vát được cạnh đã chọn. Kiểm tra kích thước vát.",
  ZERO_LENGTH: "Biên dạng có cạnh dài bằng 0 hoặc quá ngắn để dựng.",
  DUPLICATE_EDGE: "Nét vẽ trùng với một cạnh đã có.",
  SELF_INTERSECTION: "Đường biên tự cắt.",
  INVALID_SUPPORT: "Mất liên kết mặt cuối. Chọn Sketch song song với mặt đùn hoặc chuyển về mặt phẳng cố định.",
  MISSING_SKETCH: "Thiếu Sketch tham chiếu.",
  DISCONNECTED_STROKE: "Nét vẽ không nối với đường biên đang dựng.",
  OPEN_PROFILE: "Đường biên chưa khép kín.",
  CONTOURS_TOUCH: "Các đường biên chạm hoặc cắt nhau.",
  INVALID_FACE: "Không tạo được mặt hợp lệ từ đường biên.",
  INVALID_HOLES: "Mặt có lỗ không hợp lệ.",
  EXTRUDE_FAILED: "Không đùn được biên dạng. Chưa xác định được nguyên nhân cụ thể.",
  CUT_NO_EFFECT: "Có vùng cắt không loại bỏ vật liệu. Kiểm tra vị trí và hướng cắt.",
  INVALID_SOLID: "Kết quả không tạo thành khối đặc hợp lệ.",
  STEP_EXPORT_FAILED: "Không ghi được dữ liệu STEP.",
  MESH_FAILED: "Không chia lưới được khối.",
  UNKNOWN: "Chưa xác định được nguyên nhân.",
};
const locationIndex=z.number().int().min(0).max(1000).default(0);
const nativeFailure=z.object({
  partialPositions:z.array(z.object({id:z.string(),bounds:z.array(z.number()).length(6),overlaps:z.array(z.string())})).optional(),
  source:z.enum(["validation","native"]).default("native"),
  code:z.string(), step:locationIndex, sketch:z.number().int().min(0).max(2).default(0),
  stroke:locationIndex, contour:locationIndex, other:locationIndex, errorMm:z.number().nonnegative().optional(),
  repair:z.object({
    strokes:z.array(stroke).min(3).max(1000),removed:locationIndex,joined:locationIndex,
    maxShiftMm:z.number().min(0).max(1e-6),
  }).optional().catch(undefined),
});

function geometryError(part:Part, sketches:Sketch[], step:number, code:keyof typeof failureReasons,
  source:"reference"|"native"|"validation", location?:Partial<z.infer<typeof nativeFailure>>,detail=failureReasons[code]) {
  const feature=part.features?.[step-1];
  const sketchId=location?.sketch===2?feature?.second:feature?.sketch;
  const sketch=sketches.find(s=>s.id===sketchId);
  // The kernel skips construction strokes and expands grids in row-major order.
  let stroke, instance;
  let index=location?.stroke??0;
  if(source==="validation" && index)stroke=index;
  else if(sketch && index) {
    for(const [i,s] of sketch.strokes.entries()) {
      if(s.construction)continue;
      const count=s.grid?s.grid[0]*s.grid[1]:1;
      if(index<=count){stroke=i+1;instance=s.grid?index:undefined;break;}
      index-=count;
    }
  }
  const contours=location?.contour?[location.contour,...(location.other?[location.other]:[])]:undefined;
  const diagnostic={code,source,partId:part.id,part:part.name,step:step||undefined,
    ...(location?.partialPositions?{partialPositions:location.partialPositions}:{}),
    operation:feature?.kind,sketchId,sketch:sketch?.name,stroke,instance,contours,
    ...(location?.errorMm===undefined?{}:{errorMm:location.errorMm})};
  const where=[part.name,step && "bước "+step+(feature?" ("+feature.kind+")":""),
    sketch?.name,stroke && "nét "+stroke,instance && "bản sao "+instance,
    contours && "biên "+contours.join(" và ")].filter(Boolean).join(" · ");
  const service=code==="STEP_EXPORT_FAILED" || code==="MESH_FAILED";
  const gap=code==="CUT_NO_EFFECT" && location?.errorMm ? " Cách vật liệu "+location.errorMm.toFixed(3)+" mm." : "";
  return Object.assign(Error("Không dựng được "+where+". "+detail+gap+" ["+code+"]",
    service?{cause:"service"}:undefined),{diagnostic,repair:location?.repair});
}

export function solidRequest(part: Part, sketches: Sketch[]=[],failedStep?:number) {
  const resolve=(id:string|undefined,step:number,second=false)=>{
    if(!id) return undefined;
    const sketch=sketches.find(s=>s.id===id);
    if(!sketch) throw geometryError(part,sketches,step,"MISSING_SKETCH","reference",{sketch:second?2:1});
    return {plane:sketch.plane,strokes:sketch.strokes,constraints:sketch.constraints};
  };
  return JSON.stringify({shape:part.shape,placement:{xyz:part.xyz,yaw:part.yaw},
    features:part.features?.map((f,i)=>failedStep && i+1>=failedStep?f:
      {...f,sketch:resolve(f.sketch,i+1),second:resolve(f.second,i+1,true)})});
}
export async function buildSolid(part: Part, signal: AbortSignal, sketches:Sketch[]=[],parts:Part[]=[part]): Promise<Solid> {
  if(part.mount){
    const all=parts.filter(p=>p.id!==part.id).concat(part);
    const result=await buildProject({name:part.name,parts:all,sketches},signal,new Map(),false,undefined,all.length-1);
    if(result.issues.length)throw result.issues[0].error;
    return result.items[0].solid;
  }
  return requestSolid(part,signal,sketches,solidRequest(part,sketches));
}
async function requestSolid(part:Part,signal:AbortSignal,sketches:Sketch[],body:string,failed?:number):Promise<Solid>{
  signal.throwIfAborted();
  if(failed)body=JSON.stringify({failed,request:JSON.parse(body)});
  if (new Blob([body]).size>2*1024*1024) throw Error("Dữ liệu dựng hình vượt 2 MiB.");
  const response = await fetch(failed?"/api/cad/preview-step":"/api/cad/primitive", {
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
export type SketchRepair = {before:Sketch; after:Sketch; summary:string;
  failure:{partId:string;code:string;step:number}};

// Only explicit edits may change sketches. Opening, exporting and undoing a
// document must always rebuild exactly what was saved.
export async function buildWithRepair(part:Part,signal:AbortSignal,doc:Project){
  const parts=doc.parts.filter(p=>p.id!==part.id).concat(part);
  const result=await buildProject({...doc,parts},signal,new Map(),true,undefined,parts.length-1);
  if(result.issues.length)throw result.issues[0].error;
  return {solid:result.items[0].solid,repair:result.corrections[0]};
}

const assemblyIssue=z.object({
  partId:z.string().uuid(),code:z.enum(["INVALID_FIT","UNVERIFIED_FIT","SOLID_OVERLAP","OFF_AXIS","UNSEATED_FILTER","INVALID_ATTACHMENT","DETACHED_PART","OUTSIDE_ASSEMBLY"]),
  bounds:z.array(z.number()).length(6),outside:z.boolean(),locked:z.boolean(),
  targets:z.array(z.object({id:z.string().uuid()}).passthrough())
});
export type PartIssue = {part:Part; status:"failed"|"waiting"; assembly?:z.infer<typeof assemblyIssue>; error:Error & {diagnostic?:ReturnType<typeof geometryError>["diagnostic"];fixedCut?:boolean}};

export async function inspectAssembly({parts,sketches,bindings}:Project,signal:AbortSignal){
  const response=await fetch("/api/cad/assembly",{method:"POST",signal,headers:{"Content-Type":"application/json"},
    body:JSON.stringify({parts,sketches,bindings})});
  if(!response.ok)throw Error("Chưa kiểm tra được lắp ráp ("+response.status+"). Kiểm tra backend MutiS.",{cause:"service"});
  const report=z.object({issues:z.array(assemblyIssue),corrections:z.array(z.object({
    partId:z.string().uuid(),mount:z.object({parent:z.string().uuid(),kind:z.enum(["concentric","angle"])}).passthrough()
  }))}).parse(await response.json());
  const messages={
    INVALID_FIT:"Kiểm tra lại bước khoét, tâm, độ sâu và khe hở của mối lắp.",
    UNVERIFIED_FIT:"Chưa đo được mối lắp này. Backend hỗ trợ chốt trụ theo Z và khe chữ nhật trên XY.",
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
    return {part,status:"failed",assembly,error:Error("Chưa đạt lắp ráp · "+part.name+" · "+messages[assembly.code])};
  });
  return {issues,corrections:report.corrections};
}

export function sideCutCandidate(doc:Project,{part,error}:PartIssue):Project|undefined{
  const step=error.diagnostic?.step;
  if(!error.fixedCut || !step || !doc.parts.includes(part))return;
  const features=part.features?.map((f,i)=>i===step-1?{...f,support:"fixed" as const}:f);
  return {...doc,parts:doc.parts.map(p=>p===part?{...part,features}:p)};
}

// One bounded retry on the failing part. Never add this solid to build results or archives.
export async function previewBeforeFailure(doc:Project,issue:PartIssue,signal:AbortSignal,cache:Map<string,Solid>){
  const {part,error}=issue,d=error.diagnostic;
  if(issue.status!=="failed" || !d?.step || d.partId!==part.id || !part.features?.[d.step-1] ||
    (d.step===1 && !part.shape))return;
  const prefix={...part,features:part.features.slice(0,d.step-1)};
  try{
    signal.throwIfAborted();
    const solid=part.mount
      ? await buildSolid(prefix,signal,doc.sketches,doc.parts)
      : cache.get(solidRequest(prefix,doc.sketches))??await requestSolid(prefix,signal,doc.sketches??[],
          solidRequest(part,doc.sketches,d.step),d.step);
    signal.throwIfAborted();
    if(!solid.volume)return;
    return {part:{...prefix,name:part.name+" · Tạm đến bước "+(d.step-1),color:"#d89232"},solid,
      step:d.step-1,sketch:!part.mount && !part.shape?doc.sketches?.find(s=>s.id===d.sketchId):undefined};
  }catch{
    signal.throwIfAborted();
    // An invalid earlier feature must not hide the original diagnostic.
  }
}

const buildFrame=z.object({
  index:z.number().int().nonnegative(),bytes:z.number().int().min(0).max(256*1024*1024),
  cached:z.boolean().optional(),waiting:locationIndex.optional(),
  stepSize:z.number().int().positive().optional(),volume:z.number().positive().optional(),
  bounds:z.array(z.number().finite()).length(6).optional(),
  error:nativeFailure.extend({status:locationIndex.optional(),fixedCut:z.boolean().optional(),cycle:z.array(locationIndex).optional()}).optional(),
  correction:z.object({id:z.string(),code:z.string(),step:locationIndex,repair:nativeFailure.shape.repair}).optional()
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

type ProjectBuild={doc:Project;items:{part:Part;solid:Solid}[];issues:PartIssue[];cache:Map<string,Solid>;repairs:string[];corrections:SketchRepair[]};
export async function buildProject(project:Project,signal:AbortSignal,previous:Map<string,Solid>,repair=false,
  onReady?:(item:{part:Part;solid:Solid})=>void,only?:number,assembly?:"check"|"align"):Promise<ProjectBuild>{
  signal.throwIfAborted();
  const doc={...project},parts=doc.parts;
  const cache=new Map<string,Solid>(),corrections:SketchRepair[]=[];
  const items:{part:Part;solid:Solid}[]=[],issues:PartIssue[]=[];
  if(!parts.length)return {doc,items,issues,cache,repairs:[] as string[],corrections};
  const hits=parts.map(p=>{
    if(p.mount || !previous.size)return;
    try{return previous.get(solidRequest(p,doc.sketches));}catch{return;}
  });
  const response=await fetch("/api/cad/build-project",{method:"POST",signal,headers:{"Content-Type":"application/json"},
    body:JSON.stringify({parts,sketches:doc.sketches,bindings:doc.bindings,cached:hits.map(Boolean),repair,only})});
  if(!response.ok || !response.body)throw Error("Không dựng được dự án ("+response.status+"). Kiểm tra backend MutiS.",{cause:"service"});
  const seen=new Set<number>();
  for await(const {meta:m,data} of frames(response.body,signal)){
    const i=m.index,part=parts[i];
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
      issues.push({part,status:"failed",error});
      continue;
    }
    const solid=m.cached?hits[i]:m.stepSize && m.stepSize<data.length && m.volume && m.bounds?
      {step:data.buffer.slice(0,m.stepSize),packet:data.buffer.slice(m.stepSize),volume:m.volume,bounds:m.bounds}:undefined;
    if(!solid)throw Error("Thiếu hình học MSCAD.",{cause:"service"});
    const fix=m.correction;
    if(fix){
      const before=doc.sketches?.find(s=>s.id===fix.id),r=fix.repair;
      if(!repair || !before || !r)throw Error("Không thể xác nhận Sketch đã sửa.",{cause:"service"});
      const after=sketchSchema.parse({...before,strokes:r.strokes});
      doc.sketches=doc.sketches?.map(s=>s===before?after:s);
      const edits=[r.removed && "bỏ "+r.removed+" nét trùng",r.joined && "nối "+r.joined+" đầu mút (dịch tối đa "+r.maxShiftMm.toLocaleString("vi-VN",{maximumSignificantDigits:5})+" mm)"].filter(Boolean);
      corrections.push({before,after,summary:"Đã sửa "+before.name+" · "+(edits.join(", ")||"sắp lại đường biên"),
        failure:{partId:part.id,code:fix.code,step:fix.step}});
    }
    if(!part.mount)cache.set(solidRequest(part,doc.sketches),solid);
    items.push({part,solid});
    onReady?.({part,solid});
    signal.throwIfAborted();
  }
  signal.throwIfAborted();
  if(seen.size!==(only===undefined?parts.length:1))throw Error("Thiếu kết quả dựng MSCAD.",{cause:"service"});
  if(assembly && only===undefined && !issues.length && parts.length>1){
    const report=await inspectAssembly(doc,signal);
    if(assembly==="align" && report.corrections.length){
      const fixed=projectSchema.parse({...doc,parts:parts.map(p=>{
        const fix=report.corrections.find(c=>c.partId===p.id);
        return fix?{...p,mount:fix.mount}:p;
      })});
      const rebuilt:ProjectBuild=await buildProject(fixed,signal,cache,false,undefined,undefined,"check");
      rebuilt.corrections=corrections;
      rebuilt.repairs=[...corrections.map(c=>c.summary),"Đã căn chỉnh "+report.corrections.length+" chi tiết lắp ghép"];
      return rebuilt;
    }
    issues.push(...report.issues);
  }
  const order=(a:{part:Part},b:{part:Part})=>parts.indexOf(a.part)-parts.indexOf(b.part);
  return {doc,items:items.sort(order),issues:issues.sort(order),cache,repairs:corrections.map(c=>c.summary),corrections};
}

export async function pack(history: History, solids: Map<string, Solid>, png?: Blob) {
  const chunks: BlobPart[] = [];
  function frame(value: Blob | ArrayBuffer) {
    const header = new DataView(new ArrayBuffer(4));
    header.setUint32(0, value instanceof Blob ? value.size : value.byteLength, true);
    chunks.push(header.buffer, value);
  }
  const manifest = new Blob([serialize(history)]);
  if (manifest.size > 4 * 1024 * 1024) throw Error("Lịch sử quá lớn.");
  frame(manifest);
  frame(png ?? new Blob());
  for (const part of history.current.parts) {
    const solid = solids.get(part.id);
    if (!solid) throw Error("Chưa dựng xong " + part.name);
    frame(solid.step);
    frame(solid.packet);
  }
  return (await archive("pack", new Blob(chunks))).blob();
}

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
export function validEdgeGroups(edges:string[]){
  if(edges.length===2 && edges.some(e=>e.length!==4))return false;
  const groups=edges.join("+").split("|");
  return groups.length<=18 && groups.every(group=>{
    const planes=group.split("+");
    return planes.length<=2 && planes.every(p=>/^[xyz](min|max)$/.test(p)) &&
      new Set(planes.map(p=>p[0])).size===planes.length;
  });
}
const featureSchema = z.object({
  kind:z.enum(["extrude","cut","fuse","common","revolve","loft","sweep","curvedrod","fillet","chamfer","shell","pattern","mirror"]),
  value:axis, axis:z.number().int().min(0).max(2), count:z.number().int().min(2).max(64),
  sketch:z.string().uuid().optional(), second:z.string().uuid().optional(),
  support:z.enum(["fixed","end","through"]).optional(),
  vertical:z.boolean().optional(),
  optional:z.boolean().optional(),suppressed:z.boolean().optional(),
  edgeBase:z.number().int().min(1).max(31).optional(),
  edges:z.array(z.string().max(179)).min(1).max(2).optional(),
  points:z.array(z.tuple([axis,axis,axis,mm])).min(3).max(16).optional(),
}).strict().refine(f=>(!f.suppressed || f.optional===true) && (!f.optional || ["fillet","chamfer","cut"].includes(f.kind)) &&
  (!f.edgeBase || !!f.edges)).refine(f=>!f.edges || (!f.vertical && ["fillet","chamfer"].includes(f.kind) &&
  validEdgeGroups(f.edges))).refine(f=>(f.kind==="curvedrod")===!!f.points && (!f.points || f.points.every(([x,y,z],i,p)=>
  !i || Math.hypot(x-p[i-1][0],y-p[i-1][1],z-p[i-1][2])>=0.001)));
export type Feature = z.infer<typeof featureSchema>;
export const partSchema = z.object({
  profileLocks:z.array(z.object({
    essential:z.boolean().optional(),
    shapeStep:z.number().int().min(0).max(32).optional(),
    photo:z.number().int().min(1).max(5),plane:z.enum(["XY","YX","XZ","ZX","YZ","ZY"]),
    side:z.enum(["min","max"]),kind:z.enum(["inclined","curve","taper","step","asymmetric","straight"]),
    samples:z.array(z.tuple([z.number().gt(0).lt(1),z.number().min(0).max(1)])).min(3).max(16)
      .refine(a=>a.every(([y],i)=>!i || y-a[i-1][0]>=0.01-1e-10))
  }).strict()).min(1).max(10).optional(),
  fits:z.array(z.object({
    ventCuts:z.array(z.number().int().min(1).max(32)).min(1).max(32).optional(),
    slideAxis:z.enum(["X","Y","Z"]).optional(),travel:z.number().refine(n=>Math.abs(n)>=0.001 && Math.abs(n)<=1000).optional(),
    host:z.string().uuid(),kind:z.enum(["contact","opening","through","clearance","slot","latch","hinge"]),
    feature:z.number().int().min(1).max(32).optional(),sketch:z.string().uuid().optional(),
    depth:mm.optional(),clearance:z.number().min(0).max(1e6).optional(),angle:axis.optional()
  }).strict().refine(f=>f.travel===undefined && f.slideAxis===undefined ||
    f.kind==="latch" && f.travel!==undefined && f.slideAxis!==undefined)).max(16).optional(),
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
  assemblyDraft:z.boolean().optional(),
  dimensionTarget:z.object({source:z.enum(["user","measured","photo","assumed"]),size:z.tuple([mm,mm,mm]),part:z.string().uuid().nullish()}).strict().optional(),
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
  PROFILE_MISMATCH: "Hình chiếu không khớp đường bao ảnh gốc.",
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
  testedSizeMm:z.number().positive().optional(),
  partialPositions:z.array(z.object({id:z.string(),bounds:z.array(z.number()).length(6),overlaps:z.array(z.string())})).optional(),
  source:z.enum(["validation","native"]).default("native"),
  code:z.string(), step:locationIndex, sketch:z.number().int().min(0).max(2).default(0),
  stroke:locationIndex, contour:locationIndex, other:locationIndex, errorMm:z.number().nonnegative().optional(),
  nearest:z.object({material:vector,cutter:vector,delta:vector}).optional(),
  stockAlongNormalMm:z.tuple([z.number(),z.number()]).optional(),
  repair:z.object({
    strokes:z.array(stroke).min(3).max(1000),removed:locationIndex,joined:locationIndex,
    maxShiftMm:z.number().min(0).max(1e-6),
  }).optional().catch(undefined),
});

function geometryError(part:Part, sketches:Sketch[], step:number, code:keyof typeof failureReasons,
  source:"reference"|"native"|"validation", location?:Partial<z.infer<typeof nativeFailure>> & {
    profileError?:string; profileLock?:NonNullable<Part["profileLocks"]>[number]; bounds?:number[];
  }, detail=failureReasons[code]) {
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
    ...(code==="NO_MATCHING_EDGE" && location?.other?{missingEdgeGroup:location.other}:{}),
    ...(feature?.edges?{edges:feature.edges}:{}),
    ...(location?.testedSizeMm?{testedSizeMm:location.testedSizeMm}:{}),
    ...(location?.partialPositions?{partialPositions:location.partialPositions}:{}),
    ...(location?.nearest?{nearest:location.nearest}:{}),
    ...(location?.stockAlongNormalMm?{stockAlongNormalMm:location.stockAlongNormalMm}:{}),
    ...(location?.profileError?{profileError:location.profileError}:{}),
    ...(location?.profileLock?{profileLock:location.profileLock}:{}),
    ...(location?.bounds?{bounds:location.bounds}:{}),
    operation:feature?.kind,sketchId,sketch:sketch?.name,stroke,instance,contours,
    ...(location?.errorMm===undefined?{}:{errorMm:location.errorMm})};
  const where=[part.name,step && "bước "+step+(feature?" ("+feature.kind+")":""),
    sketch?.name,stroke && "nét "+stroke,instance && "bản sao "+instance,
    contours && "biên "+contours.join(" và ")].filter(Boolean).join(" · ");
  const service=code==="STEP_EXPORT_FAILED" || code==="MESH_FAILED";
  const gap=code==="CUT_NO_EFFECT" && location?.errorMm ? " Cách vật liệu "+location.errorMm.toFixed(3)+" mm."+
    (location.nearest?" ΔXYZ đến vật liệu ["+location.nearest.delta.map(v=>v.toFixed(3)).join(", ")+"] mm.":"") : "";
  const finish=feature && ["fillet","chamfer"].includes(feature.kind)?
    " Cạnh "+(feature.edges?.join("+")??(feature.vertical?"song song Z":"tất cả"))+" · "+feature.value+" mm."+
    (code==="NO_MATCHING_EDGE" && location?.other?" Không tìm thấy nhóm "+location.other+". Kiểm tra mặt biên sau các bước cắt.":
      location?.testedSizeMm?" OCCT đã thử thành công "+location.testedSizeMm+" mm ở bước này.":
      " Kiểm tra từng nhóm mặt biên trước khi lắp ráp."):"";
  return Object.assign(Error("Không dựng được "+where+". "+detail+gap+finish+" ["+code+"]",
    service?{cause:"service"}:undefined),{diagnostic,repair:location?.repair});
}

export function solidRequest(part: Part, sketches: Sketch[]=[]) {
  const resolve=(id:string|undefined,step:number,second=false)=>{
    if(!id) return undefined;
    const sketch=sketches.find(s=>s.id===id);
    if(!sketch) throw geometryError(part,sketches,step,"MISSING_SKETCH","reference",{sketch:second?2:1});
    return {plane:sketch.plane,strokes:sketch.strokes,constraints:sketch.constraints};
  };
  return JSON.stringify({shape:part.shape,placement:{xyz:part.xyz,yaw:part.yaw},
    features:part.features?.map((f,i)=>
      ({...f,sketch:resolve(f.sketch,i+1),second:resolve(f.second,i+1,true)}))});
}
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

const missingRegion=z.object({edge:z.boolean(),corners:z.tuple([vector,vector,vector,vector])});
export type MissingRegion=z.infer<typeof missingRegion>;

const fitError=z.object({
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
  targets:z.array(z.object({id:z.string().uuid()}).passthrough())
});
export type PartIssue = {part:Part; status:"failed"|"waiting"; assembly?:z.infer<typeof assemblyIssue>; error:Error & {diagnostic?:ReturnType<typeof geometryError>["diagnostic"];fixedCut?:boolean}};

const roleIds=z.array(z.string().uuid()).max(100);
const traceRoles=z.object({filters:roleIds,pipes:roleIds,vents:roleIds});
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
      const role=fit?({hinge:"Bản lề",latch:"Ngàm khóa",slot:"Khe",contact:"Tiếp xúc",opening:"Ô mở",through:"Lỗ xuyên",clearance:"Lỗ lắp"})[fit.kind]:"Mối lắp";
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
    return {part,status:"failed",assembly,error:Error(["Chưa đạt lắp ráp",part.name,messages[assembly.code],...details??[]].join(" · "))};
  });
  return {issues,corrections:report.corrections,traceRoles:report.traceRoles??{filters:[],pipes:[],vents:[]}};
}

export function sideCutCandidate(doc:Project,{part,error}:PartIssue):Project|undefined{
  const step=error.diagnostic?.step;
  if(!error.fixedCut || !step || !doc.parts.includes(part))return;
  const features=part.features?.map((f,i)=>i===step-1?{...f,support:"fixed" as const}:f);
  return {...doc,parts:doc.parts.map(p=>p===part?{...part,features}:p)};
}



const cutChange=z.object({id:z.string(),step:z.number().int().positive().max(32),method:z.enum(["reverse","extend","shift","linked"]),
  strokeIndex:z.number().int().nonnegative().optional(),center:point.optional(),end:point.optional(),
  value:axis,origin:vector,removedMm3:z.number().positive()});
const buildFrame=z.object({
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

type ProjectBuild={doc:Project;items:{part:Part;solid:Solid}[];issues:PartIssue[];cache:Map<string,Solid>;repairs:string[];corrections:SketchRepair[];warnings:string[];traceRoles?:TraceRoles;preview?:{part:Part;solid:Solid;step:number;sketch?:Sketch}};
export async function buildProject(project:Project,signal:AbortSignal,previous:Map<string,Solid>,repair=false,
  onReady?:(item:{part:Part;solid:Solid})=>void,only?:number,assembly?:"check"|"align"):Promise<ProjectBuild>{
  signal.throwIfAborted();
  const doc={...project,parts:[...project.parts]},parts=doc.parts;
  const warnings:string[]=[];
  const cache=new Map<string,Solid>(),corrections:SketchRepair[]=[];
  const items:{part:Part;solid:Solid}[]=[],issues:PartIssue[]=[];
  if(!parts.length)return {doc,items,issues,cache,repairs:[] as string[],corrections,warnings};
  const hits=parts.map(p=>{
    if(p.mount || !previous.size)return;
    try{return previous.get(solidRequest(p,doc.sketches));}catch{return;}
  });
  const response=await fetch("/api/cad/build-project",{method:"POST",signal,headers:{"Content-Type":"application/json"},
    body:JSON.stringify({parts,sketches:doc.sketches,bindings:doc.bindings,cached:hits.map(Boolean),repair,only,preview:!!onReady})});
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
      issues.push({part,status:"failed",error});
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
      issues.push({part,status:"failed",error});
    }else if(!part.mount)cache.set(solidRequest(part,doc.sketches),solid);
    items.push({part,solid});
    onReady?.({part,solid});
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

export function canSaveFitDraft(issues:PartIssue[]){
  return issues.length>0 && issues.every(i=>i.status==="failed" && !!i.assembly);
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

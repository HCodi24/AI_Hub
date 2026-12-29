import { z } from "zod";
import { Euler, Matrix4, Quaternion, Vector3 } from "three";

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

export type Solid = { step: ArrayBuffer; packet: ArrayBuffer; volume?:number };
export function assemblyTransform(part:Part,parts:Part[],sketches:Sketch[]=[]){
  const seen=new Set<string>();
  function frame(p:Part){
    const origin=p.shape?p.xyz:sketches.find(s=>s.id===p.features?.[0]?.sketch)?.plane.origin??[0,0,0];
    return new Matrix4().makeRotationZ(p.shape?p.yaw:0).setPosition(...origin);
  }
  function world(p:Part):Matrix4{
    if(seen.has(p.id)) throw Error("Liên kết lắp ráp tạo vòng lặp.");
    seen.add(p.id);
    const m=p.mount;
    if(!m) return frame(p);
    let [x,y,z]=m.offset;
    let [rx,ry,rz]=m.rotation;
    let ref=new Matrix4();
    if(m.kind!=="free"){
      const parent=parts.find(item=>item.id===m.parent);
      if(!parent || m.fixed) throw Error("Kiểm tra chi tiết chuẩn và trạng thái cố định.");
      ref=world(parent);
      rx=ry=0;
      if(m.kind==="concentric") x=y=0;
      if(m.kind==="plane") z=0;
      if(m.kind==="distance") z=m.value;
      if(m.kind==="angle"){rx=m.value;rz=0;}
    }
    const rad=Math.PI/180;
    return ref.multiply(new Matrix4().makeRotationFromEuler(new Euler(rx*rad,ry*rad,rz*rad,"ZYX")).setPosition(x,y,z));
  }
  const mat=world(part).multiply(frame(part).invert());
  return [...new Vector3().setFromMatrixPosition(mat).toArray(),...new Quaternion().setFromRotationMatrix(mat).normalize().toArray()];
}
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
  source:z.enum(["validation","native"]).default("native"),
  code:z.string(), step:locationIndex, sketch:z.number().int().min(0).max(2).default(0),
  stroke:locationIndex, contour:locationIndex, other:locationIndex, errorMm:z.number().nonnegative().optional(),
  repair:z.object({
    strokes:z.array(stroke).min(3).max(1000),removed:locationIndex,joined:locationIndex,
    maxShiftMm:z.number().min(0).max(1e-6),
  }).optional().catch(undefined),
});

function geometryError(part:Part, sketches:Sketch[], step:number, code:keyof typeof failureReasons,
  source:"reference"|"native"|"validation", location?:Partial<z.infer<typeof nativeFailure>>) {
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
    operation:feature?.kind,sketchId,sketch:sketch?.name,stroke,instance,contours,
    ...(location?.errorMm===undefined?{}:{errorMm:location.errorMm})};
  const where=[part.name,step && "bước "+step+(feature?" ("+feature.kind+")":""),
    sketch?.name,stroke && "nét "+stroke,instance && "bản sao "+instance,
    contours && "biên "+contours.join(" và ")].filter(Boolean).join(" · ");
  const service=code==="STEP_EXPORT_FAILED" || code==="MESH_FAILED";
  return Object.assign(Error("Không dựng được "+where+". "+failureReasons[code]+" ["+code+"]",
    service?{cause:"service"}:undefined),{diagnostic,repair:location?.repair});
}

export function solidRequest(part: Part, sketches: Sketch[]=[],parts:Part[]=[part]) {
  const root=part.features?.[0];
  for(const [i,f] of (part.features??[]).entries()) {
    if(!f.support || f.support==="fixed") continue;
    const normal=(id?:string)=>sketches.find(s=>s.id===id)?.plane.normal;
    const a=normal(root?.sketch), b=normal(f.sketch);
    if(root?.kind!=="extrude" || !a || !b || !["cut","fuse","common"].includes(f.kind) ||
      (f.support==="through" && f.kind!=="cut") ||
      Math.abs(Math.abs(a.reduce((sum,v,i)=>sum+v*b[i],0))-1)>1e-8)
      throw geometryError(part,sketches,i+1,"INVALID_SUPPORT","reference");
  }
  const resolve=(id:string|undefined,step:number,second=false)=>{
    if(!id) return undefined;
    const sketch=sketches.find(s=>s.id===id);
    if(!sketch) throw geometryError(part,sketches,step,"MISSING_SKETCH","reference",{sketch:second?2:1});
    return {plane:sketch.plane,strokes:sketch.strokes,constraints:sketch.constraints};
  };
  return JSON.stringify({shape:part.shape,placement:{xyz:part.xyz,yaw:part.yaw},
    transform:part.mount?assemblyTransform(part,parts,sketches):undefined,
    features:part.features?.map((f,i)=>({...f,sketch:resolve(f.sketch,i+1),second:resolve(f.second,i+1,true)}))});
}
export async function buildSolid(part: Part, signal: AbortSignal, sketches:Sketch[]=[],parts:Part[]=[part]): Promise<Solid> {
  const body=solidRequest(part,sketches,parts);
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
  return { step: bytes.slice(0,n), packet: bytes.slice(n),volume:volume>0?volume:undefined };
}
export type SketchRepair = {before:Sketch; after:Sketch; summary:string;
  failure:{partId:string;code:string;step:number}};

// Only explicit edits may change sketches. Opening, exporting and undoing a
// document must always rebuild exactly what was saved.
export async function buildWithRepair(part:Part, signal:AbortSignal, doc:Project):
  Promise<{solid:Solid; repair?:SketchRepair}> {
  const {sketches=[],parts}=doc;
  try {
    return {solid:await buildSolid(part,signal,sketches,parts)};
  } catch(error) {
    signal.throwIfAborted();
    if(!(error instanceof Error) || !("repair" in error) || !("diagnostic" in error))throw error;
    const {repair,diagnostic}=error as ReturnType<typeof geometryError>;
    const before=sketches.find(s=>s.id===diagnostic.sketchId);
    if(!repair || !before || before.constraints?.length || before.outline?.length ||
      before.strokes.some(s=>s.construction || s.grid) ||
      doc.bindings?.some(b=>b.id===before.id) || !["extrude","cut","fuse","common"].includes(diagnostic.operation??""))
      throw error;
    const references=[...parts.filter(p=>p.id!==part.id),part].flatMap(p=>
      p.features?.flatMap(f=>[f.sketch,f.second])??[]).filter(id=>id===before.id);
    if(references.length!==1)throw error;
    const after=sketchSchema.parse({...before,strokes:repair.strokes});
    const candidate=sketches.map(s=>s===before?after:s);
    // No recursive attempts. An unsuccessful rebuild leaves the source untouched.
    const solid=await buildSolid(part,signal,candidate,parts).catch(e=>{
      signal.throwIfAborted();
      // A diagnostic from the temporary sketch would refer to reordered strokes.
      if(e instanceof Error && "diagnostic" in e && e.cause!=="service")throw error;
      throw e;
    });
    signal.throwIfAborted();
    if(!solid.volume)throw error;
    const edits=[repair.removed && "bỏ "+repair.removed+" nét trùng",
      repair.joined && "nối "+repair.joined+" đầu mút (dịch tối đa "+repair.maxShiftMm.toLocaleString("vi-VN",{maximumSignificantDigits:5})+" mm)"].filter(Boolean);
    const summary="Đã sửa "+before.name+" · "+(edits.join(", ")||"sắp lại đường biên");
    return {solid,repair:{before,after,summary,
      failure:{partId:part.id,code:diagnostic.code,step:diagnostic.step!}}};
  }
}

export type PartIssue = {part:Part; status:"failed"|"waiting"; error:Error};
type ReadyPart = {part:Part; solid:Solid; key:string};

/** Build parents first, then return solids in document order for picking and export. */
export async function buildProject(project:Project, signal:AbortSignal, previous:Map<string,Solid>, repair=false,
  onReady?:(item:{part:Part;solid:Solid})=>void) {
  const doc={...project};
  const byId=new Map(doc.parts.map(p=>[p.id,p]));
  const results=new Map<string,ReadyPart|PartIssue>();
  const stack:Part[]=[];
  const cache=new Map<string,Solid>();
  const repairs:string[]=[];
  const corrections:SketchRepair[]=[];

  async function visit(part:Part):Promise<ReadyPart|PartIssue> {
    signal.throwIfAborted();
    const hit=results.get(part.id);
    if(hit)return hit;
    const cycle=stack.indexOf(part);
    if(cycle>=0){
      const error=Error("Liên kết vòng giữa "+stack.slice(cycle).map(p=>p.name).join(" → ")+".");
      for(const p of stack.slice(cycle))results.set(p.id,{part:p,status:"failed",error});
      return results.get(part.id)!;
    }
    stack.push(part);
    let ready:ReadyPart;
    try {
      let dependency="";
      if(part.mount && part.mount.kind!=="free"){
        const parent=byId.get(part.mount.parent??"");
        if(!parent)throw Error("Thiếu chi tiết chuẩn để lắp ráp.");
        const result=await visit(parent);
        const loop=results.get(part.id);
        if(loop)return loop;
        if("error" in result){
          const waiting:PartIssue={part,status:"waiting",error:Error("Chờ "+parent.name)};
          results.set(part.id,waiting);
          return waiting;
        }
        // A parent can change shape without moving its local frame.
        dependency="\n"+result.key;
      }
      const keyForPart=()=>solidRequest(part,doc.sketches,doc.parts)+dependency;
      let key=keyForPart();
      let solid=cache.get(key)??previous.get(key);
      if(!solid && repair){
        const built=await buildWithRepair(part,signal,doc);
        solid=built.solid;
        const fix=built.repair;
        if(fix){
          doc.sketches=doc.sketches?.map(s=>s===fix.before?fix.after:s);
          repairs.push(fix.summary);
          corrections.push(fix);
          key=keyForPart();
        }
      }
      solid??=await buildSolid(part,signal,doc.sketches,doc.parts);
      signal.throwIfAborted();
      cache.set(key,solid);
      ready={part,solid,key};
      results.set(part.id,ready);
    } catch(e) {
      signal.throwIfAborted();
      if(!(e instanceof Error) || e.name==="AbortError" || e.cause==="service" || e instanceof TypeError)throw e;
      const failed:PartIssue={part,status:"failed",error:e};
      results.set(part.id,failed);
      return failed;
    } finally {
      stack.pop();
    }
    // Report each successful dependency once, in build order. Export still uses document order.
    onReady?.({part,solid:ready.solid});
    return ready;
  }
  const issues:PartIssue[]=[];
  const items:{part:Part;solid:Solid}[]=[];
  for(const part of doc.parts){
    const result=await visit(part);
    if("error" in result)issues.push(result);
    else items.push({part,solid:result.solid});
  }
  return {doc,items,issues,cache,repairs,corrections};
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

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
export function solidRequest(part: Part, sketches: Sketch[]=[],parts:Part[]=[part]) {
  const root=part.features?.[0];
  for(const f of part.features??[]) {
    if(!f.support || f.support==="fixed") continue;
    const normal=(id?:string)=>sketches.find(s=>s.id===id)?.plane.normal;
    const a=normal(root?.sketch), b=normal(f.sketch);
    if(root?.kind!=="extrude" || !a || !b || !["cut","fuse","common"].includes(f.kind) ||
      (f.support==="through" && f.kind!=="cut") ||
      Math.abs(Math.abs(a.reduce((sum,v,i)=>sum+v*b[i],0))-1)>1e-8)
      throw Error("Mất liên kết mặt cuối của "+part.name+". Chọn Sketch song song với mặt đùn hoặc chuyển về mặt phẳng cố định.");
  }
  const resolve=(id?:string)=>{
    if(!id) return undefined;
    const sketch=sketches.find(s=>s.id===id);
    if(!sketch) throw Error("Thiếu Sketch tham chiếu của " + part.name);
    return {plane:sketch.plane,strokes:sketch.strokes,constraints:sketch.constraints};
  };
  return JSON.stringify({shape:part.shape,placement:{xyz:part.xyz,yaw:part.yaw},
    transform:part.mount?assemblyTransform(part,parts,sketches):undefined,
    features:part.features?.map(f=>({...f,sketch:resolve(f.sketch),second:resolve(f.second)}))});
}
export async function buildSolid(part: Part, signal: AbortSignal, sketches:Sketch[]=[],parts:Part[]=[part]): Promise<Solid> {
  const body=solidRequest(part,sketches,parts);
  if (new Blob([body]).size>2*1024*1024) throw Error("Dữ liệu dựng hình vượt 2 MiB.");
  const response = await fetch("/api/cad/primitive", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body,
  });
  if(response.status===422){
    const step=Number(response.headers.get("x-failed-feature"));
    const failed=Number.isInteger(step) && part.features?.[step-1];
    if(failed)throw Error("Không dựng được "+part.name+" · bước "+step+" ("+failed.kind+").");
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

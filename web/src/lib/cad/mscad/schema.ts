import { z } from "zod";

const mm = z.number().min(0.001).max(1e6);
const name = z.string().trim().min(1).max(80).regex(/^[^\\/:*?"<>|\x00-\x1f]+$/);
const shape = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("box"), length: mm, width: mm, height: mm }).strict(),
  z.object({ kind: z.literal("cylinder"), radius: mm, height: mm }).strict(),
  z.object({ kind: z.literal("cone"), radius: mm, height: mm }).strict(),
  z.object({ kind: z.literal("sphere"), radius: mm }).strict(),
]);
export const axis = z.number().min(-1e7).max(1e7);
export function validEdgeGroups(edges:string[]){
  if(edges.length===2 && edges.some(e=>e.length!==4))return false;
  const groups=edges.join("+").split("|");
  return groups.length<=18 && groups.every(group=>{
    if(group==="joint")return true;
    const planes=group.split("+");
    return planes.length<=2 && planes.every(p=>/^[xyz](min|max)$/.test(p)) &&
      new Set(planes.map(p=>p[0])).size===planes.length;
  });
}
export const featureSchema = z.object({
  kind:z.enum(["extrude","cut","fuse","common","revolve","revolvecut","loft","sweep","curvedrod","curvedcut","fillet","chamfer","shell","pattern","mirror","ring","symmetry"]),
  value:axis, axis:z.number().int().min(0).max(2), count:z.number().int().min(2).max(64),
  sketch:z.string().uuid().optional(), second:z.string().uuid().optional(),
  grow:z.number().positive().max(2).optional(),
  support:z.enum(["fixed","end","through"]).optional(),
  vertical:z.boolean().optional(),
  optional:z.boolean().optional(),suppressed:z.boolean().optional(),
  edgeBase:z.number().int().min(1).max(31).optional(),
  edges:z.array(z.string().max(179)).min(1).max(2).optional(),
  points:z.array(z.tuple([axis,axis,axis,mm])).min(3).max(16).optional(),
}).strict().refine(f=>f.grow===undefined || f.kind==="cut","grow requires cut").refine(f=>(!f.suppressed || f.optional===true) && (!f.optional || ["fillet","chamfer","cut"].includes(f.kind)) &&
  (!f.edgeBase || !!f.edges)).refine(f=>!f.edges || (!f.vertical && ["fillet","chamfer"].includes(f.kind) &&
  validEdgeGroups(f.edges))).refine(f=>(f.kind==="curvedrod"||f.kind==="curvedcut")===!!f.points && (!f.points || f.points.every(([x,y,z],i,p)=>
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
    host:z.string().uuid(),kind:z.enum(["contact","opening","through","clearance","slot","latch","hinge","embed"]),
    feature:z.number().int().min(1).max(32).optional(),sketch:z.string().uuid().optional(),
    depth:mm.optional(),clearance:z.number().min(0).max(1e6).optional(),angle:axis.optional()
  }).strict().refine(f=>f.travel===undefined && f.slideAxis===undefined ||
    f.kind==="latch" && f.travel!==undefined && f.slideAxis!==undefined)).max(16).optional(),
  mount:z.object({
    parent:z.string().uuid().optional(),kind:z.enum(["free","concentric","plane","distance","angle"]),
    offset:z.tuple([axis,axis,axis]), rotation:z.tuple([axis,axis,axis]), value:axis, fixed:z.boolean()
  }).strict().optional(),
  id: z.string().uuid(), name, folder: name.or(z.literal("")), group:z.string().min(1).max(80).optional(),
  color: z.string().regex(/^#[a-f0-9]{6}$/i), shape:shape.nullable(),
  features:z.array(featureSchema).max(32).optional(),
  xyz: z.tuple([axis, axis, axis]), yaw: z.number().finite(),
}).strict().refine(p=>p.shape!==null || !!p.features?.length);
export const point = z.tuple([axis,axis]);
export const vector = z.tuple([axis,axis,axis]);
export const stroke = z.object({
  kind: z.enum(["line","rect","circle","arc","polygon","slot","bezier"]),
  controls: z.tuple([point,point]).optional(),
  a: point, b: point, construction: z.boolean(),
  sides: z.number().int().min(3).max(64), width: mm, sweep: z.number().min(-360).max(360),
  // [columns, rows, step u, step v]: this closed stroke repeated over a lattice.
  grid: z.tuple([z.number().int().min(1).max(100),z.number().int().min(1).max(100),axis,axis]).optional(),
}).strict().refine(s => s.kind==="bezier" ? !!s.controls && !s.grid : !s.controls)
  .refine(s => !s.grid || (s.kind !== "line" && s.kind !== "arc" && s.grid[0]*s.grid[1] <= 1000)).refine(s => Math.hypot(s.b[0]-s.a[0],s.b[1]-s.a[1]) >= 0.0001 &&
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
const groupCoordinate = axis.or(z.string().startsWith("=").max(128));
const groupVector = z.tuple([groupCoordinate,groupCoordinate,groupCoordinate]);
export const projectSchema = z.object({
  groups:z.array(z.object({
    id:z.string().min(1).max(80),parent:z.string().min(1).max(80).optional(),
    xyz:groupVector.optional(),rotation:groupVector.optional(),
    hinge:z.object({axis:z.enum(["X","Y","Z"]),min:z.number().min(-360),max:z.number().max(360),
      angle:groupCoordinate}).strict().refine(h=>h.min<h.max).optional()
  }).strict()).max(100).optional(),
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

import {z} from "zod";
import type {Project, Part, PartIssue, Sketch, SketchRepair, Solid} from "./mscad";

const fields=z.record(z.string(),z.unknown());
const program=z.object({
  op:z.literal("program"),
  parameters:z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/),z.number().min(-1e7).max(1e7)).optional(),
  sketches:z.array(fields).max(100).default([]),
  parts:z.array(fields).max(100).default([]),
  expect:z.object({size:z.tuple([z.number().positive(),z.number().positive(),z.number().positive()]).optional(),
    part:z.union([z.string().uuid(),z.number().int().positive()]).optional(),
    count:z.number().int().positive().optional()}).strict().optional()
}).strict();
// A member between two points, its thickness set per end: splayed or tapered legs, raked posts, struts, handles.
const value=z.union([z.number(),z.string().max(128)]), place=z.tuple([value,value,value]);
const rodSpec=z.object({from:place,to:place,radius:value,radius2:value.optional()}).strict();
/** Normal of a rod's two end sections. Within 20° of a world axis they are cut flat to it, so splayed feet stand flat. */
function endNormal(axis:number[]){
  const length=Math.hypot(...axis);
  if(!(length>=.001))throw Error("Hai đầu thanh phải ở hai chỗ khác nhau.");
  const unit=axis.map(v=>v/length), main=unit.findIndex(v=>Math.abs(v)>=Math.cos(Math.PI/9));
  return main<0?unit:[0,1,2].map(i=>i===main?1:0);
}
type Binding=NonNullable<Project["bindings"]>[number];
type Dict=Record<string,unknown>;

// Arithmetic only. No JS evaluation, calls, member access or implicit globals.
export function calculate(source:string,vars:Record<string,number>,i:number){
  const bad=()=>{throw Error("Biểu thức không hợp lệ: "+source.slice(0,128));};
  if(source.length>128 || !source.startsWith("="))return bad();
  const tokens=source.slice(1).match(/[A-Za-z][A-Za-z0-9_]*|\d+(?:\.\d+)?|[^\s]/g)??[];
  let at=0;
  function atom():number{
    const t=tokens[at++];
    if(!t)return bad();
    if(t==="-")return -atom();
    if(t==="("){const v=sum();if(tokens[at++]!==")")return bad();return v;}
    if(t==="i")return i;
    if(/^\d/.test(t))return Number(t);
    if(!Object.hasOwn(vars,t))return bad();
    return vars[t];
  }
  function product(){
    let v=atom();
    while(tokens[at]==="*"||tokens[at]==="/"){
      const op=tokens[at++],b=atom();
      if(op==="/"&&b===0)return bad();
      v=op==="*"?v*b:v/b;
    }
    return v;
  }
  function sum(){
    let v=product();
    while(tokens[at]==="+"||tokens[at]==="-")v+=tokens[at++]==="+"?product():-product();
    return v;
  }
  const v=sum();
  if(at!==tokens.length||!Number.isFinite(v)||Math.abs(v)>1e7)return bad();
  return v;
}

function objects(value:unknown){
  return z.array(fields).max(1000).parse(value);
}
function checkFields(o:Dict,allowed:string){
  for(const key of Object.keys(o))if(!allowed.split(" ").includes(key))throw Error("Trường không hỗ trợ: "+key);
}
export function compileProgram(doc:Project,input:unknown,validate:(data:unknown)=>Project){
  const spec=program.parse(input);
  const parameters={...doc.parameters,...spec.parameters};
  if(Object.keys(parameters).length>64||Object.hasOwn(parameters,"i"))throw Error("Tối đa 64 biến, i dành cho vòng lặp.");
  const parts=structuredClone(doc.parts), sketches=structuredClone(doc.sketches??[]);
  let bindings:Binding[]=[];
  const touched=new Set<string>();
  // Visit existing numeric leaves only. Stored field paths are never used for property writes.
  const previous=new Map(doc.bindings?.map(b=>[b.id+":"+b.field,b]));
  function resolve(obj:Dict,id:string,index:number,existing:boolean,path=""){
    if(path.length>100)throw Error("Cấu trúc quá sâu.");
    for(const [k,v] of Object.entries(obj)){
      if(!/^[a-zA-Z0-9_]+$/.test(k)||["__proto__","constructor","prototype"].includes(k))throw Error("Trường không hợp lệ.");
      const field=path?path+"."+k:k;
      if(v!==null&&typeof v==="object"){resolve(v as Dict,id,index,existing,field);continue;}
      const old=existing?previous.get(id+":"+field):undefined;
      const binding=old&&typeof v==="number"&&old.last===v?old:
        !existing&&typeof v==="string"&&v.startsWith("=")?{id,field,index,expression:v}:undefined;
      if(!binding)continue;
      const last=calculate(binding.expression,parameters,binding.index);
      if(existing&&last!==v)touched.add(id);
      obj[k]=last;
      bindings.push({...binding,last});
    }
  }
  for(const item of [...parts,...sketches])resolve(item,item.id,0,true);
  function patch(o:Dict,id:string,index:number,raw=o){
    bindings=bindings.filter(b=>{
      if(b.id!==id)return true;
      const [root,key]=b.field.split(".");
      if(root==="shape"&&raw.shape)return !Object.hasOwn(raw.shape,key);
      return !Object.hasOwn(raw,root);
    });
    resolve(o,id,index,false);
    touched.add(id);
  }
  const refs=new Map<string,string>();
  for(const raw of spec.sketches){
    checkFields(raw,"key id name plane strokes constraints");
    const {key,id,...data}=structuredClone(raw);
    const prior=sketches.find(s=>s.id===id);
    if(id!==undefined&&!prior)throw Error("Sketch không tồn tại.");
    const uid=prior?.id??crypto.randomUUID();
    if(key!==undefined){
      if(typeof key!=="string"||!key||refs.has(key)||sketches.some(s=>s.id===key))throw Error("Khóa Sketch trùng hoặc rỗng.");
      refs.set(key,uid);
    }
    if(data.strokes)data.strokes=objects(data.strokes).map(s=>({construction:false,sides:6,width:1,sweep:90,...s}));
    patch(data,uid,0);
    // The schema wants an exact unit normal; a tilted one written with a few decimals is off by more than it allows.
    const plane=data.plane as {label?:unknown;normal?:unknown}|undefined, n=plane?.normal;
    // A plane sent by the AI replaces the whole default, and the schema needs its display name.
    if(plane)plane.label??=prior?.plane.label??"Mặt phẳng";
    if(Array.isArray(n)&&n.every(v=>typeof v==="number")){
      const length=Math.hypot(...n);
      if(length>0)plane!.normal=n.map(v=>v/length);
    }
    if(prior)Object.assign(prior,data);
    else sketches.push({id:uid,name:"Sketch "+(sketches.length+1),plane:{label:"XY",origin:[0,0,0],normal:[0,0,1]},...data} as Sketch);
  }
  for(const raw of spec.parts){
    checkFields(raw,"id name folder color xyz yaw shape features append repeat rod");
    const repeat=z.number().int().min(1).max(100).parse(raw.repeat??1);
    const prior=parts.find(p=>p.id===raw.id);
    if(raw.id!==undefined&&(!prior||repeat!==1))throw Error("Không thể lặp hoặc tìm chi tiết cần sửa.");
    if(parts.length+(prior?0:repeat)>100)throw Error("Vượt giới hạn 100 chi tiết.");
    for(let i=0;i<repeat;i++){
      const data=structuredClone(raw);
      delete data.repeat;delete data.id;
      const id=prior?.id??crypto.randomUUID();
      // A rod is stored as two round sketches and a loft between them, so it stays editable like any other part.
      if(data.rod!==undefined){
        const rod=rodSpec.parse(data.rod), num=(v:number|string)=>typeof v==="number"?v:calculate(v,parameters,i);
        const moved=Array.isArray(data.xyz)?data.xyz.some(v=>v!==0):data.xyz!==undefined;
        if(data.shape||moved||(data.yaw!==undefined&&data.yaw!==0))throw Error("Thanh (rod) đặt bằng from/to, không dùng shape, xyz hay yaw.");
        const normal=endNormal(rod.to.map((v,k)=>num(v)-num(rod.from[k])));
        const old=prior?.features?.[0]?.kind==="loft"?prior.features:undefined;
        const title=String(data.name??prior?.name??"Thanh").slice(0,60)+(repeat>1?" "+(i+1):"");
        const [first,second]=([["from","sketch",rod.radius],["to","second",rod.radius2??rod.radius]] as const).map(([end,ref,radius])=>{
          if(!(num(radius)>0))throw Error("Bán kính thanh phải lớn hơn 0.");
          const shared=parts.some(p=>p!==prior&&p.features?.some(f=>f.sketch===old?.[0][ref]||f.second===old?.[0][ref]));
          const found=shared?undefined:sketches.find(s=>s.id===old?.[0][ref]);
          if(!found&&sketches.length>=100)throw Error("Mỗi thanh dùng 2 Sketch, tối đa 100 Sketch: hãy bớt thanh.");
          const section:Dict={name:title+(end==="from"?" · đầu 1":" · đầu 2"),plane:{label:"Đầu thanh",origin:[...rod[end]],normal:[...normal]},
            strokes:[{kind:"circle",a:[0,0],b:[radius,0],construction:false,sides:6,width:1,sweep:90}]};
          const uid=found?.id??crypto.randomUUID();
          patch(section,uid,i);
          if(found){delete found.constraints;delete found.outline;Object.assign(found,section);}
          else sketches.push({id:uid,...section} as Sketch);
          return uid;
        });
        // Operations given with the rod (or kept from before) apply after the loft.
        data.features=[{kind:"loft",sketch:first,second},...(data.features!==undefined?objects(data.features):old?.slice(1)??[])];
        data.shape=null;
        delete data.rod;delete data.xyz;delete data.yaw;
      }
      if(prior?.shape && data.shape)data.shape={...prior.shape,...fields.parse(data.shape)};
      if(prior?.mount?.fixed&&(data.xyz||data.yaw!==undefined))throw Error("Chi tiết đã cố định.");
      if(data.features!==undefined||data.append!==undefined){
        const base=data.features===undefined?prior?.features??[]:objects(data.features);
        const list=[...base,...objects(data.append??[])];
        if(list.length>32)throw Error("Quá 32 lệnh trên một chi tiết.");
        data.features=list.map(f=>{
          const op:Dict={...f,axis:f.axis??0,count:f.count??2};
          if(op.kind==="cut"&&op.support==="through"&&op.value===undefined)op.value=-1;
          if(op.value===undefined&&["mirror","loft","sweep","curvedrod"].includes(String(op.kind)))op.value=0;
          for(const k of ["sketch","second"])if(typeof op[k]==="string")op[k]=refs.get(op[k])??op[k];
          return op;
        });
        delete data.append;
      }
      if(repeat>1)data.name=String(data.name??"Part")+" "+(i+1);
      patch(data,id,i,raw);
      if(prior)Object.assign(prior,data);
      else parts.push({id,shape:null,folder:"",color:"#7796aa",xyz:[0,0,0],yaw:0,...data} as Part);
    }
  }
  const next=validate({...doc,parameters,bindings,parts,sketches});
  if(!touched.size)throw Error("Không có thay đổi hình học.");
  if(spec.expect?.count!==undefined&&next.parts.length!==spec.expect.count)throw Error("Số Part đo được "+next.parts.length+", cần "+spec.expect.count);
  for(const p of next.parts){
    const copies=p.features?.reduce((n,f)=>f.kind==="pattern"?n*f.count:n,1)??1;
    if(copies>1000)throw Error("Quá nhiều bản sao trong "+p.name);
  }
  for(const p of next.parts)for(const f of p.features??[]){
    for(const ref of [f.sketch,f.second])if(ref&&!next.sketches?.some(s=>s.id===ref))throw Error("Thiếu Sketch của "+p.name);
    if((f.sketch&&touched.has(f.sketch))||(f.second&&touched.has(f.second)))touched.add(p.id);
  }
  const focus=next.parts.find(p=>touched.has(p.id));
  if(!focus)throw Error("Cần có chi tiết sử dụng Sketch đã sửa.");
  const target=spec.expect?.part;
  const expectedPart=typeof target==="number"?next.parts[target-1]?.id:target;
  if(target!==undefined && (!spec.expect?.size || !next.parts.some(p=>p.id===expectedPart)))
    throw Error("Thiếu kích thước hoặc chi tiết cần đo.");
  return {doc:next,part:focus,expected:spec.expect?.size,expectedPart,summary:next.parts.filter(p=>touched.has(p.id)).length+" chi tiết thay đổi"};
}

type Bounds={min:number[];max:number[]};
type Measurements=Bounds & {perPart?:Bounds[]};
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

// Stop on acceptance or a failed correction. Only another built program gets a new picture.
export async function reviewPictures<T extends {program:boolean}>(built:T,look:(current:T,attempt:number)=>Promise<T|undefined>){
  for(let attempt=1;built.program;attempt++){
    const next=await look(built,attempt);
    if(!next)break;
    built=next;
  }
  return built;
}

/** Only errors in the program itself: a dropped connection, a busy service or a cancelled run is not the model's to fix. */
export function canRepair(command:unknown,e:unknown):e is Error{
  return !!command&&typeof command==="object"&&"op" in command&&command.op==="program"
    &&e instanceof Error&&e.name!=="AbortError"&&!(e instanceof TypeError)&&e.cause!=="service";
}

const location=z.object({
  partId:z.string().uuid(),step:z.number().int().positive(),code:z.string(),sketchId:z.string().uuid().optional(),
  stroke:z.number().optional(),instance:z.number().optional(),contours:z.array(z.number()).optional(),
  errorMm:z.number().nonnegative().optional(),
}).passthrough();

/** Only the failed operation and its private, unconstrained sketch can be patched. */
export function repairScope(doc:Project,issue:PartIssue){
  const {error,part}=issue;
  if(issue.assembly){
    const assembly=issue.assembly;
    if(assembly.locked || !assembly.targets.length || part.id!==assembly.partId || !doc.parts.includes(part))throw error;
    const diagnostic={partId:part.id,code:assembly.code,step:1};
    const data={diagnostic,part,assembly};
    function apply(input:unknown){
      const mm=z.number().min(-1e7).max(1e7),vector=z.tuple([mm,mm,mm]);
      const patch=z.object({op:z.literal("repair"),partId:z.literal(part.id),step:z.literal(1),
        mount:z.object({parent:z.string().uuid(),kind:z.enum(["concentric","distance","plane"]),
          offset:vector,rotation:vector,value:mm,fixed:z.literal(false)}).strict()}).strict().safeParse(input);
      if(!patch.success)throw error;
      const {mount}=patch.data;
      if(!assembly.targets.some(t=>t.id===mount.parent) ||
        (assembly.code==="UNSEATED_FILTER" && mount.kind!=="concentric") ||
        JSON.stringify(part.mount)===JSON.stringify(mount))throw error;
      return {...doc,parts:doc.parts.map(p=>p===part?{...p,mount}:p)};
    }
    return {data,apply};
  }
  const parsed=location.safeParse("diagnostic" in error?error.diagnostic:null);
  if(!parsed.success || parsed.data.partId!==part.id || !doc.parts.includes(part))throw error;
  const diagnostic=parsed.data;
  const {step,sketchId}=diagnostic;
  const feature=part.features?.[step-1];
  if(!feature || (sketchId && sketchId!==feature.sketch && sketchId!==feature.second))throw error;
  const refs=[feature.sketch,feature.second,part.features?.[0].sketch];
  if(diagnostic.code==="CUT_NO_EFFECT") {
    for(const prior of part.features?.slice(0,step-1)??[]){
      if(prior.kind==="cut" || prior.kind==="fuse")refs.push(prior.sketch);
    }
  }
  const sketches=doc.sketches?.filter(s=>refs.includes(s.id));
  const sketch=sketches?.find(s=>s.id===sketchId);
  const editable=sketch && !sketch.constraints?.length && !sketch.outline?.length &&
    !doc.bindings?.some(b=>b.id===sketchId) && !doc.parts.some(p=>p.features?.some((f,i)=>
      (p!==part || i!==step-1) && (f.sketch===sketchId || f.second===sketchId)));
  const prefix="features."+(step-1)+".";
  const locked=doc.bindings?.filter(b=>b.id===part.id && b.field.startsWith(prefix))
    .map(b=>b.field.slice(prefix.length).split(".")[0])??[];
  const parent=doc.parts.find(p=>p.id===part.mount?.parent);
  const data={diagnostic,part,sketches,locked,editableSketch:editable?sketchId:null,
    parent:parent && {id:parent.id,xyz:parent.xyz,yaw:parent.yaw,mount:parent.mount}};
  function apply(input:unknown){
    const patch=z.object({
      op:z.literal("repair"),partId:z.literal(part.id),step:z.literal(step),
      feature:z.object({value:z.number(),support:z.enum(["fixed","end","through"]),axis:z.number(),
        edges:z.array(z.string()),vertical:z.boolean(),points:z.array(z.array(z.number()))}).partial().strict().optional(),
      sketch:z.object({id:z.literal(sketchId??""),strokes:z.array(fields).min(1).optional(),
        plane:z.object({origin:z.array(z.number()),normal:z.array(z.number())}).strict().optional()}).strict().optional()
    }).strict().safeParse(input);
    if(!patch.success || (patch.data.sketch && !editable) || locked.some(k=>Object.hasOwn(patch.data.feature??{},k)))
      throw Error("AI sửa ngoài phạm vi cho phép. Đã giữ nguyên bản dựng trước.");
    const {feature:change,sketch:edit}=patch.data;
    const next={...doc,
      parts:doc.parts.map(p=>p!==part?p:{...p,features:p.features?.map((f,i)=>i===step-1?{...f,...change}:f)}),
      sketches:doc.sketches?.map(s=>s!==sketch || !edit?s:{...s,strokes:edit.strokes??s.strokes,plane:{...s.plane,...edit.plane}})
    };
    if(JSON.stringify(next)===JSON.stringify(doc))throw error;
    return next;
  }
  return {data,apply};
}

type Built={doc:Project;issues:PartIssue[]};

// Resolved operations are enough to rebuild. Leave chat, expressions and user labels out.
export function cadTraceFrame(built:Built & {items:{part:Part}[];corrections:SketchRepair[]}, previous:Project|undefined,
  bounds:Measurements|undefined, expected?:number[],expectedPart?:string, verdict?:"built"|"mismatch"){
  const {doc,issues,items}=built;
  const refs=new Set(doc.parts.flatMap(p=>p.features?.flatMap(f=>[f.sketch,f.second])??[]));
  const geometry={
    name:"CAD",
    parts:doc.parts.map(({id,shape,features,xyz,yaw,mount})=>({
      id,shape,features,xyz,yaw,mount,name:"CAD",folder:"",color:"#888888"
    })),
    sketches:doc.sketches?.filter(s=>refs.has(s.id)).map(({id,plane,strokes,constraints})=>({
      id,name:"CAD",plane:{...plane,label:"CAD"},strokes,constraints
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
        stroke:d?.stroke,instance:d?.instance,contours:d?.contours,errorMm:d?.errorMm};
    })};
  return {geometry,expected,expectedPart,changes,auto,result};
}

export type RepairData=ReturnType<typeof repairScope>["data"];
export async function reviewProgram<T extends Built>(doc:Project,build:(candidate:unknown)=>Promise<T>,
  ask:((data:RepairData,attempt:number,error:PartIssue["error"],failures:number)=>Promise<unknown>)|undefined,check:()=>void){
  let candidate:unknown=doc;
  for(let attempt=1;;attempt++){
    check();
    const result=await build(candidate);
    check();
    if(!result.issues.length)return result;
    const failures=result.issues.filter(i=>i.status==="failed");
    const issue=failures[0]??result.issues[0];
    if(!ask || !failures.length)throw issue.error;
    const scope=repairScope(result.doc,issue);
    const patch=await ask(scope.data,attempt,issue.error,failures.length);
    check();
    candidate=scope.apply(patch);
  }
}

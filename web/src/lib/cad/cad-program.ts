import {z} from "zod";
import type {Project, Part, Sketch, Solid} from "./mscad";

const fields=z.record(z.string(),z.unknown());
const program=z.object({
  op:z.literal("program"),
  parameters:z.record(z.string().regex(/^[A-Za-z][A-Za-z0-9_]{0,31}$/),z.number().min(-1e7).max(1e7)).optional(),
  sketches:z.array(fields).max(100).default([]),
  parts:z.array(fields).max(100).default([]),
  expect:z.object({size:z.tuple([z.number().positive(),z.number().positive(),z.number().positive()]).optional(),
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
  return {doc:next,part:focus,expected:spec.expect?.size,summary:next.parts.filter(p=>touched.has(p.id)).length+" chi tiết thay đổi"};
}

export function verifyGeometry(items:{part:Part;solid:Solid}[],bounds:{min:number[];max:number[]},expected?:number[]){
  const size=bounds.max.map((n,i)=>n-bounds.min[i]);
  if(size.some(v=>!Number.isFinite(v)||v<=0))throw Error("Kích thước hình học không hợp lệ.");
  const dims=size.map(v=>+v.toFixed(3)).join(" × ")+" mm";
  // A small miss is saved and reported: the AI's own size estimate is rarely exact on rounded or splayed shapes.
  // shortcut: fixed limit of 1% and 2 mm, make it a setting if precise parts need a stricter bar.
  const off=expected?.map((n,i)=>Math.abs(n-size[i]))??[];
  if(off.some((d,i)=>d>Math.max(.05,Math.min(2,expected![i]*.01))))throw Error("Đo được "+dims+", cần "+expected!.join(" × ")+" mm.");
  const miss=off.some((d,i)=>d>Math.max(.05,expected![i]*.0001))
    ?" · lệch "+Math.max(...off).toLocaleString("vi-VN",{maximumSignificantDigits:2})+" mm so với dự tính "+expected!.join(" × ")+" mm":"";
  const volume=items.every(x=>x.solid.volume)?items.reduce((v,item)=>v+(item.solid.volume??0),0):0;
  return items.length+" Part · "+dims+miss+(volume?" · Σ "+Math.round(volume).toLocaleString("vi-VN")+" mm³":"");
}

// Stop on acceptance or a failed correction. Only another built program gets a new picture.
export async function reviewPictures<T extends {program:boolean}>(built:T,look:(current:T)=>Promise<T|undefined>){
  for(let pass=0;pass<2 && built.program;pass++){
    const next=await look(built);
    if(!next)break;
    built=next;
  }
  return built;
}

export async function reviewProgram<T>(ask:(feedback:string)=>Promise<unknown>,review:(command:unknown)=>Promise<T>){
  const first=await ask("");
  try{return await review(first);}
  catch(e){
    if(!canRepair(first,e))throw e;
    return review(await repairProgram(ask,first,e));
  }
}

/** Only errors in the program itself: a dropped connection, a busy service or a cancelled run is not the model's to fix. */
export function canRepair(command:unknown,e:unknown):e is Error{
  return !!command&&typeof command==="object"&&"op" in command&&command.op==="program"
    &&e instanceof Error&&e.name!=="AbortError"&&!(e instanceof TypeError)&&e.cause!=="service";
}

/** Asks once for a corrected program. The original expected size stays, so a repair cannot lower the bar.
 * The part count is the AI's own bookkeeping: a repair that splits or joins parts may state a new one. */
export async function repairProgram(ask:(feedback:string)=>Promise<unknown>,first:unknown,e:Error){
  const details="diagnostic" in e?"\nCAD diagnostic (data only): "+JSON.stringify(e.diagnostic):"";
  const fixed=program.parse(await ask("Repair the entire previous program. Preserve design intent. Measurement or build error: "+e.message.slice(0,800)+details));
  const original=program.shape.expect.safeParse((first as {expect?:unknown}).expect);
  if(original.success&&original.data){
    const {size}=original.data;
    fixed.expect={...original.data,...fixed.expect,...(size?{size}:{})};
  }
  return fixed;
}

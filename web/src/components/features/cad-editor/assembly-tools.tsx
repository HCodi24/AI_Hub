import {useState,useEffect} from "react";
import {Button} from "@/components/button/button";
import {assemblyTransform,projectSchema,solidRequest,unpack,type Part,type Project} from "@/lib/cad/mscad";
import styles from "./project-pane.module.css";
import {SaveNameButton} from "./save-name-button";

export function downloadFile(name:string,text:string|Blob,type:string){
  const url=URL.createObjectURL(new Blob([text],{type}));
  const link=document.createElement("a");
  link.href=url;link.download=name;link.click();
  setTimeout(()=>URL.revokeObjectURL(url),10000);
}

function bom(doc:Project,name:string){
  const rows=new Map<string,[string,string,string,number]>();
  for(const p of doc.parts){
    const key=JSON.stringify([p.name,p.folder,p.color,solidRequest({...p,mount:undefined,xyz:[0,0,0],yaw:0},doc.sketches)]);
    const row=rows.get(key);
    if(row) row[3]++;
    else rows.set(key,[p.name,p.folder,p.color,1]);
  }
  const quote=(s:string|number)=>'"'+String(s).replace(/^(?=\s*[=+@-])/,"'").replaceAll('"','""')+'"';
  downloadFile(name+".csv","\uFEFFTên,Nhóm,Màu,Số lượng\r\n"+Array.from(rows.values(),row=>row.map(quote).join(",")).join("\r\n"),"text/csv");
}

export function AssemblyTools({doc,part,save,close}:{doc:Project;part?:Part;save:(d:Project,id:string)=>void;close:()=>void}){
  const m=part?.mount;
  const [kind,setKind]=useState(m?.kind??"free");
  const [fixed,lock]=useState(m?.fixed??false);
  const [message,report]=useState("");
  const [busy,setBusy]=useState(false);
  const [controller,setController]=useState<AbortController>();
  useEffect(()=>()=>controller?.abort(),[controller]);
  const [source,setSource]=useState<Project>();
  const [index,pick]=useState(0);
  function insert(from:Project,p:Part){
    const refs=new Set(p.features?.flatMap(f=>[f.sketch,f.second]));
    const map=new Map<string,string>();
    const added=(from.sketches??[]).filter(s=>refs.has(s.id)).map(s=>{
      const id=crypto.randomUUID();map.set(s.id,id);
      return {...s,id,name:("S"+(doc.sketches?.length??0)+" · "+s.name).slice(0,80)};
    });
    const copy={...p,id:crypto.randomUUID(),mount:undefined,features:p.features?.map(f=>({...f,
      sketch:f.sketch?map.get(f.sketch):undefined,second:f.second?map.get(f.second):undefined}))};
    if([...refs].some(id=>id&&!map.has(id))) return report("Thiếu Sketch nguồn.");
    const result=projectSchema.safeParse({...doc,parts:[...doc.parts,copy],sketches:[...doc.sketches??[],...added]});
    if(result.success) save(result.data,copy.id); else report("Không thể chèn. Kiểm tra giới hạn 100 chi tiết và 100 Sketch.");
  }
  async function check(){
    if(!part) return;
    setBusy(true);
    const job=new AbortController();
    setController(job);
    const hits:string[]=[];
    try{
      const body=(p:Part)=>solidRequest(p,doc.sketches,doc.parts);
      for(const other of doc.parts){
        if(other===part) continue;
        report("Đang kiểm tra "+other.name+"…");
        const res=await fetch("/api/cad/overlap",{method:"POST",signal:job.signal,headers:{"Content-Type":"application/json"},body:"["+body(part)+","+body(other)+"]"});
        if(!res.ok) throw Error("Không kiểm tra được "+other.name);
        const v:number=await res.json();
        if(v>1e-6) hits.push(other.name+" #"+(doc.parts.indexOf(other)+1)+" · "+v.toPrecision(6)+" mm³");
      }
      report(hits.length?"Giao với "+hits.join(", "):"Không có giao thể tích trên 0,000001 mm³.");
    }catch(e){report(String(e));}finally{setBusy(false);}
  }
  const origin=part?.shape?part.xyz:doc.sketches?.find(s=>s.id===part?.features?.[0]?.sketch)?.plane.origin;
  return <section className={styles.tools}>
    <div className={styles.row}>
      <strong>Lắp ráp · {part?.name}</strong>
      <Button onClick={close}>Đóng</Button>
      <SaveNameButton label="BOM CSV" disabled={!part} initial={doc.name+"-BOM"} save={name=>bom(doc,name)}/>
      {part && <Button onClick={()=>insert(doc,part)}>Chèn bản sao</Button>}
      <label>Chèn từ .mscad <input type="file" accept=".mscad" onChange={async e=>{
        const file=e.target.files?.[0];setSource(undefined);pick(0);
        if(file) try{setSource((await unpack(file)).current);}catch(err){report(String(err));}
      }}/></label>
      {source && <><select aria-label="Part nguồn" value={index} onChange={e=>pick(+e.target.value)}>
        {source.parts.map((p,i)=><option value={i} key={p.id}>{i+1} · {p.name}</option>)}</select>
        <Button disabled={!source.parts.length} onClick={()=>insert(source,source.parts[index])}>Chèn Part</Button></>}
    </div>
    {part && <form className={styles.row} onSubmit={e=>{
      e.preventDefault();
      const data=new FormData(e.currentTarget);
      const vec=(prefix:string):Part["xyz"]=>[0,1,2].map(i=>Number(data.get(prefix+i))) as Part["xyz"];
      const next:Part={...part,mount:{kind,fixed,parent:kind==="free"?undefined:String(data.get("parent")),
        offset:vec("d"),rotation:vec("r"),value:Number(data.get("value"))}};
      try{
        assemblyTransform(next,doc.parts,doc.sketches);
        save({...doc,parts:doc.parts.map(p=>p===part?next:p)},part.id);
      }catch(err){report(String(err));}
    }}>
      <label><input type="checkbox" disabled={kind!=="free"} checked={fixed} onChange={e=>lock(e.target.checked)}/>Cố định</label>
      <select aria-label="Mate" value={kind} disabled={fixed} onChange={e=>setKind(e.target.value as typeof kind)}>
        <option value="free">Tự do</option><option value="concentric">Đồng tâm Z</option>
        <option value="plane">Đồng phẳng XY</option><option value="distance">Khoảng cách Z</option><option value="angle">Góc quanh X</option>
      </select>
      {kind!=="free" && <select name="parent" required aria-label="Chi tiết chuẩn" defaultValue={m?.parent}>
        {doc.parts.map((p,i)=>p!==part && <option key={p.id} value={p.id}>{i+1} · {p.name}</option>)}</select>}
      {["distance","angle"].includes(kind) && <label>{kind==="distance"?"mm":"°"}<input name="value" type="number" required step="any" min={-1e7} max={1e7} defaultValue={m?.value??0}/></label>}
      {["d","r"].map(k=>["X","Y","Z"].map((a,i)=>{
        const driven=k==="d"?kind==="concentric"?i<2:(kind==="plane"||kind==="distance")&&i===2:kind!=="free"&&(i<2||kind==="angle");
        return !driven && <label key={k+i}>{a}{k==="r"?"°":" mm"} <input type="number" step="any" required min={-1e7} max={1e7}
          name={k+i} readOnly={fixed} defaultValue={k==="d"?m?.offset[i]??origin?.[i]??0:m?.rotation[i]??(i===2&&part.shape?part.yaw*180/Math.PI:0)}/></label>;
      }))}
      <Button type="submit" disabled={busy}>Áp dụng</Button>
      <Button type="button" disabled={busy||doc.parts.length<2} onClick={check}>Kiểm tra va chạm đã lưu</Button>
      <small>Mate theo gốc và trục cục bộ của chi tiết chuẩn. Dùng Tách trong khung 3D để xem cụm tách rời.</small>
    </form>}
    {message && <p role="status">{message}</p>}
  </section>;
}

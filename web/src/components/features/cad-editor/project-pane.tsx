import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/button/button";
import { notify } from "@/components/toast/toast";
import { buildSolid, change, deserialize, maxFile, pack, serialize, start, unpack,
  type History, type Part, type Solid } from "@/lib/cad/mscad";
import { previewStoreFor } from "../preview/preview-file-store";
import { PrimitiveDialog } from "./primitive-dialog";
import { FeatureDialog } from "./feature-dialog";
import { AiCadPane } from "./ai-cad-pane";
import { AssemblyTools } from "./assembly-tools";
import { TechnicalSheet } from "./technical-sheet";
import { solidRequest } from "@/lib/cad/mscad";
import { ModelPane } from "../preview/model-pane";
import { GeometryCache } from "@/lib/cad/geometry-cache";
import { SketchEditor } from "./sketch-editor";
import { planes } from "@/lib/cad/sketch";
import type { Sketch } from "@/lib/cad/mscad";
import styles from "./project-pane.module.css";
import dialogStyles from "./primitive-dialog.module.css";

const prefix = "mscad:v1:";
export type BuiltPart = { part: Part; solid: Solid };

export function openProject(storeId: string | null, project: History, path: string = prefix + crypto.randomUUID()) {
  previewStoreFor(storeId).getState().openFile({ path, project, name: project.current.name + ".mscad" });
}

export async function openProjectFile(storeId: string | null, file: File) {
  if (file.size > maxFile) throw Error("Dự án vượt quá 64 MiB.");
  openProject(storeId, await unpack(file));
}

function drafts() {
  try { return Object.keys(localStorage).filter(k => k.startsWith(prefix)).map(path => {
    try { return { path, name: deserialize(localStorage.getItem(path)!).current.name }; }
    catch { return { path, name: "Bản nháp không đọc được" }; }
  }); } catch { return []; }
}

export function ProjectDialog({ storeId, close }: { storeId: string | null; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  const [items,setItems] = useState(drafts);
  const [error,setError] = useState("");
  useEffect(() => {
    const el = ref.current!;
    el.showModal();
    return () => el.close();
  }, []);
  return <dialog ref={ref} className={dialogStyles.dialog} onCancel={close} aria-label="Dự án CAD">
    <h2>Dự án CAD</h2>
    <form onSubmit={e => {
      e.preventDefault();
      try {
        openProject(storeId, start({ name: String(new FormData(e.currentTarget).get("name")), parts: [] }));
        close();
      } catch { setError("Tên dự án không hợp lệ."); }
    }}>
      <label>Tên dự án<input name="name" required maxLength={80} defaultValue="Thiết kế mới" /></label>
      <p><Button type="submit">Tạo dự án</Button></p>
    </form>
    <label>Mở .mscad<input type="file" accept=".mscad" onChange={async e => {
      const file = e.target.files?.[0];
      e.target.value = "";
      if (!file) return;
      try { await openProjectFile(storeId,file); close(); }
      catch (e) { setError(e instanceof Error ? e.message : "Không đọc được tệp .mscad."); }
    }} /></label>
    {items.length > 0 && <><p>Khôi phục bản nháp trên máy này</p>
      {items.map(({path,name}) => <div key={path} className={styles.row}>
        <Button onClick={() => {
          try { openProject(storeId,deserialize(localStorage.getItem(path)!),path); close(); }
          catch { setError("Không thể phục hồi bản nháp."); }
        }}>{name} · {path.slice(-6)}</Button>
        <Button onClick={() => {
          if (!confirm("Xóa bản nháp " + name + " trên máy này?")) return;
          localStorage.removeItem(path);
          setItems(drafts());
        }}>Xóa</Button>
      </div>)}</>}
    {error && <p role="alert">{error}</p>}
    <footer><Button onClick={close}>Đóng</Button></footer>
  </dialog>;
}

export function ProjectPane({ path, history, storeId, hidden, draft }: {
  draft?:import("../preview/preview-file-store").CadDraft;
  path: string; history: History; storeId: string | null; hidden: boolean;
}) {
  const doc = history.current;
  const [planeIndex,setPlane] = useState(0);
  const [shift,setShift] = useState("0");
  const [feature,setFeature] = useState<boolean|number>(false);
  const [ai,setAi] = useState(!!draft);
  function closeAi(){
    if(draft)previewStoreFor(storeId).setState(state=>({
      files:state.files.map(f=>f.path===path?{...f,cadDraft:undefined}:f)
    }));
    setAi(false);
  }
  const [panel,setPanel]=useState<"assembly"|"sheet"|null>(null);
  const [showProfiles,toggleProfiles] = useState(false);
  const [sketchId,setSketch] = useState("");
  const [revision,resetEditor] = useState(0);
  const sketches = doc.sketches ?? [];
  const drawing = sketches.find(s => s.id === sketchId);
  const inUse = new Set(doc.parts.flatMap(p=>p.features?.flatMap(f=>[f.sketch,f.second])??[]));
  function addSketch(base: Pick<Sketch,"plane"|"outline">) {
    if (sketches.length >= 100) return notify("Đã đạt giới hạn 100 Sketch.");
    const id = crypto.randomUUID();
    let n=1;
    while (sketches.some(s=>s.name==="Sketch "+n)) n++;
    const name = "Sketch " + n;
    update({...doc,sketches:[...sketches,{...base,id,name,strokes:[]}]});
    setSketch(id);
  }
  const [id,select] = useState("");
  const selected = doc.parts.find(p => p.id === id) ?? doc.parts[0];
  const [editing,edit] = useState<Part | "new" | null>(null);
  const [built,setBuilt] = useState<{ doc: typeof doc; items: BuiltPart[]; visible?:Sketch[] }>();
  const [error,setError] = useState("");
  const [retry,rebuild] = useState(0);
  const cache = useRef(new Map<string,Solid>());
  const [decoded]=useState(()=>new GeometryCache());
  const thumbnail = useRef<HTMLCanvasElement | null>(null);
  const [saved,setSaved] = useState(true);

  useEffect(() => {
    try { localStorage.setItem(path,serialize(history)); setSaved(true); }
    catch { setSaved(false); }
  }, [history,path]);

  useEffect(() => {
    const job = new AbortController();
    async function build() {
      thumbnail.current = null;
      setError("");
      const next = new Map<string,Solid>();
      const items: BuiltPart[] = [];
      for (const part of doc.parts) {
        const key = solidRequest(part,doc.sketches,doc.parts);
        const solid = next.get(key) ?? cache.current.get(key) ?? await buildSolid(part,job.signal,doc.sketches,doc.parts);
        job.signal.throwIfAborted();
        next.set(key,solid);
        items.push({part,solid});
      }
      cache.current = next;
      const used=new Set(doc.parts.flatMap(p=>p.features?.flatMap(f=>[f.sketch,f.second])??[]));
      setBuilt({doc,items,visible:doc.sketches?.filter(s=>!used.has(s.id))});
    }
    void build().catch(e => { if (!job.signal.aborted) setError(String(e.message)); });
    return () => job.abort();
  }, [doc,retry]);

  function update(next: Parameters<typeof change>[1]) {
    const project = change(history,next);
    if (typeof next === "string") resetEditor(n => n+1);
    previewStoreFor(storeId).setState(state => ({
      files: state.files.map(f => f.path === path ? { ...f, project } : f),
    }));
  }
  const [saving,setSaving] = useState(false);
  async function download() {
    if (saving || built?.doc !== doc) return;
    setSaving(true);
    try {
      const canvas = thumbnail.current;
      const png = doc.parts.length && canvas ? await new Promise<Blob | null>(resolve => canvas.toBlob(resolve)) : null;
      const zip = await pack(history,new Map(built.items.map(item => [item.part.id,item.solid])), png ?? undefined);
      const a = document.createElement("a");
      const url = URL.createObjectURL(zip);
      a.href = url;
      a.download = doc.name + ".mscad";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url),30000);
    } catch (e) { notify(String(e)); }
    finally { setSaving(false); }
  }
  const folders = [...new Set(doc.parts.map(p => p.folder))];
  if(ai) return <section className={styles.pane} hidden={hidden}>
    <AiCadPane path={path} hidden={hidden} storeId={storeId} history={history} selected={selected}
      draft={draft} cached={key=>cache.current.get(key)} close={closeAi} apply={(next,items,focus)=>{
        for(const {part,solid} of items)cache.current.set(solidRequest(part,next.sketches,next.parts),solid);
        update(next);select(focus);closeAi();
      }}/>
  </section>;
  return <section className={styles.pane} hidden={hidden}>
    <div className={styles.row}>
      {!drawing && <>
      <Button size="sm" onClick={()=>setPanel(panel==="assembly"?null:"assembly")}>Lắp ráp</Button>
      <Button size="sm" disabled={!selected} onClick={()=>setPanel(panel==="sheet"?null:"sheet")}>Bản vẽ</Button>
      {storeId!==null && <Button size="sm" onClick={()=>setAi(true)}>AI CAD</Button>}
      <select aria-label="Mặt phẳng" value={planeIndex} onChange={e=>setPlane(Number(e.target.value))}>
        {planes.map((p,i)=><option key={p.label} value={i}>{p.label}</option>)}
      </select>
      <label title="Dịch mặt phẳng theo trục tọa độ còn lại">Dời <input className={styles.offset} type="number" value={shift}
        onChange={e=>setShift(e.target.value)} step="any" aria-label="Dời mặt phẳng (mm)" /> mm</label>
      <Button size="sm" onClick={()=>{
        if(!shift || !Number.isFinite(+shift) || Math.abs(+shift)>1e7) return notify("Kiểm tra khoảng dời mặt phẳng.");
        const plane=planes[planeIndex];
        const origin:[number,number,number]=[0,0,0];
        origin[2-planeIndex]=+shift;
        addSketch({plane:{...plane,origin,label:plane.label+(+shift?" · "+shift+" mm":"")}});
      }}>+ Sketch</Button>
      {inUse.size>0 && <Button size="sm" onClick={()=>toggleProfiles(!showProfiles)}>{showProfiles?"Ẩn biên":"Hiện biên"}</Button>}
      {sketches.length>0 && <select aria-label="Mở Sketch" value="" onChange={e=>setSketch(e.target.value)}>
        <option value="">Sửa Sketch ({sketches.length})</option>
        {sketches.map(s=><option key={s.id} value={s.id}>{s.name} · {s.plane.label}</option>)}
      </select>}
      <Button size="sm" onClick={() => edit("new")} disabled={doc.parts.length >= 100}>+ Chi tiết</Button>
      {selected && <>
        <select aria-label="Chi tiết" value={selected.id} onChange={e => select(e.target.value)}>
          {folders.map(folder => <optgroup key={folder} label={folder || "Chưa phân nhóm"}>
            {doc.parts.filter(p => p.folder === folder).map(p =>
              <option key={p.id} value={p.id}>{p.name} · {doc.parts.indexOf(p)+1}</option>)}
          </optgroup>)}
        </select>
        {selected.shape && <Button size="sm" onClick={() => edit(selected)}>Sửa khối gốc</Button>}
        <Button size="sm" disabled={doc.parts.some(p=>p.mount?.parent===selected.id)} onClick={() => update({...doc,parts: doc.parts.filter(p => p !== selected)})}>Xóa</Button>
      </>}
      </>}
      {(selected || sketches.length>0) && <Button size="sm" onClick={()=>setFeature(true)}>Dựng 3D</Button>}
      {drawing && <Button size="sm" disabled={inUse.has(drawing.id)} title={inUse.has(drawing.id)?"Sketch đang được dùng để dựng khối":undefined} onClick={()=>{
        update({...doc,sketches:sketches.filter(s=>s!==drawing)});
        setSketch("");
      }}>Xóa Sketch</Button>}
      <Button size="sm" disabled={!history.past.length} onClick={() => update("undo")}>Hoàn tác</Button>
      <Button size="sm" disabled={!history.future.length} onClick={() => update("redo")}>Làm lại</Button>
      <Button size="sm" disabled={saving || built?.doc !== doc} onClick={download}>{saving ? "Đang lưu…" : "Lưu .mscad"}</Button>
    </div>
    {!saved && <div role="alert">Không tự lưu được. Hãy lưu tệp trước khi đóng.</div>}
    {!drawing && panel==="assembly" && <AssemblyTools key={(selected?.id??"")+revision} doc={doc} part={selected}
      save={(next,id)=>{update(next);select(id);setPanel(null);}} close={()=>setPanel(null)}/>}
    {selected && !drawing && !panel && <details className={styles.tree} key={selected.id}>
      <summary>Cây dựng hình · {selected.name} ({selected.features?.length??0})</summary>
      <div>
        <span>Origin · {selected.xyz.join(", ")} mm</span>
        {selected.shape && <button onClick={()=>edit(selected)}>Khối gốc · {selected.shape.kind}</button>}
        {selected.features?.map((f,i,list)=>{
          const n=list.slice(0,i+1).filter(x=>x.kind===f.kind).length;
          const label=f.kind[0].toUpperCase()+f.kind.slice(1)+String(n).padStart(3,"0");
          const dimension=f.kind==="pattern"?f.count+" lần · "+f.value+" mm":
            f.kind==="revolve"?f.value+"°":f.kind==="mirror"?["YZ","XZ","XY"][f.axis]:
            f.support==="through"?"Xuyên · "+Math.abs(list[0].value)+" mm":
            ["loft","sweep"].includes(f.kind)?"":(f.kind==="fillet"?"R":"")+f.value+" mm";
          return <section key={i}>
            {[f.sketch,f.second].map(ref=>{
              const s=sketches.find(item=>item.id===ref);
              return s && <button key={ref} onClick={()=>setSketch(s.id)}>{s.name}<small>{s.plane.label}</small></button>;
            })}
            <button onClick={()=>setFeature(i)}>{label}<small>{f.support==="end"?"Mặt cuối · ":""}{dimension}</small></button>
          </section>;
        })}
      </div>
    </details>}
    {feature!==false && <FeatureDialog parts={doc.parts} initial={typeof feature==="number"?feature:undefined} selected={selected} sketches={sketches} preferred={drawing?.id}
      full={doc.parts.length>=100} close={()=>setFeature(false)}
      save={(part,solid)=>{
        cache.current.set(solidRequest(part,sketches,doc.parts),solid);
        update({...doc,parts:doc.parts.some(p=>p.id===part.id)?doc.parts.map(p=>p.id===part.id?part:p):[...doc.parts,part]});
        select(part.id);setSketch("");
      }}/>}
    {editing && <PrimitiveDialog part={editing === "new" ? undefined : editing} close={() => edit(null)}
      savePart={part => {
        update({...doc,parts: editing === "new" ? [...doc.parts,part] : doc.parts.map(p => p.id === part.id ? part : p)});
        select(part.id);
      }} />}
    {drawing ? <SketchEditor key={drawing.id+revision} sketch={drawing} exit={()=>setSketch("")}
      save={next=>update({...doc,sketches:sketches.map(s=>s===drawing?next:s)})} /> :
      error ? <div className={styles.empty} role="alert">{error} <Button onClick={() => rebuild(n => n+1)}>Thử lại</Button></div> :
      !doc.parts.length && !sketches.some(s=>s.strokes.length) ? <div className={styles.empty}>{sketches.length ? sketches.map(s=>
        <Button key={s.id} onClick={()=>setSketch(s.id)}>{s.name} · {s.plane.label} · {s.strokes.length} nét</Button>) :
        "Chọn mặt phẳng và + Sketch để vẽ hoặc + Chi tiết để tạo khối."}</div> :
      built?.doc===doc && panel==="sheet" && selected ? <TechnicalSheet key={revision} doc={doc} items={built.items}
        save={sheet=>update({...doc,sheet})} close={()=>setPanel(null)}/> :
      built?.doc === doc ? <ModelPane path={path} hidden={hidden} project={built.items} decoded={decoded} thumbnail={thumbnail}
        sketches={showProfiles?doc.sketches:built.visible} onSketch={addSketch} /> :
      <div className={styles.empty}>Đang dựng {doc.parts.length} chi tiết…</div>}
  </section>;
}

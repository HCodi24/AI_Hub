import { useEffect, useRef, useState } from "react";
import { saveSpaceMode, spaceMode, type SpaceMode } from "@/lib/cad/spacesift";
import { Box, Folder, Plus, Redo2, Save, Settings, Trash2, Undo2 } from "lucide-react";
import { Dialog } from "@/components/dialog/dialog";
import { Spinner } from "@/components/spinner/spinner";
import { Button } from "@/components/button/button";
import { IconButton } from "@/components/icon-button/icon-button";
import { notify } from "@/components/toast/toast";
import { buildProject, buildWithRepair, deserialize, maxFile, pack, serialize, start, unpack,
  type History, type Part, type PartIssue, type Project, type Solid } from "@/lib/cad/mscad";
import { drawDrawing } from "./drawing-thumbnail";
import { SaveNameButton } from "./save-name-button";
import { cadAction, deleteCadDrawing } from "../preview/cad-session";
import { blankCadHistory, cadDeleted, drawingName, onCadDeleted, openCadFile, previewStoreFor, takeTab, thumbKey, updateCadFile } from "../preview/preview-file-store";
import { PrimitiveDialog } from "./primitive-dialog";
import { FeatureDialog } from "./feature-dialog";
import { AiCadPane } from "./ai-cad-pane";
import { LiveBuildToggle } from "./live-build";
import { AssemblyTools } from "./assembly-tools";
import { TechnicalSheet } from "./technical-sheet";
import { solidRequest } from "@/lib/cad/mscad";
import { ModelPane } from "../preview/model-pane";
import { GeometryCache, ProjectStream } from "@/lib/cad/geometry-cache";
import { SketchEditor } from "./sketch-editor";
import { planes } from "@/lib/cad/sketch";
import type { Sketch } from "@/lib/cad/mscad";
import styles from "./project-pane.module.css";

const prefix = "mscad:v1:";
export type BuiltPart = { part: Part; solid: Solid };
/** Preview tab that lists the drawings. Not a drawing itself. */
export const projectsPath = "mscad-projects:";

export function openProject(storeId: string | null, project: History, path: string = prefix + crypto.randomUUID()) {
  previewStoreFor(storeId).getState().openFile({ path, project, name: project.current.name + ".mscad" });
}

export async function openProjectFile(storeId: string | null, file: File) {
  if (file.size > maxFile) throw Error("Dự án vượt quá 64 MiB.");
  openProject(storeId, await unpack(file));
}

function drafts() {
  try { return Object.keys(localStorage).filter(k => k.startsWith(prefix) && !cadDeleted(k)).map(path => {
    try {
      const doc = deserialize(localStorage.getItem(path)!).current;
      const empty = !doc.parts.length && !doc.sketches?.length;
      localStorage.removeItem("mscad-thumb:" + path);
      return { path, empty, name: drawingName(doc),
        thumb: empty ? null : localStorage.getItem(thumbKey(path)) };
    }
    catch { return { path, empty: false, name: "Bản nháp không đọc được", thumb: null }; }
  }); } catch { return []; }
}

// Mounted only while its tab is active, so the list is read again on every visit.
export function ProjectList({ storeId }: { storeId: string | null }) {
  const [items,setItems] = useState(drafts);
  const [settingsOpen,setSettingsOpen] = useState(false);
  const [settingsError,setSettingsError] = useState(false);
  const [deleting,setDeleting] = useState<string>();
  const [error,setError] = useState("");
  // Pictures drawn here for drawings that were never opened, or whose model is not saved yet.
  // Missing: still waiting. Null: there is no model to draw.
  const [found,setFound] = useState<Record<string,{doc:Project;thumb:string;partial:boolean}|"failed"|null>>({});
  const drawn = useRef(new Set<string>());
  useEffect(()=>onCadDeleted(path=>{
    drawn.current.delete(path);
    setItems(list=>list.filter(item=>item.path!==path));
    setFound(all=>{const next={...all};delete next[path];return next;});
  }),[]);
  async function removeDrawing(path:string,name:string) {
    if(deleting || !confirm(`Xóa vĩnh viễn “${name}” khỏi MSCAD trên máy này?\nCác tab của bản vẽ sẽ đóng và bạn không thể mở lại từ chat. Các file đã xuất vẫn được giữ nguyên.`))return;
    setDeleting(path);
    setError("");
    try { await deleteCadDrawing(path); }
    catch(e) {
      const message=cadDeleted(path)?"Đã xóa phiên CAD nhưng chưa dọn hết dữ liệu trong trình duyệt.":"Chưa thể xác nhận xóa bản vẽ. Hãy thử lại.";
      setError(message + (e instanceof Error ? " " + e.message : ""));
    } finally { setDeleting(undefined); }
  }
  const picker = useRef<HTMLInputElement>(null);
  // A drawing opens in the list's own tab.
  const open = (project: History) => {
    openProject(storeId, project);
    takeTab(storeId, projectsPath);
  };
  useEffect(()=>{
    const job = new AbortController();
    void (async()=>{
      for (const { path, empty, thumb } of items) {
        if (thumb || drawn.current.has(path)) continue;
        try {
          const result = await drawDrawing(path, job.signal);
          if (job.signal.aborted) return;
          if (cadDeleted(path)) continue;
          drawn.current.add(path);
          setFound(all => ({ ...all, [path]: result ?? null }));
          if (!result) continue;
          // An unsaved proposal can still change, so only a saved drawing keeps its picture.
          if (!empty && !result.partial) localStorage.setItem(thumbKey(path), result.thumb);
        } catch {
          if (job.signal.aborted) return;
          setFound(all => ({ ...all, [path]: "failed" }));
        }
      }
    })();
    return () => job.abort();
  },[items]);
  return <section className={styles.gallery} aria-label="MSCAD">
    <header className={styles.top}>
      <h2>MSCAD</h2>
      <IconButton aria-label="Cài đặt MSCAD" aria-haspopup="dialog" onClick={()=>setSettingsOpen(true)}>
        <Settings size={18} />
      </IconButton>
      <div className={styles.galleryActions}>
        <Button onClick={() => picker.current?.click()}><Folder size={18} aria-hidden="true" />Mở .mscad</Button>
        <Button variant="primary" onClick={() => open(start({ name: "Thiết kế mới", parts: [] }))}>
          <Plus size={18} aria-hidden="true" />Tạo mô hình mới
        </Button>
      </div>
      <input ref={picker} hidden type="file" accept=".mscad" onChange={async e => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        try { await openProjectFile(storeId,file); takeTab(storeId,projectsPath); }
        catch (e) { setError(e instanceof Error ? e.message : "Không đọc được tệp .mscad."); }
      }} />
    </header>
    {settingsOpen && <Dialog title="Cài đặt MSCAD" iconClose className={styles.settings}
      close={()=>{setSettingsOpen(false);setSettingsError(false);}}>
      <label className={styles.spaceMode}>SpaceSift
        <select defaultValue={spaceMode()} onChange={e=>{
          try { saveSpaceMode(e.target.value as SpaceMode); setSettingsError(false); }
          catch { e.target.value=spaceMode(); setSettingsError(true); }
        }}>
          <option value="auto">Tự động khi vẽ từ ảnh</option>
          <option value="manual">Thủ công · ghi “dùng SpaceSift”</option>
          <option value="off">Tắt</option>
        </select>
      </label>
      {settingsError && <p role="alert">Không lưu được chế độ SpaceSift.</p>}
      <LiveBuildToggle/>
    </Dialog>}
    {items.length > 0 && <><p>Bản vẽ trên máy này ({items.length})</p>
      <ul className={styles.cards}>{items.map(({path,name:saved,empty,thumb}) => {
        const result = found[path];
        const drawing = typeof result === "object" ? result : null;
        const name = empty && drawing && saved === "Thiết kế mới" ? drawing.doc.parts[0].name : saved;
        const picture = thumb ?? drawing?.thumb;
        const loading = !picture && result === undefined;
        const note = drawing?.partial ? " · bản nháp chưa đủ chi tiết" : !picture && result === null ? " · không có model"
          : !picture && result === "failed" ? " · không tải được"
          : empty ? " · chưa lưu" : "";
        return <li key={path}>
        <button type="button" className={styles.card} disabled={deleting===path || (empty && loading)} onClick={() => {
          try {
            const project=deserialize(localStorage.getItem(path)!);
            // Read again on click. Another tab may have saved the drawing since the thumbnail was drawn.
            const galleryRestore=project.current.parts.length
              ? {doc:project.current,partial:false}
              : empty && drawing && blankCadHistory(project)?{doc:drawing.doc,partial:drawing.partial}:undefined;
            openCadFile(storeId,{path,project,galleryRestore,name:drawingName(galleryRestore?.doc??project.current)+".mscad"});
            takeTab(storeId,projectsPath);
          }
          catch { setError("Không thể phục hồi bản nháp."); }
        }}>
          {picture ? <img src={picture} alt="" />
            : loading ? <span className={styles.drawing}><Spinner /></span>
            : <Box size={32} aria-hidden="true" />}
          <span>{name}{note}</span>
        </button>
        <IconButton className={styles.deleteDrawing} aria-label={"Xóa " + name} disabled={!!deleting}
          onClick={() => void removeDrawing(path,name)}><Trash2 size={16} /></IconButton>
      </li>; })}</ul></>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

export function ProjectPane({ path, history, storeId, hidden, draft, waitingForEdit }: {
  waitingForEdit?:boolean;
  draft?:import("../preview/preview-file-store").CadDraft;
  path: string; history: History; storeId: string | null; hidden: boolean;
}) {
  const file=previewStoreFor(storeId).getState().files.find(f=>f.path===path);
  const ready=!!file?.sessionRevision;
  const [openError,setOpenError]=useState("");
  useEffect(()=>{
    if(ready)return;
    let active=true;
    setOpenError("");
    void cadAction(storeId,path,{op:"open"}).catch(e=>{if(active)setOpenError(String(e.message));});
    return ()=>{active=false;};
  },[storeId,path,ready,history]);
  const pending=file?.review?.incomplete?file.review:undefined;
  const doc = pending?.doc??history.current;
  const [planeIndex,setPlane] = useState(0);
  const [tools,setTools] = useState(()=>{try{return localStorage.getItem("mscad-tools")==="1";}catch{return false;}});
  const [shift,setShift] = useState("0");
  const [feature,setFeature] = useState<boolean|number>(false);
  const [ai,setAi] = useState<History>();
  const [preview,setPreview]=useState<ProjectStream>();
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
  const id=file?.selectedId;
  function select(selectedId:string){
    void cadAction(storeId,path,{op:"select",selected:selectedId},file).catch(e=>notify(String(e)));
  }
  const selected = doc.parts.find(p => p.id === id) ?? doc.parts[0];
  const [editing,edit] = useState<Part | "new" | null>(null);
  const [load,setLoad]=useState<{doc:Project;stream:ProjectStream;visible?:Sketch[]}>();
  const [built,setBuilt] = useState<{ doc: typeof doc; items: BuiltPart[]; issues:PartIssue[] }>();
  const issues=built?.doc===doc?built.issues:[];
  const [error,setError] = useState("");
  const complete=built?.doc===doc && !issues.length && !error;
  const [retry,rebuild] = useState(0);
  const repairJob=useRef<AbortController|null>(null);
  const editJob=useRef<AbortController|null>(null);
  useEffect(()=>()=>editJob.current?.abort(),[]);
  const cache = useRef(new Map<string,Solid>());
  const [decoded]=useState(()=>new GeometryCache());
  // ModelPane assigns the picture once the model is drawn: keep a small copy for the drawing list.
  const [thumbnail] = useState(() => {
    let canvas: HTMLCanvasElement | null = null;
    return {
      get current() { return canvas; },
      set current(next: HTMLCanvasElement | null) {
        canvas = next;
        try { if (next && !cadDeleted(path)) localStorage.setItem(thumbKey(path), next.toDataURL("image/webp", 0.8)); }
        catch { /* Storage full or unavailable: the card shows an icon. */ }
      },
    };
  });
  const [saved,setSaved] = useState(true);

  useEffect(() => {
    if(!ready || cadDeleted(path))return;
    try { localStorage.setItem(path,serialize(history)); setSaved(true); }
    catch { setSaved(false); }
  }, [history,path,ready]);

  useEffect(() => {
    if(!ready)return;
    const job = new AbortController();
    const stream=new ProjectStream(doc.parts.length);
    const used=new Set(doc.parts.flatMap(p=>p.features?.flatMap(f=>[f.sketch,f.second])??[]));
    setLoad({doc,stream,visible:doc.sketches?.filter(s=>!used.has(s.id))});
    setBuilt(undefined);
    async function build() {
      thumbnail.current = null;
      setError("");
      const result=await buildProject(doc,job.signal,cache.current,false,item=>stream.append(item));
      job.signal.throwIfAborted();
      cache.current = result.cache;
      setBuilt({doc,items:result.items,issues:result.issues});
    }
    void build().catch(e => { if (!job.signal.aborted) setError(String(e.message)); }).finally(()=>stream.finish());
    return () => {
      job.abort();
      repairJob.current?.abort();
    };
  }, [doc,retry,thumbnail,ready]);

  function update(next: History["current"]|"undo"|"redo",focus?:string,note?:string) {
    editJob.current?.abort();
    const job=new AbortController();
    editJob.current=job;
    async function commit(){
      if(typeof next==="string"){
        await cadAction(storeId,path,{op:next},file);
        resetEditor(n=>n+1);
        return;
      }
      // Editing a sketch can invalidate several existing parts at once.
      // Keep the last complete revision until the whole edit has been checked.
      if(!pending && next.parts.length && (next.parts!==doc.parts || next.sketches!==doc.sketches)){
        const result=await buildProject(next,job.signal,cache.current);
        job.signal.throwIfAborted();
        const failed=result.issues.find(i=>i.status==="failed");
        if(failed){
          const saved=await cadAction(storeId,path,{op:"stage",proposal:{
            doc:next,token:crypto.randomUUID(),request:"Chỉnh sửa thủ công",focus:failed.part.id,incomplete:true
          }},file);
          if(saved?.review?.incomplete)cache.current=result.cache;
          else notify("Không lưu được bản nháp. Kiểm tra phiên bản backend.");
          return;
        }
        cache.current=result.cache;
      }
      const saved=await cadAction(storeId,path,{op:"change",doc:next,
        selected:focus??next.parts.find(p=>p.id===selected?.id)?.id},file);
      if(saved && note)notify(note);
    }
    void commit().catch(e=>{if(!job.signal.aborted)notify(String(e));});
  }
  function finishSketch() {
    setSketch("");
    if(!drawing || complete)return;
    const part=doc.parts.find(p=>p.features?.some(f=>f.sketch===drawing.id));
    if(!part)return;
    // Wait until "Xong" so an intermediate open chain stays editable.
    // update() checks the session revision before committing the repaired copy.
    repairJob.current?.abort();
    const job=new AbortController();
    repairJob.current=job;
    void buildWithRepair(part,job.signal,doc).then(({repair,solid})=>{
      if(job.signal.aborted || !repair || repair.before!==drawing)return;
      const next=sketches.map(s=>s===drawing?repair.after:s);
      cache.current.set(solidRequest(part,next,doc.parts),solid);
      update({...doc,sketches:next},part.id,repair.summary);
    }).catch(e=>{if(!job.signal.aborted)notify(String(e.message));});
  }
  const [saving,setSaving] = useState(false);
  async function finishDraft(discard:boolean) {
    if(!pending || saving || (!discard && (!complete || !selected)))return;
    setSaving(true);
    try {
      if(discard)await cadAction(storeId,path,{op:"cancel"},file);
      else {
        const {token,request}=pending;
        const staged=await cadAction(storeId,path,{op:"stage",proposal:{token,request,doc,focus:selected!.id}},file);
        if(!staged)throw Error("Bản nháp đã thay đổi.");
        await cadAction(storeId,path,{op:"apply",token});
      }
      setSketch("");setPanel(null);resetEditor(n=>n+1);
    } catch(e){notify(String(e));}
    finally{setSaving(false);}
  }
  async function download(name: string) {
    if (saving || !complete || pending || built?.doc !== doc) return;
    setSaving(true);
    try {
      const canvas = thumbnail.current;
      const png = doc.parts.length && canvas ? await new Promise<Blob | null>(resolve => canvas.toBlob(resolve)) : null;
      const zip = await pack({...history,current:{...doc,name}},new Map(built.items.map(item => [item.part.id,item.solid])), png ?? undefined);
      const a = document.createElement("a");
      const url = URL.createObjectURL(zip);
      a.href = url;
      a.download = name + ".mscad";
      a.click();
      setTimeout(() => URL.revokeObjectURL(url),30000);
      // The chosen name becomes the drawing's name, on its tab and its card.
      if (name !== doc.name) {
        update({...doc,name});
        updateCadFile(storeId,path,{name:name+".mscad"});
      }
    } catch (e) { notify(String(e)); }
    finally { setSaving(false); }
  }
  const folders = [...new Set(doc.parts.map(p => p.folder))];
  const outline = selected && !drawing && !panel ? <details className={styles.outline} key={selected.id} open>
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
    </details> : null;
  const hasModel=doc.parts.length>0;
  if(!ready && openError)return <section className={styles.pane} hidden={hidden}>
    <div className={styles.empty} role="alert">{openError}</div>
  </section>;
  const aiPane=ready && (waitingForEdit || ai===history || draft) &&
    <AiCadPane key={draft?.token} onPreview={setPreview} path={path} storeId={storeId} history={history}
      selected={draft?.base?.parts.find(p=>p.id===id)??selected}
      draft={draft} waitingForEdit={waitingForEdit} cache={cache} applied={()=>setAi(undefined)}/>;
  const showing=aiPane ? preview : undefined;
  const toList = () => {
    previewStoreFor(storeId).getState().openFile({ path: projectsPath, name: "MSCAD" });
    takeTab(storeId,path);
  };
  const back = !drawing && <>
      <Button size="sm" aria-label="Về danh sách MSCAD" title="Về danh sách MSCAD" onClick={toList}><img src="/app/brand/mutis-logo.svg" width={18} height={18} alt="" /></Button>
  </>;
  const manual = <>
      {!drawing && <>
      <Button size="sm" onClick={()=>setPanel(panel==="assembly"?null:"assembly")}>Lắp ráp</Button>
      <Button size="sm" disabled={!selected || !complete || !!pending} onClick={()=>setPanel(panel==="sheet"?null:"sheet")}>Bản vẽ</Button>
      {storeId!==null && !aiPane && <Button size="sm" onClick={()=>setAi(history)}>AI CAD</Button>}
      {storeId!==null && !aiPane && <LiveBuildToggle/>}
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
  </>;
  // With a model on screen everything sits in the view's side panel, so no row is left above the view.
  const sheet=complete && !pending && panel==="sheet" && selected;
  const inPanel = !drawing && !sheet;
  const edits=pending??history;
  const common = <>
      <Button size="sm" title="Hoàn tác" aria-label="Hoàn tác" disabled={!edits.past?.length} onClick={() => update("undo")}>
        {inPanel ? <Undo2 size={17} aria-hidden="true" /> : "Hoàn tác"}
      </Button>
      <Button size="sm" title="Làm lại" aria-label="Làm lại" disabled={!edits.future?.length} onClick={() => update("redo")}>
        {inPanel ? <Redo2 size={17} aria-hidden="true" /> : "Làm lại"}
      </Button>
      <SaveNameButton small icon={inPanel && <Save size={16} aria-hidden="true" />} label={saving ? "Đang lưu…" : "Lưu .mscad"} disabled={saving || !complete || !!pending} save={name => void download(name)}
        initial={doc.name === "Thiết kế mới" ? doc.parts[0]?.name ?? "" : doc.name} />
  </>;
  const assembly = !drawing && panel==="assembly" && <AssemblyTools key={(selected?.id??"")+revision} doc={doc} part={selected}
    save={(next,id)=>{update(next,id);setPanel(null);}} close={()=>setPanel(null)}/>;
  const actions = <div className={styles.dock}>
    <div className={styles.history} role="group" aria-label="Lịch sử và lưu bản vẽ">{common}</div>
    {!hasModel ? <div className={styles.row}>{manual}</div> : <details open={tools} onToggle={e=>{
      const open=e.currentTarget.open;
      setTools(open);
      try{localStorage.setItem("mscad-tools",open?"1":"0");}catch{/* Storage unavailable. */}
    }}>
      <summary>Công cụ</summary>
      <div className={styles.row}>{manual}</div>
    </details>}
    {assembly}
  </div>;
  return <section className={`${styles.pane} ${styles.workspace}`} hidden={hidden}>
    {!inPanel && <div className={styles.row}>{back}{manual}{common}</div>}
    {!saved && <div role="alert">Không tự lưu được. Hãy lưu tệp trước khi đóng.</div>}
    {!inPanel && assembly}
    {error && !drawing && <div role="alert" className={styles.row}>{error} <Button onClick={()=>rebuild(n => n+1)}>Thử lại</Button></div>}
    {!drawing && !showing && (pending || issues.length>0) && <div className={styles.partial}>
      <div className={styles.row}>
        <strong role="status">Bản nháp · {built?.doc===doc?`Đã dựng ${built.items.length}/${doc.parts.length} chi tiết`:"Đang dựng…"}</strong>
        {issues.length>0 && <Button size="sm" onClick={()=>rebuild(n=>n+1)}>Thử lại</Button>}
        {pending && <>
          <Button size="sm" disabled={saving} onClick={()=>void finishDraft(true)}>Bỏ bản nháp</Button>
          <Button size="sm" disabled={saving || !complete || !selected} onClick={()=>void finishDraft(false)}>Áp dụng bản đã sửa</Button>
        </>}
      </div>
      {issues.length>0 && <>
        <p>Chưa thể xuất STEP hoặc lưu tệp .mscad. Chọn chi tiết để sửa.</p>
        <ul>{issues.map(({part,status,error})=><li key={part.id}>
          <button type="button" aria-pressed={selected?.id===part.id} onClick={()=>{select(part.id);setTools(true);}}>
            <strong>{status==="failed"?"Lỗi":"Đang chờ"} · {part.name}</strong> — {error.message}
          </button>
        </li>)}</ul>
      </>}
    </div>}
    {feature!==false && <FeatureDialog doc={doc} initial={typeof feature==="number"?feature:undefined} selected={selected} preferred={drawing?.id}
      full={doc.parts.length>=100} close={()=>setFeature(false)}
      save={(part,solid,repair)=>{
        const next=repair?sketches.map(s=>s===repair.before?repair.after:s):sketches;
        cache.current.set(solidRequest(part,next,doc.parts),solid);
        update({...doc,sketches:next,parts:doc.parts.some(p=>p.id===part.id)?doc.parts.map(p=>p.id===part.id?part:p):[...doc.parts,part]},part.id,repair?.summary);
        setSketch("");
      }}/>}
    {editing && <PrimitiveDialog part={editing === "new" ? undefined : editing} close={() => edit(null)}
      savePart={part => {
        update({...doc,parts: editing === "new" ? [...doc.parts,part] : doc.parts.map(p => p.id === part.id ? part : p)},part.id);
      }} />}
    {drawing ? <SketchEditor key={drawing.id+revision} sketch={drawing} exit={finishSketch}
      save={next=>update({...doc,sketches:sketches.map(s=>s===drawing?next:s)})} /> :
      built?.doc===doc && sheet ? <TechnicalSheet key={revision} doc={doc} items={built.items}
        save={sheet=>update({...doc,sheet})} close={()=>setPanel(null)}/> :
      <ModelPane path={path} hidden={hidden} project={showing??(ready && load?.doc===doc?load.stream:null)}
        projectName={drawingName(doc)} decoded={decoded} previewing={!!showing}
        exportBlocked={!!showing || !!pending || !complete || !hasModel}
        thumbnail={!showing && !pending && hasModel?thumbnail:undefined}
        sketches={showing?undefined:showProfiles?doc.sketches:load?.visible}
        onSketch={showing?undefined:addSketch} onBack={toList}
        actions={showing?undefined:actions} outline={showing?undefined:outline} />}
    {/* Under the view: nothing goes above its button row. */}
    {file?.miss && file.miss.history===history && <div role="status" className={styles.miss}>Bản vẽ {file.miss.text}</div>}
    {aiPane}
  </section>;
}

import { Input } from "@/components/input/input";
import { Dropdown } from "@/components/select/select";
import { Toolbar } from "@/components/surface/surface";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { saveSpaceMode, spaceMode, type SpaceMode } from "@/lib/cad/spacesift";
import { AlertCircle, ArrowLeft, Box, ChevronDown, Copy, FileText, FlipHorizontal2, Folder, Layers, MoreHorizontal, Pencil, Plus, Radius, Redo2, RotateCw, Save, Scissors, Settings, Slash, Spline, Square, Trash2, Undo2 } from "lucide-react";
import { AssemblyIcon } from "@/components/icons/assembly-icon";
import { SketchIcon } from "@/components/icons/sketch-icon";
import { SolidIcon } from "@/components/icons/solid-icon";
import { Dialog } from "@/components/dialog/dialog";
import { Spinner } from "@/components/spinner/spinner";
import { Button } from "@/components/button/button";
import { IconButton } from "@/components/icon-button/icon-button";
import { notify } from "@/components/toast/toast";
import { buildProject, buildWithRepair, canSaveFitDraft, deserialize, maxFile, pack, serialize, start, unpack,
  type Feature, type History, type Part, type PartIssue, type Project, type Solid } from "@/lib/cad/mscad";
import { drawDrawing } from "./drawing-thumbnail";
import { SaveNameButton } from "./save-name-button";
import { cadAction, compileCad, deleteCadDrawing } from "../preview/cad/cad-session";
import { blankCadHistory, cadDeleted, drawingName, onCadDeleted, openCadFile, previewStoreFor, takeTab, thumbKey, updateCadFile } from "../preview/preview-file-store";
import { PrimitiveDialog } from "./primitive-dialog";
import { FeatureDialog } from "./feature-dialog";
import { AiCadPane } from "./ai-cad-pane";
import { LiveBuildToggle } from "./live-build";
import { AssemblyTools } from "./assembly-tools";
import { TechnicalSheet } from "./technical-sheet";
import { sideCutCandidate, solidRequest } from "@/lib/cad/mscad";
import { ModelPane } from "../preview/cad/model-pane";
import { GeometryCache, ProjectStream } from "@/lib/cad/geometry-cache";
import { DimensionMismatch, formatMeasurement, measureGeometry } from "@/lib/cad/cad-program";
import { SketchEditor } from "./sketch-editor";
import { planes } from "@/lib/cad/sketch";
import type { Sketch } from "@/lib/cad/mscad";
import styles from "./project-pane.module.css";

const prefix = "mscad:v1:";
const shapeNames = { box: "Hộp", cylinder: "Trụ", cone: "Nón", sphere: "Cầu" } as const;
const featureMeta: Record<Feature["kind"], { name: string; tone: "add" | "cut" | "finish" | "transform"; icon: ReactNode }> = {
  extrude: { name: "Đùn khối", tone: "add", icon: <Box size={13} aria-hidden="true" /> },
  fuse: { name: "Cộng khối", tone: "add", icon: <Plus size={13} aria-hidden="true" /> },
  revolve: { name: "Xoay khối", tone: "add", icon: <RotateCw size={13} aria-hidden="true" /> },
  loft: { name: "Nối tiết diện", tone: "add", icon: <Layers size={13} aria-hidden="true" /> },
  sweep: { name: "Quét đường dẫn", tone: "add", icon: <Spline size={13} aria-hidden="true" /> },
  curvedrod: { name: "Thanh cong", tone: "add", icon: <Spline size={13} aria-hidden="true" /> },
  cut: { name: "Cắt đùn", tone: "cut", icon: <Scissors size={13} aria-hidden="true" /> },
  common: { name: "Giữ phần giao", tone: "cut", icon: <Layers size={13} aria-hidden="true" /> },
  shell: { name: "Tạo vỏ", tone: "cut", icon: <Square size={13} aria-hidden="true" /> },
  fillet: { name: "Bo cạnh", tone: "finish", icon: <Radius size={13} aria-hidden="true" /> },
  chamfer: { name: "Vát cạnh", tone: "finish", icon: <Slash size={13} aria-hidden="true" /> },
  pattern: { name: "Nhân bản", tone: "transform", icon: <Copy size={13} aria-hidden="true" /> },
  mirror: { name: "Đối xứng", tone: "transform", icon: <FlipHorizontal2 size={13} aria-hidden="true" /> },
};
function shapeSummary(shape: NonNullable<Part["shape"]>) {
  if (shape.kind === "box") return `${shape.length}×${shape.width}×${shape.height} mm`;
  if (shape.kind === "sphere") return `R${shape.radius} mm`;
  return `R${shape.radius} · ${shape.height} mm`;
}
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
      <Input ref={picker} hidden type="file" accept=".mscad" onChange={async e => {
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
        <Dropdown defaultValue={spaceMode()} onChange={e=>{
          try { saveSpaceMode(e.target.value as SpaceMode); setSettingsError(false); }
          catch { e.target.value=spaceMode(); setSettingsError(true); }
        }}>
          <option value="auto">Tự động khi vẽ từ ảnh</option>
          <option value="manual">Thủ công · ghi “dùng SpaceSift”</option>
          <option value="off">Tắt</option>
        </Dropdown>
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
        <Button variant="plain" type="button" className={styles.card} disabled={deleting===path || (empty && loading)} onClick={() => {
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
        </Button>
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
  const savedDoc=history.current;
  const doc = pending?.doc??savedDoc;
  const [planeIndex,setPlane] = useState(0);
  const [menu,setMenu] = useState<"Sketch"|"Tạo khối"|"Thêm công cụ"|"Khung tên"|"Mặt cắt"|null>(null);
  const toolbar=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    if(!menu)return;
    if(hidden || !toolbar.current){setMenu(null);return;}
    function dismiss(event:Event){
      if(!toolbar.current?.contains(event.target as Node))setMenu(null);
    }
    document.addEventListener("pointerdown",dismiss,true);
    document.addEventListener("focusin",dismiss);
    return ()=>{
      document.removeEventListener("pointerdown",dismiss,true);
      document.removeEventListener("focusin",dismiss);
    };
  },[menu,hidden]);
  const [shift,setShift] = useState("0");
  const [feature,setFeature] = useState<boolean|{part:Part;step:number}>(false);
  const [parameterEditor,setParameterEditor] = useState<History>();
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
  const [focusIssue,setFocusIssue]=useState<{id:string}>();
  const [built,setBuilt] = useState<{ doc: typeof doc; items: BuiltPart[]; issues:PartIssue[]; warnings:string[]; mismatch?:DimensionMismatch }>();
  const mismatch=built?.doc===doc?built.mismatch:undefined;
  const [kept,setKept]=useState<Project>();
  const compact=!!mismatch && kept===doc;
  const correction=doc.bindings?.length?undefined:mismatch?.correction;
  const issues=built?.doc===doc?built.issues:[];
  const selectedIssue=issues.find(i=>i.part===selected);
  const fixedCut=pending && selectedIssue && sideCutCandidate(doc,selectedIssue);
  const [error,setError] = useState("");
  const complete=built?.doc===doc && !issues.length && !error;
  const fitDraft=!error && built?.doc===doc && built.items.length===doc.parts.length && canSaveFitDraft(issues);
  const [retry,rebuild] = useState(0);
  const repairJob=useRef<AbortController|null>(null);
  const editJob=useRef<AbortController|null>(null);
  useEffect(()=>()=>editJob.current?.abort(),[]);
  const cache = useRef(new Map<string,Solid>());
  const lastGood=useRef<{doc:Project;items:BuiltPart[]}|null>(null);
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
      const checkAssembly=pending || doc.assemblyDraft || doc.parts.some(p=>p.fits?.length);
      const result=await buildProject(doc,job.signal,cache.current,false,item=>stream.append(item),undefined,checkAssembly?"check":undefined);
      job.signal.throwIfAborted();
      const failure=result.issues.find(i=>i.status==="failed" && i.error.diagnostic?.step)??result.issues.find(i=>i.status==="failed");
      stream.missingRegions=result.issues.flatMap(({assembly})=>
        (assembly?.fitErrors??(assembly?.fit?[assembly.fit]:[])).flatMap(f=>f.missingRegions??[]));
      if(failure && !failure.assembly && !result.items.some(i=>i.part.id===failure.part.id)){
        stream.fallback=result.preview;
        if(!stream.fallback && pending && lastGood.current?.doc===savedDoc){
          const prior=lastGood.current.items.find(i=>i.part.id===failure.part.id);
          if(prior)stream.fallback={...prior,part:{...prior.part,name:prior.part.name+" · Bản đã lưu",color:"#d89232"}};
        }
        if(stream.fallback)stream.append(stream.fallback);
      }else if(!pending && !result.issues.length)lastGood.current={doc,items:result.items};
      cache.current = result.cache;
      let mismatch:DimensionMismatch|undefined;
      const required=doc.dimensionTarget && ["user","measured"].includes(doc.dimensionTarget.source)?doc.dimensionTarget:undefined;
      const size=pending?.expected??required?.size,scope=pending?.expected?pending.expectedPart:required?.part??undefined;
      if(size && !result.issues.length){
        try {
          const measurement=await measureGeometry(result.items,job.signal,size,scope,doc);
          job.signal.throwIfAborted();
          formatMeasurement(result.items,measurement,size,scope);
        } catch(e) {
          if(!(e instanceof DimensionMismatch))throw e;
          mismatch=e;
          setError(e.message);
        }
      }
      setBuilt({doc,items:result.items,issues:result.issues,warnings:result.warnings,mismatch});
    }
    void build().catch(e => { if (!job.signal.aborted) setError(String(e.message)); }).finally(()=>stream.finish());
    return () => {
      job.abort();
      repairJob.current?.abort();
    };
  }, [doc,retry,thumbnail,ready,pending,savedDoc]);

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
      const mate=next.parts.findIndex(p=>p.id===focus && p.mount && p.mount!==doc.parts.find(q=>q.id===focus)?.mount);
      if(mate>=0 || (!pending && next.parts.length && (next.parts!==doc.parts || next.sketches!==doc.sketches))){
        const checkFits=!pending && (next.assemblyDraft || next.parts.some(p=>p.fits?.length));
        const result=await buildProject(next,job.signal,cache.current,false,undefined,pending?mate:undefined,checkFits?"check":undefined);
        job.signal.throwIfAborted();
        const rejected=result.issues.find(i=>i.part.id===focus);
        if(mate>=0 && rejected)throw rejected.error;
        const failed=result.issues.find(i=>i.status==="failed");
        if(failed){
          const saved=await cadAction(storeId,path,{op:"stage",proposal:{
            doc:next,token:crypto.randomUUID(),request:"Chỉnh sửa thủ công",focus:failed.part.id,incomplete:true
          }},file);
          if(saved?.review?.incomplete)cache.current=result.cache;
          else notify("Không lưu được bản nháp. Kiểm tra phiên bản backend.");
          return;
        }
        if(!pending)cache.current=result.cache;
      }
      const saved=await cadAction(storeId,path,{op:"change",doc:next,
        selected:focus??next.parts.find(p=>p.id===selected?.id)?.id},file);
      if(saved && note)notify(note);
    }
    return commit().catch(e=>{if(!job.signal.aborted)notify(String(e));});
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
      if(!part.mount)cache.current.set(solidRequest(part,next),solid);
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
        await cadAction(storeId,path,{op:"apply",token:pending.token,finish:true},file);
      }
      setSketch("");setPanel(null);resetEditor(n=>n+1);
    } catch(e){notify(String(e));}
    finally{setSaving(false);}
  }
  async function download(name: string) {
    if (saving || (!fitDraft && (!complete || pending)) || built?.doc !== doc) return;
    setSaving(true);
    try {
      const canvas = fitDraft ? null : thumbnail.current;
      const png = doc.parts.length && canvas ? await new Promise<Blob | null>(resolve => canvas.toBlob(resolve)) : null;
      const snapshot=fitDraft?start({...doc,name,assemblyDraft:true}):{...history,current:{...doc,name}};
      const zip = await pack(snapshot,new Map(built.items.map(item => [item.part.id,item.solid])), png ?? undefined);
      const a = document.createElement("a");
      const url = URL.createObjectURL(zip);
      a.href = url;
      a.download = name + (fitDraft ? "-nhap.mscad" : ".mscad");
      a.click();
      setTimeout(() => URL.revokeObjectURL(url),30000);
      // The chosen name becomes the drawing's name, on its tab and its card.
      if (!fitDraft && name !== doc.name) {
        update({...doc,name});
        updateCadFile(storeId,path,{name:name+".mscad"});
      }
    } catch (e) { notify(String(e)); }
    finally { setSaving(false); }
  }
  const folders = [...new Set(doc.parts.map(p => p.folder))];
  function outline(partId:string) {
    const part=doc.parts.find(p=>p.id===partId);
    if(!part)return null;
    const failedStep=issues.find(issue=>issue.part.id===partId)?.error.diagnostic?.step;
    return <div className={styles.outlineBody} data-history={partId}>
        <div className={styles.outlineOrigin}>
          <span>Gốc tọa độ</span>
          <code>{part.xyz.join(", ")} mm</code>
        </div>
        {part.shape && <section className={styles.outlineStep}>
          <Button variant="plain" type="button" className={styles.outlineFeature} onClick={()=>edit(part)}
            title={`Khối gốc · ${shapeNames[part.shape.kind]} · ${shapeSummary(part.shape)}`}>
            <span className={styles.outlineIndex}>00</span>
            <span className={styles.outlineIcon} data-tone="add"><Box size={13} aria-hidden="true" /></span>
            <span className={styles.outlineName}>Khối gốc · {shapeNames[part.shape.kind]}</span>
            <small className={styles.outlineMeta}>{shapeSummary(part.shape)}</small>
          </Button>
        </section>}
        {part.features?.map((f,i,list)=>{
          const n=list.slice(0,i+1).filter(x=>x.kind===f.kind).length;
          const meta=featureMeta[f.kind];
          const label=`${meta.name} ${String(n).padStart(2,"0")}`;
          const dimension=f.kind==="pattern"?`${f.count}× · ${f.value} mm`:
            f.kind==="revolve"?`${f.value}°`:f.kind==="mirror"?["YZ","XZ","XY"][f.axis]:
            f.support==="through"?`Xuyên · ${Math.abs(list[0].value)} mm`:
            ["loft","sweep","curvedrod"].includes(f.kind)?"":`${f.kind==="fillet"?"R":""}${f.value} mm`;
          const detail=(f.support==="end"?"Mặt cuối · ":"")+dimension;
          const failed=failedStep===i+1;
          const childSketches=[f.sketch,f.second]
            .map(ref=>sketches.find(item=>item.id===ref))
            .filter((item): item is Sketch => Boolean(item));
          const stepTitle=[`Bước ${i+1}`, label, detail, f.suppressed?"tạm ẩn":"", failed?"lỗi":""].filter(Boolean).join(" · ");
          return <section key={i} className={styles.outlineStep} data-failed={failed || undefined} data-suppressed={f.suppressed || undefined}>
            <Button variant="plain" type="button" className={styles.outlineFeature} onClick={()=>setFeature({part,step:i})} title={stepTitle}>
              <span className={styles.outlineIndex}>{String(i+1).padStart(2,"0")}</span>
              <span className={styles.outlineIcon} data-tone={meta.tone}>
                {failed ? <AlertCircle size={13} aria-hidden="true" /> : meta.icon}
              </span>
              <span className={styles.outlineName}>{label}</span>
              {failed ? <span className={styles.outlineFailTag}>Lỗi</span> :
                f.suppressed ? <span className={styles.outlineMutedTag}>Tạm ẩn</span> :
                detail && <small className={styles.outlineMeta}>{detail}</small>}
            </Button>
            {childSketches.length>0 && <div className={styles.outlineChildren}>
              {childSketches.map(s=>(
                <Button variant="plain" type="button" key={s.id} className={styles.outlineSketch} onClick={()=>setSketch(s.id)}
                  title={`Mở Sketch: ${s.name} (${s.plane.label})`}>
                  <Pencil size={11} aria-hidden="true" />
                  <span className={styles.outlineSketchName}>{s.name}</span>
                  <span className={styles.outlinePlane}>{s.plane.label}</span>
                </Button>
              ))}
            </div>}
          </section>;
        })}
    </div>;
  }
  const hasModel=doc.parts.length>0;
  if(!ready && openError)return <section className={styles.pane} hidden={hidden}>
    <div className={styles.empty} role="alert">{openError}</div>
  </section>;
  const aiPane=ready && (waitingForEdit || parameterEditor===history || draft) &&
    <AiCadPane key={draft?.token} onPreview={setPreview} path={path} storeId={storeId} history={history}
      selected={draft?.base?.parts.find(p=>p.id===id)??selected}
      draft={draft} waitingForEdit={waitingForEdit} cache={cache} applied={()=>setParameterEditor(undefined)}/>;
  const showing=aiPane ? preview : undefined;
  const toList = () => {
    previewStoreFor(storeId).getState().openFile({ path: projectsPath, name: "MSCAD" });
    takeTab(storeId,path);
  };
  const extra=storeId!==null && !aiPane;
  const commands = <>
      <Button size="sm" aria-label="Lắp ráp" aria-pressed={panel==="assembly"} onClick={()=>setPanel(panel==="assembly"?null:"assembly")}><AssemblyIcon size={16} aria-hidden="true"/>Lắp ráp</Button>
  </>;
  const sketchTools = <>
      <Dropdown aria-label="Mặt phẳng" value={planeIndex} onChange={e=>setPlane(Number(e.target.value))}>
        {planes.map((p,i)=><option key={p.label} value={i}>{p.label}</option>)}
      </Dropdown>
      <label title="Dịch mặt phẳng theo trục tọa độ còn lại">Dời <Input className={styles.offset} type="number" value={shift}
        onChange={e=>setShift(e.target.value)} step="any" aria-label="Dời mặt phẳng (mm)" /> mm</label>
      <Button size="sm" onClick={()=>{
        if(!shift || !Number.isFinite(+shift) || Math.abs(+shift)>1e7) return notify("Kiểm tra khoảng dời mặt phẳng.");
        const plane=planes[planeIndex];
        const origin:[number,number,number]=[0,0,0];
        origin[2-planeIndex]=+shift;
        addSketch({plane:{...plane,origin,label:plane.label+(+shift?" · "+shift+" mm":"")}});
      }}>+ Sketch</Button>
      {inUse.size>0 && <Button size="sm" onClick={()=>toggleProfiles(!showProfiles)}>{showProfiles?"Ẩn biên":"Hiện biên"}</Button>}
      {sketches.length>0 && <Dropdown aria-label="Mở Sketch" value="" onChange={e=>{setMenu(null);setSketch(e.target.value);}}>
        <option value="">Sửa Sketch ({sketches.length})</option>
        {sketches.map(s=><option key={s.id} value={s.id}>{s.name} · {s.plane.label}</option>)}
      </Dropdown>}
  </>;
  const buildTool=(selected || sketches.length>0) && <Button size="sm" onClick={()=>setFeature(true)}>Dựng 3D</Button>;
  const solidTools = <>
      <Button size="sm" onClick={() => edit("new")} disabled={doc.parts.length >= 100}>+ Chi tiết</Button>
      {buildTool}
      {selected && <>
        <Dropdown aria-label="Chi tiết" value={selected.id} onChange={e => select(e.target.value)}>
          {folders.map(folder => <optgroup key={folder} label={folder || "Chưa phân nhóm"}>
            {doc.parts.filter(p => p.folder === folder).map(p =>
              <option key={p.id} value={p.id}>{p.name} · {doc.parts.indexOf(p)+1}</option>)}
          </optgroup>)}
        </Dropdown>
        {selected.shape && <Button size="sm" onClick={() => edit(selected)}>Sửa khối gốc</Button>}
        <Button size="sm" variant="danger" disabled={doc.parts.some(p=>p.mount?.parent===selected.id)} onClick={() => update({...doc,parts: doc.parts.filter(p => p !== selected)})}>Xóa chi tiết</Button>
      </>}
  </>;
  const sketchActions = drawing && <>
      {buildTool}
      <Button size="sm" disabled={inUse.has(drawing.id)} title={inUse.has(drawing.id)?"Sketch đang được dùng để dựng khối":undefined} onClick={()=>{
        update({...doc,sketches:sketches.filter(s=>s!==drawing)});
        setSketch("");
      }}>Xóa Sketch</Button>
  </>;
  const sheet=complete && !pending && panel==="sheet" && selected;
  const edits=pending??history;
  const common = <>
      <Button size="sm" title="Hoàn tác" aria-label="Hoàn tác" disabled={!edits.past?.length} onClick={() => update("undo")}>
        {drawing ? "Hoàn tác" : <Undo2 size={17} aria-hidden="true" />}
      </Button>
      <Button size="sm" title="Làm lại" aria-label="Làm lại" disabled={!edits.future?.length} onClick={() => update("redo")}>
        {drawing ? "Làm lại" : <Redo2 size={17} aria-hidden="true" />}
      </Button>
      <SaveNameButton small icon={!drawing && <Save size={16} aria-hidden="true" />} label={saving ? "Đang lưu…" : fitDraft ? "Lưu nháp .mscad" : "Lưu .mscad"} disabled={saving || (!fitDraft && (!complete || !!pending))} save={name => void download(name)}
        initial={doc.name === "Thiết kế mới" ? doc.parts[0]?.name ?? "" : doc.name} />
  </>;
  const assembly = !drawing && panel==="assembly" && <AssemblyTools key={(selected?.id??"")+revision} doc={doc} part={selected}
    save={(next,id)=>{update(next,id);setPanel(null);}} close={()=>setPanel(null)}/>;
  function dropdown(label:NonNullable<typeof menu>, icon:ReactNode, contents:ReactNode){
    const more=label==="Thêm công cụ";
    return <div className={more ? styles.more : styles.group}>
      <Button size="sm" variant="ghost" aria-label={label} title={label} aria-expanded={menu===label}
        onClick={()=>setMenu(menu===label?null:label)}>
        {icon}{!more && <><span>{label}</span><ChevronDown size={14}/></>}
      </Button>
      {menu===label && <div role="group" aria-label={label} className={styles.dropdown}>{contents}</div>}
    </div>;
  }
  function commandBar(children:ReactNode){
    return <Toolbar className={styles.toolbar} ref={toolbar} role="group" aria-label="Công cụ MSCAD" data-sheet={!!sheet || undefined}
        onKeyDown={e=>{
          if(e.key!=="Escape" || !menu)return;
          e.stopPropagation();
          toolbar.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus();
          setMenu(null);
        }}
        onClick={e=>{
          if((e.target as Element).closest("button:not([aria-expanded])"))setMenu(null);
        }}>
        {sheet && historyTools}
        {children}
      </Toolbar>;
  }
  const historyTools=<div className={styles.history} role="group" aria-label="Lịch sử và lưu bản vẽ">{common}</div>;
  const cadTools=ready && !showing && commandBar(<>
        {dropdown("Sketch",<SketchIcon size={16} aria-hidden="true"/>,sketchTools)}
        {dropdown("Tạo khối",<SolidIcon size={16} aria-hidden="true"/>,solidTools)}
        <div className={styles.direct}>{commands}</div>
        {dropdown("Thêm công cụ",<MoreHorizontal size={18}/>,<>
          <div className={styles.compact}>{commands}</div>
          <Button size="sm" disabled={!selected || !complete || !!pending} onClick={()=>setPanel("sheet")}>Bản vẽ</Button>
          {extra && Object.keys(doc.parameters??{}).length>0 &&
            <Button size="sm" onClick={()=>setParameterEditor(history)}>Tham số dự án</Button>}
          {extra && <LiveBuildToggle/>}
        </>)}
      </>);
  return <section className={`${styles.pane} ${styles.workspace}`} hidden={hidden}>
    {!saved && <div role="alert">Không tự lưu được. Hãy lưu tệp trước khi đóng.</div>}
    {!showing && assembly}
    {error && !drawing && !compact && <div role="alert" className={styles.row}>{error} {!mismatch && <Button onClick={()=>rebuild(n => n+1)}>Thử lại</Button>}</div>}
    {!drawing && !showing && (pending || issues.length>0) && <div className={styles.partial}>
      <div className={styles.row}>
        <strong role="status">Bản nháp · {built?.doc===doc?`Đã dựng ${built.items.length}/${doc.parts.length} chi tiết`:"Đang dựng…"}
          {mismatch && " · Chưa đạt kích thước"}
          {issues.some(i=>i.assembly) && " · Chưa đạt lắp ráp"}
        </strong>
        {issues.length>0 && <Button size="sm" onClick={()=>rebuild(n=>n+1)}>Thử lại</Button>}
        {fixedCut && <Button size="sm" title="Giữ nguyên Sketch và chiều sâu, bỏ liên kết mặt cuối trong bản nháp"
          onClick={()=>update(fixedCut,selected.id,"Đã đổi sang mặt phẳng cố định trong bản nháp. Kiểm tra khe trước khi áp dụng.")}>
          Thử cắt trên mặt phẳng cố định
        </Button>}
        {pending && <>
          {mismatch && <Button size="sm" onClick={()=>{
            setKept(compact?undefined:doc);
            if(!compact){
              const part=mismatch.details.find(d=>d.part.id===selected?.id && d.axes)?.part??mismatch.details.find(d=>d.axes)?.part;
              if(part){select(part.id);setFocusIssue({id:part.id});}
              setPanel("assembly");
            }else setPanel(null);
          }}>{compact?"Xem sai lệch":"Giữ nháp và chỉnh sửa"}</Button>}
          {!compact && correction && <Button size="sm" disabled={saving} onClick={()=>{
            const parts=doc.parts.map(p=>p.id===correction.part.id?correction.part:p);
            update({...doc,parts},correction.part.id,"Đã sửa bản nháp. Kiểm tra hình dạng trước khi áp dụng.");
          }}>{correction.label}</Button>}
          <Button size="sm" disabled={saving} onClick={()=>void finishDraft(true)}>Bỏ bản nháp</Button>
          <Button size="sm" disabled={saving || !complete || !selected} onClick={()=>void finishDraft(false)}>Áp dụng bản đã sửa</Button>
        </>}
      </div>
      {!compact && !!mismatch?.details.length && <ul>{mismatch.details.map(({part,axes,gap})=><li key={part.id}>
        <Button variant="plain" type="button" aria-pressed={focusIssue?.id===part.id} onClick={()=>{select(part.id);setPanel(null);setFocusIssue({id:part.id});}}>
          <strong>{part.name}</strong>{axes && " · Biên "+axes}
          {gap>0.05 && " · Cách chi tiết gần nhất ít nhất "+(Math.floor(gap*100)/100)+" mm"}
        </Button>
      </li>)}</ul>}
      {issues.length>0 && <>
        <p>{fitDraft?"Có thể lưu nháp .mscad. Cần xử lý lỗi lắp ráp trước khi xuất STEP.":"Chưa thể xuất STEP hoặc lưu tệp .mscad. Chọn chi tiết để sửa."}</p>
        <ul>{issues.map(({part,status,error})=><li key={part.id}>
          <Button variant="plain" type="button" aria-pressed={selected?.id===part.id} onClick={()=>{select(part.id);setPanel(null);setFocusIssue({id:part.id});}}>
            <strong>{status==="failed"?"Lỗi":"Đang chờ"} · {part.name}</strong> — {error.message}
            {load?.doc===doc && load.stream.fallback?.part.id===part.id && <strong> · {load.stream.fallback.step===undefined?"Đang xem bản đã lưu":"Chỉ xem đến bước "+load.stream.fallback.step}</strong>}
          </Button>
          {selected?.id===part.id && !built?.items.some(item=>item.part.id===part.id) && outline(part.id)}
        </li>)}</ul>
      </>}
    </div>}
    {feature!==false && <FeatureDialog doc={doc} initial={feature===true?undefined:feature.step} selected={feature===true?selected:feature.part} preferred={drawing?.id}
      full={doc.parts.length>=100} close={()=>setFeature(false)}
      save={(part,solid,repair)=>{
        const next=repair?sketches.map(s=>s===repair.before?repair.after:s):sketches;
        if(!part.mount)cache.current.set(solidRequest(part,next),solid);
        update({...doc,sketches:next,parts:doc.parts.some(p=>p.id===part.id)?doc.parts.map(p=>p.id===part.id?part:p):[...doc.parts,part]},part.id,repair?.summary);
        setSketch("");
      }}/>}
    {editing && <PrimitiveDialog part={editing === "new" ? undefined : editing} close={() => edit(null)}
      savePart={part => {
        update({...doc,parts: editing === "new" ? [...doc.parts,part] : doc.parts.map(p => p.id === part.id ? part : p)},part.id);
      }} />}
    {drawing ? <SketchEditor key={drawing.id+revision} sketch={drawing} exit={finishSketch} actions={<>{common}{sketchActions}</>}
      save={next=>update({...doc,sketches:sketches.map(s=>s===drawing?next:s)})} /> :
      built?.doc===doc && sheet ? <TechnicalSheet key={revision} doc={doc} items={built.items}
        save={sheet=>update({...doc,sheet})}
        renderToolbar={(title,section,output)=>commandBar(<>
          <Button size="sm" variant="ghost" aria-label="Về 3D" title="Về 3D" onClick={()=>setPanel(null)}><ArrowLeft size={16}/><span>Về 3D</span></Button>
          {dropdown("Khung tên",<FileText size={16}/>,title)}
          {dropdown("Mặt cắt",<Scissors size={16}/>,section)}
          <div className={styles.sheetOutput}>{output}</div>
        </>)}/> :
      <ModelPane path={path} hidden={hidden} project={showing??(ready && load?.doc===doc?load.stream:null)}
        cadTools={cadTools} historyTools={cadTools && historyTools}
        projectName={drawingName(doc)} decoded={decoded} previewing={!!showing}
        groupControls={doc.groups?.length && ready && !pending && !showing && !file?.review && built?.doc===doc ? {
          groups:doc.groups,
          apply:async groupEdit=>{
            const next=await compileCad(storeId,file,{op:"program",groupEdit});
            if(previewStoreFor(storeId).getState().files.find(f=>f.path===path)?.sessionRevision!==file?.sessionRevision)
              throw Error("Bản vẽ đã thay đổi. Hãy chọn lại cụm.");
            await update(next.doc,next.part.id);
          }
        }:undefined}
        exportBlocked={!!showing || !!pending || !complete || !hasModel}
        thumbnail={!showing && !pending && hasModel?thumbnail:undefined}
        sketches={showing?undefined:showProfiles?doc.sketches:load?.visible}
        focusIssue={focusIssue} onSketch={showing || issues.length?undefined:addSketch} onBack={toList}
        outline={showing?undefined:outline}
        onPartSelect={showing?undefined:partId=>{if(id!==partId)select(partId);}}
        warnings={!showing && built?.doc===doc && built.warnings.length>0?built.warnings:undefined} />}
    {file?.miss && file.miss.history===history && <div role="status" className={styles.miss}>Bản vẽ {file.miss.text}</div>}
    {aiPane}
  </section>;
}

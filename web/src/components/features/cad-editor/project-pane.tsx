import { Input } from "@/components/input/input";
import { Dropdown } from "@/components/select/select";
import { Toolbar } from "@/components/surface/surface";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowLeft, ChevronDown, FileText, MoreHorizontal, Redo2, Save, Scissors, Undo2 } from "lucide-react";
import { AssemblyIcon } from "@/components/icons/assembly-icon";
import { SketchIcon } from "@/components/icons/sketch-icon";
import { SolidIcon } from "@/components/icons/solid-icon";
import { Button } from "@/components/button/button";
import { notify } from "@/components/toast/toast";
import {
  buildProject, buildWithRepair, canSaveFitDraft, pack, serialize, sideCutCandidate, solidRequest, start,
  type History, type Part, type PartIssue, type Project, type Sketch, type Solid,
} from "@/lib/cad/mscad";
import { SaveNameButton } from "./save-name-button";
import { SplitColorsButton } from "./split-colors-button";
import { cadAction, compileCad } from "../preview/cad/cad-session";
import { cadDeleted, drawingName, previewStoreFor, takeTab, thumbKey, updateCadFile } from "../preview/preview-file-store";
import { PrimitiveDialog } from "./primitive-dialog";
import { FeatureDialog } from "./feature-dialog";
import { AiCadPane } from "./ai-cad-pane";
import { MscadSettings } from "./mscad-settings";
import { AssemblyTools } from "./assembly-tools";
import { TechnicalSheet } from "./technical-sheet";
import { ModelPane } from "../preview/cad/model-pane";
import { GeometryCache, ProjectStream } from "@/lib/cad/geometry-cache";
import { DimensionMismatch, formatMeasurement, measureGeometry } from "@/lib/cad/cad-program";
import { SketchEditor } from "./sketch-editor";
import { planes } from "@/lib/cad/sketch";
import { PartOutline } from "./part-outline";
import { ProjectDraftBanner } from "./project-draft-banner";
import { openProject, openProjectFile, ProjectList, projectsPath } from "./project-list";
import styles from "./project-pane.module.css";

export type BuiltPart = { part: Part; solid: Solid };
export { openProject, openProjectFile, ProjectList, projectsPath };

export function ProjectPane({ path, history, storeId, hidden, draft, waitingForEdit }: {
  waitingForEdit?: boolean;
  draft?: import("../preview/preview-file-store").CadDraft;
  path: string; history: History; storeId: string | null; hidden: boolean;
}) {
  const file = previewStoreFor(storeId).getState().files.find(f => f.path === path);
  const ready = !!file?.sessionRevision;
  const [openError, setOpenError] = useState("");
  useEffect(() => {
    if (ready) return;
    let active = true;
    setOpenError("");
    void cadAction(storeId, path, { op: "open" }).catch(e => { if (active) setOpenError(String(e.message)); });
    return () => { active = false; };
  }, [storeId, path, ready, history]);

  const pending = file?.review?.incomplete ? file.review : undefined;
  const savedDoc = history.current;
  const doc = pending?.doc ?? savedDoc;
  const [picks, setPicks] = useState<{ part: string; point: number[] }[]>([]);
  useEffect(() => setPicks([]), [doc]);
  const [planeIndex, setPlane] = useState(0);
  const [menu, setMenu] = useState<"Sketch" | "Tạo khối" | "Thêm công cụ" | "Khung tên" | "Mặt cắt" | null>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    if (hidden || !toolbar.current) { setMenu(null); return; }
    function dismiss(event: Event) {
      if (!toolbar.current?.contains(event.target as Node)) setMenu(null);
    }
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("focusin", dismiss);
    return () => {
      document.removeEventListener("pointerdown", dismiss, true);
      document.removeEventListener("focusin", dismiss);
    };
  }, [menu, hidden]);

  const [shift, setShift] = useState("0");
  const [feature, setFeature] = useState<boolean | { part: Part; step: number }>(false);
  const [parameterEditor, setParameterEditor] = useState<History>();
  const [preview, setPreview] = useState<ProjectStream>();
  const [panel, setPanel] = useState<"assembly" | "sheet" | null>(null);
  const [showProfiles, toggleProfiles] = useState(false);
  const [sketchId, setSketch] = useState("");
  const [revision, resetEditor] = useState(0);
  const sketches = doc.sketches ?? [];
  const drawing = sketches.find(s => s.id === sketchId);
  const inUse = new Set(doc.parts.flatMap(p => p.features?.flatMap(f => [f.sketch, f.second]) ?? []));

  function addSketch(base: Pick<Sketch, "plane" | "outline">) {
    if (sketches.length >= 100) return notify("Đã đạt giới hạn 100 Sketch.");
    const id = crypto.randomUUID();
    let n = 1;
    while (sketches.some(s => s.name === "Sketch " + n)) n++;
    const name = "Sketch " + n;
    update({ ...doc, sketches: [...sketches, { ...base, id, name, strokes: [] }] });
    setSketch(id);
  }

  const id = file?.selectedId;
  function select(selectedId: string) {
    void cadAction(storeId, path, { op: "select", selected: selectedId }, file).catch(e => notify(String(e)));
  }
  const selected = doc.parts.find(p => p.id === id) ?? doc.parts[0];
  const [editing, edit] = useState<Part | "new" | null>(null);
  const [load, setLoad] = useState<{ doc: Project; stream: ProjectStream; visible?: Sketch[] }>();
  const [focusIssue, setFocusIssue] = useState<{ id: string }>();
  const [built, setBuilt] = useState<{ doc: typeof doc; items: BuiltPart[]; issues: PartIssue[]; warnings: string[]; mismatch?: DimensionMismatch }>();
  const mismatch = built?.doc === doc ? built.mismatch : undefined;
  const [kept, setKept] = useState<Project>();
  const compact = !!mismatch && kept === doc;
  const correction = doc.bindings?.length ? undefined : mismatch?.correction;
  const issues = built?.doc === doc ? built.issues : [];
  const selectedIssue = issues.find(i => i.part === selected);
  const fixedCut = pending && selectedIssue ? sideCutCandidate(doc, selectedIssue) : undefined;
  const [error, setError] = useState("");
  const complete = built?.doc === doc && !issues.length && !error;
  const fitDraft = !error && built?.doc === doc && built.items.length === doc.parts.length && canSaveFitDraft(issues);
  const [retry, rebuild] = useState(0);
  const repairJob = useRef<AbortController | null>(null);
  const editJob = useRef<AbortController | null>(null);
  useEffect(() => () => editJob.current?.abort(), []);
  const cache = useRef(new Map<string, Solid>());
  const lastGood = useRef<{ doc: Project; items: BuiltPart[] } | null>(null);
  const [decoded] = useState(() => new GeometryCache());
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
  const [saved, setSaved] = useState(true);

  useEffect(() => {
    if (!ready || cadDeleted(path)) return;
    try { localStorage.setItem(path, serialize(history)); setSaved(true); }
    catch { setSaved(false); }
  }, [history, path, ready]);

  useEffect(() => {
    if (!ready) return;
    const job = new AbortController();
    const stream = new ProjectStream(doc.parts.length);
    const used = new Set(doc.parts.flatMap(p => p.features?.flatMap(f => [f.sketch, f.second]) ?? []));
    setLoad({ doc, stream, visible: doc.sketches?.filter(s => !used.has(s.id)) });
    setBuilt(undefined);
    async function build() {
      thumbnail.current = null;
      setError("");
      const checkAssembly = pending || doc.assemblyDraft || doc.parts.some(p => p.fits?.length);
      const result = await buildProject(doc, job.signal, cache.current, false, item => stream.append(item), undefined, checkAssembly ? "check" : undefined);
      job.signal.throwIfAborted();
      const failure = result.issues.find(i => i.status === "failed" && i.error.diagnostic?.step) ?? result.issues.find(i => i.status === "failed");
      stream.missingRegions = result.issues.flatMap(({ assembly }) =>
        (assembly?.fitErrors ?? (assembly?.fit ? [assembly.fit] : [])).flatMap(f => f.missingRegions ?? []));
      if (failure && !failure.assembly && !result.items.some(i => i.part.id === failure.part.id)) {
        stream.fallback = result.preview;
        if (!stream.fallback && pending && lastGood.current?.doc === savedDoc) {
          const prior = lastGood.current.items.find(i => i.part.id === failure.part.id);
          if (prior) stream.fallback = { ...prior, part: { ...prior.part, name: prior.part.name + " · Bản đã lưu", color: "#d89232" } };
        }
        if (stream.fallback) stream.append(stream.fallback);
      } else if (!pending && !result.issues.length) lastGood.current = { doc, items: result.items };
      cache.current = result.cache;
      let nextMismatch: DimensionMismatch | undefined;
      const required = doc.dimensionTarget && ["user", "measured"].includes(doc.dimensionTarget.source) ? doc.dimensionTarget : undefined;
      const size = pending?.expected ?? required?.size, scope = pending?.expected ? pending.expectedPart : required?.part ?? undefined;
      if (size && !result.issues.length) {
        try {
          const measurement = await measureGeometry(result.items, job.signal, size, scope, doc);
          job.signal.throwIfAborted();
          formatMeasurement(result.items, measurement, size, scope);
        } catch (e) {
          if (!(e instanceof DimensionMismatch)) throw e;
          nextMismatch = e;
          setError(e.message);
        }
      }
      setBuilt({ doc, items: result.items, issues: result.issues, warnings: result.warnings, mismatch: nextMismatch });
    }
    void build().catch(e => { if (!job.signal.aborted) setError(String(e.message)); }).finally(() => stream.finish());
    return () => {
      job.abort();
      repairJob.current?.abort();
    };
  }, [doc, retry, thumbnail, ready, pending, savedDoc]);

  function update(next: History["current"] | "undo" | "redo", focus?: string, note?: string) {
    editJob.current?.abort();
    const job = new AbortController();
    editJob.current = job;
    async function commit() {
      if (typeof next === "string") {
        await cadAction(storeId, path, { op: next }, file);
        resetEditor(n => n + 1);
        return;
      }
      // Editing a sketch can invalidate several existing parts at once.
      // Keep the last complete revision until the whole edit has been checked.
      const mate = next.parts.findIndex(p => p.id === focus && p.mount && p.mount !== doc.parts.find(q => q.id === focus)?.mount);
      if (mate >= 0 || (!pending && next.parts.length && (next.parts !== doc.parts || next.sketches !== doc.sketches))) {
        const checkFits = !pending && (next.assemblyDraft || next.parts.some(p => p.fits?.length));
        const result = await buildProject(next, job.signal, cache.current, false, undefined, pending ? mate : undefined, checkFits ? "check" : undefined);
        job.signal.throwIfAborted();
        const rejected = result.issues.find(i => i.part.id === focus);
        if (mate >= 0 && rejected) throw rejected.error;
        const failed = result.issues.find(i => i.status === "failed");
        if (failed) {
          const staged = await cadAction(storeId, path, {
            op: "stage",
            proposal: { doc: next, token: crypto.randomUUID(), request: "Chỉnh sửa thủ công", focus: failed.part.id, incomplete: true },
          }, file);
          if (staged?.review?.incomplete) cache.current = result.cache;
          else notify("Không lưu được bản nháp. Kiểm tra phiên bản backend.");
          return;
        }
        if (!pending) cache.current = result.cache;
      }
      const committed = await cadAction(storeId, path, {
        op: "change", doc: next,
        selected: focus ?? next.parts.find(p => p.id === selected?.id)?.id,
      }, file);
      if (committed && note) notify(note);
    }
    return commit().catch(e => { if (!job.signal.aborted) notify(String(e)); });
  }

  function finishSketch() {
    setSketch("");
    if (!drawing || complete) return;
    const part = doc.parts.find(p => p.features?.some(f => f.sketch === drawing.id));
    if (!part) return;
    // Wait until "Xong" so an intermediate open chain stays editable.
    // update() checks the session revision before committing the repaired copy.
    repairJob.current?.abort();
    const job = new AbortController();
    repairJob.current = job;
    void buildWithRepair(part, job.signal, doc).then(({ repair, solid }) => {
      if (job.signal.aborted || !repair || repair.before !== drawing) return;
      const next = sketches.map(s => (s === drawing ? repair.after : s));
      if (!part.mount) cache.current.set(solidRequest(part, next), solid);
      update({ ...doc, sketches: next }, part.id, repair.summary);
    }).catch(e => { if (!job.signal.aborted) notify(String(e.message)); });
  }

  const [saving, setSaving] = useState(false);
  async function finishDraft(discard: boolean) {
    if (!pending || saving || (!discard && (!complete || !selected))) return;
    setSaving(true);
    try {
      if (discard) await cadAction(storeId, path, { op: "cancel" }, file);
      else await cadAction(storeId, path, { op: "apply", token: pending.token, finish: true }, file);
      setSketch(""); setPanel(null); resetEditor(n => n + 1);
    } catch (e) { notify(String(e)); }
    finally { setSaving(false); }
  }

  async function download(name: string) {
    if (saving || (!fitDraft && (!complete || pending)) || built?.doc !== doc) return;
    setSaving(true);
    try {
      const canvas = fitDraft ? null : thumbnail.current;
      const png = doc.parts.length && canvas ? await new Promise<Blob | null>(resolve => canvas.toBlob(resolve)) : null;
      const snapshot = fitDraft ? start({ ...doc, name, assemblyDraft: true }) : { ...history, current: { ...doc, name } };
      const zip = await pack(snapshot, new Map(built.items.map(item => [item.part.id, item.solid])), png ?? undefined);
      const a = document.createElement("a");
      const url = URL.createObjectURL(zip);
      a.href = url;
      a.download = name + (fitDraft ? "-nhap.mscad" : ".mscad");
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
      // The chosen name becomes the drawing's name, on its tab and its card.
      if (!fitDraft && name !== doc.name) {
        update({ ...doc, name });
        updateCadFile(storeId, path, { name: name + ".mscad" });
      }
    } catch (e) { notify(String(e)); }
    finally { setSaving(false); }
  }

  const folders = [...new Set(doc.parts.map(p => p.folder))];
  function outline(partId: string) {
    const part = doc.parts.find(p => p.id === partId);
    if (!part) return null;
    const failedStep = issues.find(issue => issue.part.id === partId)?.error.diagnostic?.step;
    return PartOutline({
      part,
      sketches,
      failedStep,
      onEditShape: edit,
      onEditFeature: (target, step) => setFeature({ part: target, step }),
      onOpenSketch: setSketch,
    });
  }

  // The part's colour square in the model tree doubles as its colour picker.
  function swatch(partId: string) {
    const part = doc.parts.find(p => p.id === partId);
    if (!part) return null;
    const color = part.color.toLowerCase();
    return <Input key={color} type="color" className={styles.swatch} defaultValue={color}
      aria-label={"Đổi màu " + part.name} title={`Đổi màu ${part.name} (${color.toUpperCase()})`}
      onClick={e => e.stopPropagation()} onKeyUp={e => e.stopPropagation()}
      disabled={!ready || !!waitingForEdit || !!file?.review || !!draft}
      // Native change fires once, when the picker closes; React's onChange fires on every drag.
      ref={el => {
        if (!el) return;
        el.onchange = () => {
          const nextColor = el.value.toLowerCase();
          if (nextColor === color) return;
          const parts = doc.parts.map(p => p.id === partId ? { ...p, color: nextColor } : p);
          // No geometry changes, so this skips the rebuild that update() does before saving.
          void cadAction(storeId, path, { op: "change", doc: { ...doc, parts }, selected: partId }, file)
            .catch(e => notify(String(e)));
        };
        return () => { el.onchange = null; };
      }} />;
  }

  const hasModel = doc.parts.length > 0;
  if (!ready && openError) return <section className={styles.pane} hidden={hidden}>
    <div className={styles.empty} role="alert">{openError}</div>
  </section>;

  const aiPane = ready && (waitingForEdit || parameterEditor === history || draft) &&
    <AiCadPane key={draft?.token} onPreview={setPreview} path={path} storeId={storeId} history={history}
      selected={draft?.base?.parts.find(p => p.id === id) ?? selected}
      draft={draft} waitingForEdit={waitingForEdit} cache={cache} applied={() => setParameterEditor(undefined)} />;
  const showing = aiPane ? preview : undefined;
  const toList = () => {
    previewStoreFor(storeId).getState().openFile({ path: projectsPath, name: "MSCAD" });
    takeTab(storeId, path);
  };
  const extra = storeId !== null && !aiPane;
  const commands = <>
    <Button size="sm" aria-label="Lắp ráp" aria-pressed={panel === "assembly"} onClick={() => setPanel(panel === "assembly" ? null : "assembly")}>
      <AssemblyIcon size={16} aria-hidden="true" />Lắp ráp
    </Button>
    {!hidden && <SplitColorsButton picks={picks} storeId={storeId} path={path} parts={doc.parts}
      building={!ready || !complete || !!waitingForEdit || !!file?.review || !!draft} />}
  </>;
  const sketchTools = <>
    <Dropdown aria-label="Mặt phẳng" value={planeIndex} onChange={e => setPlane(Number(e.target.value))}>
      {planes.map((p, i) => <option key={p.label} value={i}>{p.label}</option>)}
    </Dropdown>
    <label title="Dịch mặt phẳng theo trục tọa độ còn lại">Dời <Input className={styles.offset} type="number" value={shift}
      onChange={e => setShift(e.target.value)} step="any" aria-label="Dời mặt phẳng (mm)" /> mm</label>
    <Button size="sm" onClick={() => {
      if (!shift || !Number.isFinite(+shift) || Math.abs(+shift) > 1e7) return notify("Kiểm tra khoảng dời mặt phẳng.");
      const plane = planes[planeIndex];
      const origin: [number, number, number] = [0, 0, 0];
      origin[2 - planeIndex] = +shift;
      addSketch({ plane: { ...plane, origin, label: plane.label + (+shift ? " · " + shift + " mm" : "") } });
    }}>+ Sketch</Button>
    {inUse.size > 0 && <Button size="sm" onClick={() => toggleProfiles(!showProfiles)}>{showProfiles ? "Ẩn biên" : "Hiện biên"}</Button>}
    {sketches.length > 0 && <Dropdown aria-label="Mở Sketch" value="" onChange={e => { setMenu(null); setSketch(e.target.value); }}>
      <option value="">Sửa Sketch ({sketches.length})</option>
      {sketches.map(s => <option key={s.id} value={s.id}>{s.name} · {s.plane.label}</option>)}
    </Dropdown>}
  </>;
  const buildTool = (selected || sketches.length > 0) && <Button size="sm" onClick={() => setFeature(true)}>Dựng 3D</Button>;
  const solidTools = <>
    <Button size="sm" onClick={() => edit("new")} disabled={doc.parts.length >= 100}>+ Chi tiết</Button>
    {buildTool}
    {selected && <>
      <Dropdown aria-label="Chi tiết" value={selected.id} onChange={e => select(e.target.value)}>
        {folders.map(folder => <optgroup key={folder} label={folder || "Chưa phân nhóm"}>
          {doc.parts.filter(p => p.folder === folder).map(p =>
            <option key={p.id} value={p.id}>{p.name} · {doc.parts.indexOf(p) + 1}</option>)}
        </optgroup>)}
      </Dropdown>
      {selected.shape && <Button size="sm" onClick={() => edit(selected)}>Sửa khối gốc</Button>}
      <Button size="sm" variant="danger" disabled={doc.parts.some(p => p.mount?.parent === selected.id)} onClick={() => update({ ...doc, parts: doc.parts.filter(p => p !== selected) })}>Xóa chi tiết</Button>
    </>}
  </>;
  const sketchActions = drawing && <>
    {buildTool}
    <Button size="sm" disabled={inUse.has(drawing.id)} title={inUse.has(drawing.id) ? "Sketch đang được dùng để dựng khối" : undefined} onClick={() => {
      update({ ...doc, sketches: sketches.filter(s => s !== drawing) });
      setSketch("");
    }}>Xóa Sketch</Button>
  </>;
  const sheet = complete && !pending && panel === "sheet" && selected;
  const edits = pending ?? history;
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
  const assembly = !drawing && panel === "assembly" && <AssemblyTools key={(selected?.id ?? "") + revision} doc={doc} part={selected}
    save={(next, targetId) => { update(next, targetId); setPanel(null); }} close={() => setPanel(null)} />;

  function dropdown(label: NonNullable<typeof menu>, icon: ReactNode, contents: ReactNode) {
    const more = label === "Thêm công cụ";
    return <div className={more ? styles.more : styles.group}>
      <Button size="sm" variant="ghost" aria-label={label} title={label} aria-expanded={menu === label}
        onClick={() => setMenu(menu === label ? null : label)}>
        {icon}{!more && <><span>{label}</span><ChevronDown size={14} /></>}
      </Button>
      {menu === label && <div role="group" aria-label={label} className={styles.dropdown}>{contents}</div>}
    </div>;
  }

  function commandBar(children: ReactNode) {
    return <Toolbar className={styles.toolbar} ref={toolbar} role="group" aria-label="Công cụ MSCAD" data-sheet={!!sheet || undefined}
      onKeyDown={e => {
        if (e.key !== "Escape" || !menu) return;
        e.stopPropagation();
        toolbar.current?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]')?.focus();
        setMenu(null);
      }}
      onClick={e => {
        if ((e.target as Element).closest("button:not([aria-expanded])")) setMenu(null);
      }}>
      {sheet && historyTools}
      {children}
    </Toolbar>;
  }

  const historyTools = <div className={styles.history} role="group" aria-label="Lịch sử và lưu bản vẽ">{common}</div>;
  const cadTools = ready && !showing && commandBar(<>
    {dropdown("Sketch", <SketchIcon size={16} aria-hidden="true" />, sketchTools)}
    {dropdown("Tạo khối", <SolidIcon size={16} aria-hidden="true" />, solidTools)}
    <div className={styles.direct}>{commands}</div>
    {dropdown("Thêm công cụ", <MoreHorizontal size={18} />, <>
      <div className={styles.compact}>{commands}</div>
      <Button size="sm" disabled={!selected || !complete || !!pending} onClick={() => setPanel("sheet")}>Bản vẽ</Button>
      {extra && Object.keys(doc.parameters ?? {}).length > 0 &&
        <Button size="sm" onClick={() => setParameterEditor(history)}>Tham số dự án</Button>}
    </>)}
  </>);

  const builtPartIds = built?.doc === doc ? new Set(built.items.map(item => item.part.id)) : undefined;

  return <section className={`${styles.pane} ${styles.workspace}`} hidden={hidden}>
    {!saved && <div role="alert">Không tự lưu được. Hãy lưu tệp trước khi đóng.</div>}
    {!showing && assembly}
    {error && !drawing && !compact && <div role="alert" className={styles.row}>{error} {!mismatch && <Button onClick={() => rebuild(n => n + 1)}>Thử lại</Button>}</div>}
    {!drawing && !showing && (pending || issues.length > 0) && (
      <ProjectDraftBanner
        doc={doc}
        builtItemsCount={built?.doc === doc ? built.items.length : undefined}
        builtPartIds={builtPartIds}
        mismatch={mismatch}
        compact={compact}
        correction={correction}
        issues={issues}
        fixedCut={fixedCut}
        pending={!!pending}
        fitDraft={fitDraft}
        saving={saving}
        complete={complete}
        selected={selected}
        focusIssueId={focusIssue?.id}
        fallback={load?.doc === doc ? load.stream.fallback : undefined}
        onRebuild={() => rebuild(n => n + 1)}
        onApplyFixedCut={(next, partId) => update(next, partId, "Đã đổi sang mặt phẳng cố định trong bản nháp. Kiểm tra khe trước khi áp dụng.")}
        onToggleKeepDraft={() => {
          setKept(compact ? undefined : doc);
          if (!compact && mismatch) {
            const part = mismatch.details.find(d => d.part.id === selected?.id && d.axes)?.part ?? mismatch.details.find(d => d.axes)?.part;
            if (part) { select(part.id); setFocusIssue({ id: part.id }); }
            setPanel("assembly");
          } else setPanel(null);
        }}
        onApplyCorrection={correctedPart => {
          const nextParts = doc.parts.map(p => (p.id === correctedPart.id ? correctedPart : p));
          update({ ...doc, parts: nextParts }, correctedPart.id, "Đã sửa bản nháp. Kiểm tra hình dạng trước khi áp dụng.");
        }}
        onFinishDraft={discard => void finishDraft(discard)}
        onFocusPart={partId => { select(partId); setPanel(null); setFocusIssue({ id: partId }); }}
        renderOutline={outline}
      />
    )}
    {feature !== false && <FeatureDialog doc={doc} initial={feature === true ? undefined : feature.step} selected={feature === true ? selected : feature.part} preferred={drawing?.id}
      full={doc.parts.length >= 100} close={() => setFeature(false)}
      save={(part, solid, repair) => {
        const next = repair ? sketches.map(s => (s === repair.before ? repair.after : s)) : sketches;
        if (!part.mount) cache.current.set(solidRequest(part, next), solid);
        update({ ...doc, sketches: next, parts: doc.parts.some(p => p.id === part.id) ? doc.parts.map(p => (p.id === part.id ? part : p)) : [...doc.parts, part] }, part.id, repair?.summary);
        setSketch("");
      }} />}
    {editing && <PrimitiveDialog part={editing === "new" ? undefined : editing} close={() => edit(null)}
      savePart={part => {
        update({ ...doc, parts: editing === "new" ? [...doc.parts, part] : doc.parts.map(p => (p.id === part.id ? part : p)) }, part.id);
      }} />}
    {drawing ? <SketchEditor key={drawing.id + revision} sketch={drawing} exit={finishSketch} actions={<>{common}{sketchActions}</>}
      save={next => update({ ...doc, sketches: sketches.map(s => (s === drawing ? next : s)) })} /> :
      built?.doc === doc && sheet ? <TechnicalSheet key={revision} doc={doc} items={built.items}
        save={nextSheet => update({ ...doc, sheet: nextSheet })}
        renderToolbar={(title, section, output) => commandBar(<>
          <Button size="sm" variant="ghost" aria-label="Về 3D" title="Về 3D" onClick={() => setPanel(null)}><ArrowLeft size={16} /><span>Về 3D</span></Button>
          {dropdown("Khung tên", <FileText size={16} />, title)}
          {dropdown("Mặt cắt", <Scissors size={16} />, section)}
          <div className={styles.sheetOutput}>{output}</div>
        </>)} /> :
      <ModelPane path={path} hidden={hidden} project={showing ?? (ready && load?.doc === doc ? load.stream : null)}
        cadTools={cadTools} cadSettings={showing ? undefined : <MscadSettings />} historyTools={cadTools && historyTools}
        projectName={drawingName(doc)} decoded={decoded} previewing={!!showing}
        groupControls={doc.groups?.length && ready && !pending && !showing && !file?.review && built?.doc === doc ? {
          groups: doc.groups,
          apply: async groupEdit => {
            const next = await compileCad(storeId, file, { op: "program", groupEdit });
            if (previewStoreFor(storeId).getState().files.find(f => f.path === path)?.sessionRevision !== file?.sessionRevision)
              throw Error("Bản vẽ đã thay đổi. Hãy chọn lại cụm.");
            await update(next.doc, next.part.id);
          },
        } : undefined}
        exportBlocked={!!showing || !!pending || !complete || !hasModel}
        thumbnail={!showing && !pending && hasModel ? thumbnail : undefined}
        sketches={showing ? undefined : showProfiles ? doc.sketches : load?.visible}
        focusIssue={focusIssue} onSketch={showing || issues.length ? undefined : addSketch} onBack={toList}
        outline={showing ? undefined : outline}
        swatch={showing ? undefined : swatch}
        onJointPick={showing ? undefined : setPicks}
        onPartSelect={showing ? undefined : partId => { if (id !== partId) select(partId); }}
        warnings={!showing && built?.doc === doc && built.warnings.length > 0 ? built.warnings : undefined} />}
    {file?.miss && file.miss.history === history && <div role="status" className={styles.miss}>Bản vẽ {file.miss.text}</div>}
    {aiPane}
  </section>;
}

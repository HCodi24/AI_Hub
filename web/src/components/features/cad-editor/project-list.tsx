import { useEffect, useRef, useState } from "react";
import { Box, Folder, Plus, Settings, Trash2 } from "lucide-react";
import { Button } from "@/components/button/button";
import { Dialog } from "@/components/dialog/dialog";
import { IconButton } from "@/components/icon-button/icon-button";
import { Input } from "@/components/input/input";
import { Dropdown } from "@/components/select/select";
import { Spinner } from "@/components/spinner/spinner";
import { deserialize, maxFile, start, unpack, type History, type Project } from "@/lib/cad/mscad";
import { saveSpaceMode, spaceMode, type SpaceMode } from "@/lib/cad/spacesift";
import { deleteCadDrawing } from "../preview/cad/cad-session";
import { blankCadHistory, cadDeleted, drawingName, onCadDeleted, openCadFile, previewStoreFor, takeTab, thumbKey } from "../preview/preview-file-store";
import { drawDrawing } from "./drawing-thumbnail";
import { LiveBuildToggle } from "./live-build";
import styles from "./project-pane.module.css";

const prefix = "mscad:v1:";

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
  try {
    return Object.keys(localStorage).filter(k => k.startsWith(prefix) && !cadDeleted(k)).map(path => {
      try {
        const doc = deserialize(localStorage.getItem(path)!).current;
        const empty = !doc.parts.length && !doc.sketches?.length;
        localStorage.removeItem("mscad-thumb:" + path);
        return {
          path,
          empty,
          name: drawingName(doc),
          thumb: empty ? null : localStorage.getItem(thumbKey(path)),
        };
      } catch {
        return { path, empty: false, name: "Bản nháp không đọc được", thumb: null };
      }
    });
  } catch {
    return [];
  }
}

// Mounted only while its tab is active, so the list is read again on every visit.
export function ProjectList({ storeId }: { storeId: string | null }) {
  const [items, setItems] = useState(drafts);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsError, setSettingsError] = useState(false);
  const [deleting, setDeleting] = useState<string>();
  const [error, setError] = useState("");
  // Pictures drawn here for drawings that were never opened, or whose model is not saved yet.
  // Missing: still waiting. Null: there is no model to draw.
  const [found, setFound] = useState<Record<string, { doc: Project; thumb: string; partial: boolean } | "failed" | null>>({});
  const drawn = useRef(new Set<string>());

  useEffect(() => onCadDeleted(path => {
    drawn.current.delete(path);
    setItems(list => list.filter(item => item.path !== path));
    setFound(all => { const next = { ...all }; delete next[path]; return next; });
  }), []);

  async function removeDrawing(path: string, name: string) {
    if (deleting || !confirm(`Xóa vĩnh viễn “${name}” khỏi MSCAD trên máy này?\nCác tab của bản vẽ sẽ đóng và bạn không thể mở lại từ chat. Các file đã xuất vẫn được giữ nguyên.`)) return;
    setDeleting(path);
    setError("");
    try {
      await deleteCadDrawing(path);
    } catch (e) {
      const message = cadDeleted(path)
        ? "Đã xóa phiên CAD nhưng chưa dọn hết dữ liệu trong trình duyệt."
        : "Chưa thể xác nhận xóa bản vẽ. Hãy thử lại.";
      setError(message + (e instanceof Error ? " " + e.message : ""));
    } finally {
      setDeleting(undefined);
    }
  }

  const picker = useRef<HTMLInputElement>(null);
  // A drawing opens in the list's own tab.
  const open = (project: History) => {
    openProject(storeId, project);
    takeTab(storeId, projectsPath);
  };

  useEffect(() => {
    const job = new AbortController();
    void (async () => {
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
  }, [items]);

  return <section className={styles.gallery} aria-label="MSCAD">
    <header className={styles.top}>
      <h2>MSCAD</h2>
      <IconButton aria-label="Cài đặt MSCAD" aria-haspopup="dialog" onClick={() => setSettingsOpen(true)}>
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
        try { await openProjectFile(storeId, file); takeTab(storeId, projectsPath); }
        catch (err) { setError(err instanceof Error ? err.message : "Không đọc được tệp .mscad."); }
      }} />
    </header>
    {settingsOpen && <Dialog title="Cài đặt MSCAD" iconClose className={styles.settings}
      close={() => { setSettingsOpen(false); setSettingsError(false); }}>
      <label className={styles.spaceMode}>SpaceSift
        <Dropdown defaultValue={spaceMode()} onChange={e => {
          try { saveSpaceMode(e.target.value as SpaceMode); setSettingsError(false); }
          catch { e.target.value = spaceMode(); setSettingsError(true); }
        }}>
          <option value="auto">Tự động khi vẽ từ ảnh</option>
          <option value="manual">Thủ công · ghi “dùng SpaceSift”</option>
          <option value="off">Tắt</option>
        </Dropdown>
      </label>
      {settingsError && <p role="alert">Không lưu được chế độ SpaceSift.</p>}
      <LiveBuildToggle />
    </Dialog>}
    {items.length > 0 && <><p>Bản vẽ trên máy này ({items.length})</p>
      <ul className={styles.cards}>{items.map(({ path, name: saved, empty, thumb }) => {
        const result = found[path];
        const drawing = typeof result === "object" ? result : null;
        const name = empty && drawing && saved === "Thiết kế mới" ? drawing.doc.parts[0].name : saved;
        const picture = thumb ?? drawing?.thumb;
        const loading = !picture && result === undefined;
        const note = drawing?.partial ? " · bản nháp chưa đủ chi tiết" : !picture && result === null ? " · không có model"
          : !picture && result === "failed" ? " · không tải được"
          : empty ? " · chưa lưu" : "";
        return <li key={path}>
          <Button variant="plain" type="button" className={styles.card} disabled={deleting === path || (empty && loading)} onClick={() => {
            try {
              const project = deserialize(localStorage.getItem(path)!);
              // Read again on click. Another tab may have saved the drawing since the thumbnail was drawn.
              const galleryRestore = project.current.parts.length
                ? { doc: project.current, partial: false }
                : empty && drawing && blankCadHistory(project) ? { doc: drawing.doc, partial: drawing.partial } : undefined;
              openCadFile(storeId, { path, project, galleryRestore, name: drawingName(galleryRestore?.doc ?? project.current) + ".mscad" });
              takeTab(storeId, projectsPath);
            } catch {
              setError("Không thể phục hồi bản nháp.");
            }
          }}>
            {/* eslint-disable-next-line @next/next/no-img-element -- local canvas data URL thumbnail */}
            {picture ? <img src={picture} alt="" />
              : loading ? <span className={styles.drawing}><Spinner /></span>
              : <Box size={32} aria-hidden="true" />}
            <span>{name}{note}</span>
          </Button>
          <IconButton className={styles.deleteDrawing} aria-label={"Xóa " + name} disabled={!!deleting}
            onClick={() => void removeDrawing(path, name)}><Trash2 size={16} /></IconButton>
        </li>;
      })}</ul></>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

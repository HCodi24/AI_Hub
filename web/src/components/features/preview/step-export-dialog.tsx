import { useEffect, useId, useRef, useState } from "react";
import { Dropdown } from "@/components/select/select";
import { Button } from "@/components/button/button";
import { Dialog } from "@/components/dialog/dialog";
import { Spinner } from "@/components/spinner/spinner";
import { notify } from "@/components/toast/toast";
import type { Part, StepGroup } from "@/lib/cad/assembly-parts";
import { ModelReader } from "@/lib/cad/load-model";
import { verifyStepSources, type AssemblyOptions } from "@/lib/cad/merge-step";
import styles from "./step-export-dialog.module.css";

type Props = { groups: StepGroup[]; visible: (part: Part) => boolean; initialName: string; close: () => void };
type DirectoryWindow = Window & { showDirectoryPicker?: (options: { mode: "readwrite" }) => Promise<FileSystemDirectoryHandle> };

async function save(directory: FileSystemDirectoryHandle | undefined, name: string, bytes: Uint8Array<ArrayBuffer>) {
  if (directory) {
    try {
      await directory.getFileHandle(name);
      throw new Error("Tên file đã tồn tại. Hãy chọn tên khác để giữ bản cũ.");
    } catch (error) {
      if (!(error instanceof DOMException && error.name === "NotFoundError")) throw error;
    }
    const handle = await directory.getFileHandle(name, { create: true });
    const stream = await handle.createWritable();
    try {
      await stream.write(bytes);
      await stream.close();
    } catch (error) {
      await stream.abort().catch(() => {});
      throw error;
    }
    notify("Đã lưu " + directory.name + "/" + name);
    return;
  }
  const url = URL.createObjectURL(new Blob([bytes], { type: "model/step" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

export function StepExportDialog({ groups, visible, initialName, close }: Props) {
  const [name, setName] = useState(initialName);
  const [mode, setMode] = useState("all");
  const scopeHint = useId();
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [directory, setDirectory] = useState<FileSystemDirectoryHandle>();
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const job = useRef<AbortController | null>(null);
  useEffect(() => () => job.current?.abort(), []);
  const picking = typeof window !== "undefined" && !!(window as DirectoryWindow).showDirectoryPicker;
  const included = (part: Part) => mode !== "visible" || visible(part);
  const selected = groups.filter(group => group.parts.some(included));
  const count = selected.reduce((total, group) => total + group.parts.filter(included).length, 0);
  const broken = groups.filter(group => !group.source || !group.parts.length);
  const saving = status === "Đang lưu…";

  async function chooseDirectory() {
    try {
      const handle = await (window as DirectoryWindow).showDirectoryPicker!({ mode: "readwrite" });
      setDirectory(handle);
      setError("");
    } catch (err) {
      if (!(err instanceof DOMException && err.name === "AbortError")) setError("Không chọn được thư mục. Bạn có thể dùng Tải xuống.");
    }
  }

  async function run() {
    const title = name.trim().replace(/\.ste?p$/i, "").trim();
    if (!title || /[<>:"/\\|?*\p{Cc}]|\.$/u.test(title)) {
      setError("Hãy nhập tên file hợp lệ.");
      return;
    }
    if (job.current || !count || broken.length) return;
    const controller = new AbortController();
    job.current = controller;
    const { signal } = controller;
    const reader = new ModelReader();
    let worker: Worker | undefined;
    try {
      setError("");
      setStatus("Đang tạo STEP…");
      const options: AssemblyOptions = { name: title, files: selected.map(group => {
        const mask = group.parts.map(included);
        if (!group.meshes || group.meshes.length !== mask.length) throw new Error("Thiếu dữ liệu " + group.file);
        return { name: group.file.replace(/\.ste?p$/i, ""), group: labels[group.file], visible: mask };
      }) };
      const bytes = await new Promise<Uint8Array>((resolve, reject) => {
        const writer = new Worker(new URL("../../../lib/cad/step-export.worker.ts", import.meta.url));
        worker = writer;
        writer.onerror = writer.onmessageerror = () => reject(new Error("Không khởi động được bộ xuất STEP."));
        writer.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.bytes);
        signal.addEventListener("abort", () => reject(signal.reason), { once: true });
        writer.postMessage({ sources: selected.map(group => group.source), options: mode === "original" ? undefined : options });
      });
      worker?.terminate();
      signal.throwIfAborted();
      setStatus("Đang kiểm tra hình học…");
      signal.addEventListener("abort", reader.dispose, { once: true });
      const allNative = selected.every(group => group.meshes?.[0]?.native);
      const result = await reader.read(bytes, "assembly.step", allNative);
      signal.throwIfAborted();
      if (!result.source) throw new Error("Không đọc lại được STEP.");
      if (mode !== "original" && (result.roots?.length !== 1 || result.roots[0] !== title)) {
        throw new Error("Không xác nhận được cụm cha. Đã dừng xuất.");
      }
      await verifyStepSources(reader, selected, options.files, result.meshes, result.source);
      signal.throwIfAborted();
      setStatus("Đang lưu…");
      await save(directory, title + ".step", result.source);
      close();
    } catch (err) {
      if (!signal.aborted) setError(err instanceof Error ? err.message : "Không xuất được STEP.");
    } finally {
      reader.dispose();
      worker?.terminate();
      job.current = null;
      setStatus("");
    }
  }

  return <Dialog title="Xuất STEP" className={styles.dialog} iconClose close={() => {
    if (!saving) { job.current?.abort(); close(); }
  }}>
    <fieldset className={styles.fields} disabled={!!status}>
      <label>{mode === "original" ? "Tên file" : "Tên file và cụm cha"}
        <input value={name} maxLength={150} onChange={e => setName(e.target.value)} />
      </label>
      <div className={styles.scope}>
        <label>Phạm vi xuất
          <Dropdown value={mode} aria-describedby={scopeHint} onChange={e => { setMode(e.target.value); setError(""); }}>
            <option value="all">Toàn bộ cụm, kể cả chi tiết ẩn</option>
            <option value="visible">Chỉ chi tiết đang hiện</option>
            <option value="original">Gộp nguyên bản, không tạo cụm cha</option>
          </Dropdown>
        </label>
        <p id={scopeHint}>{mode === "original"
          ? "Giữ cấu trúc từng file, kể cả chi tiết ẩn. Tên bạn nhập chỉ dùng để đặt tên file."
          : mode === "visible"
            ? "Tạo cụm cha mới chỉ gồm các chi tiết đang hiện trong khung 3D."
            : "Đưa tất cả chi tiết vào một cụm cha mới cùng tên với file xuất."}</p>
      </div>
      {mode !== "original" && selected.length > 0 && <details>
        <summary>Nhóm theo file · {selected.length}</summary>
        <p>Nhập cùng tên để gom các file vào một cụm con. Để trống để giữ từng file riêng.</p>
        <div className={styles.groups}>
          {selected.map(group => <label key={group.file}>
            <span title={group.file}>{group.file}</span>
            <input placeholder="Tên nhóm" maxLength={80} value={labels[group.file] ?? ""}
              onChange={e => setLabels({ ...labels, [group.file]: e.target.value })} />
          </label>)}
        </div>
      </details>}
      {picking && <div className={styles.row}>
        <Button onClick={chooseDirectory}>{directory ? directory.name : "Chọn thư mục lưu"}</Button>
        {directory && <Button variant="ghost" onClick={() => setDirectory(undefined)}>Dùng Tải xuống</Button>}
      </div>}
    </fieldset>
    {!!broken.length ? <p role="alert">File lỗi cần tải lại: {broken.map(g => g.file).join(", ")}</p>
      : !count ? <p role="alert">Không có chi tiết đang hiện.</p> : error && <p role="alert">{error}</p>}
    <div className={styles.row}>
      <span role="status">{status || (count + " chi tiết · " + selected.length + " file")}</span>
      <Button variant="primary" disabled={!!status || !count || !!broken.length} onClick={run}>
        {status && <Spinner inline />}{directory ? "Lưu STEP" : "Tải xuống STEP"}
      </Button>
    </div>
  </Dialog>;
}

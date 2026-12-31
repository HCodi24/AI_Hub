import { Input } from "@/components/input/input";
import { DialogSurface } from "@/components/surface/surface";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { partSchema, type Part } from "@/lib/cad/mscad";
import { Button } from "@/components/button/button";
import styles from "./primitive-dialog.module.css";

const kinds = { box: "Hộp", cylinder: "Trụ", sphere: "Cầu", cone: "Nón" };
type Kind = keyof typeof kinds;

export function PrimitiveDialog({ close, part, savePart }: {
  close: () => void;
  part?: Part;
  savePart: (part: Part) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [kind, setKind] = useState<Kind>(part?.shape?.kind ?? "box");
  const [error, setError] = useState("");
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => { element.close(); };
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const shape = Object.fromEntries(Array.from(fields, ([key, value]) => [key, Number(value)])
      .filter(([key]) => ["length","width","height","radius"].includes(String(key))));
    const parsed = partSchema.safeParse({
      id: part?.id ?? crypto.randomUUID(), name: fields.get("name"), folder: fields.get("folder"),
      color: fields.get("color"), shape: { kind, ...shape },
      features: part?.features,
      mount: part?.mount, group:part?.group,
      xyz: ["X","Y","Z"].map(key => Number(fields.get(key))), yaw: Number(fields.get("yaw")) * Math.PI / 180,
    });
    if (!parsed.success) return setError("Kiểm tra tên, thư mục và kích thước. Tên không được chứa ký tự dành riêng cho đường dẫn.");
    savePart(parsed.data);
    close();
  }

  function dimension(name: string, label: string, value: number) {
    return <label key={name}>{label}
      <Input type="number" name={name} required min="0.001" max="1000000" step="any"
        defaultValue={part?.shape && name in part.shape ? Number(Reflect.get(part.shape, name)) : value} />
      <span>mm</span>
    </label>;
  }
  return <DialogSurface ref={dialog} className={styles.dialog} aria-label={part ? "Sửa chi tiết" : "Tạo khối 3D"}
    onCancel={event => { event.preventDefault(); close(); }}>
    <form onSubmit={submit}>
      <h2>{part ? "Sửa chi tiết" : "Tạo khối 3D"}</h2>
      <fieldset>
        <div>{(Object.keys(kinds) as Kind[]).map(k =>
          <Button variant="plain" key={k} type="button" aria-pressed={k === kind}
            onClick={() => { setKind(k); setError(""); }}>{kinds[k]}</Button>)}</div>
        {kind === "box" ? <>{dimension("length", "Dài", 100)}{dimension("width", "Rộng", 50)}</> :
          dimension("radius", "Bán kính", 25)}
        {kind !== "sphere" && dimension("height", "Cao", 20)}
        <>
          <label>Tên<Input required name="name" maxLength={80} defaultValue={part?.name ?? "Chi tiết"} /></label>
          <label>Thư mục<Input name="folder" maxLength={80} defaultValue={part?.folder} /></label>
          <label>Màu<Input type="color" name="color" defaultValue={part?.color ?? "#6591c4"} /></label>
          {["X","Y","Z"].map((axis,i) => <label key={axis}>{axis}
            <Input name={axis} type="number" min={-1e7} max={1e7} required step="any" defaultValue={part?.xyz[i] ?? 0} />mm</label>)}
          <label>Xoay Z<Input name="yaw" required type="number" step="any" defaultValue={(part?.yaw ?? 0)*180/Math.PI} />°</label>
        </>
      </fieldset>
      <p>Tọa độ đặt khối theo hệ XYZ của dự án.</p>
      {error && <p role="alert">{error}</p>}
      <footer>
        <Button type="button" onClick={close}>Hủy</Button>
        <Button type="submit">{part ? "Áp dụng" : "Tạo khối"}</Button>
      </footer>
    </form>
  </DialogSurface>;
}

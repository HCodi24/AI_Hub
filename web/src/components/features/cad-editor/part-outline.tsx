import type { ReactNode } from "react";
import { AlertCircle, Box, Copy, FlipHorizontal2, Layers, Pencil, Plus, Radius, RotateCw, Scissors, Slash, Spline, Square } from "lucide-react";
import { Button } from "@/components/button/button";
import type { Feature, Part, Sketch } from "@/lib/cad/mscad";
import styles from "./project-pane.module.css";

const shapeNames = { box: "Hộp", cylinder: "Trụ", cone: "Nón", sphere: "Cầu" } as const;

const featureMeta: Record<Feature["kind"], { name: string; tone: "add" | "cut" | "finish" | "transform"; icon: ReactNode }> = {
  extrude: { name: "Đùn khối", tone: "add", icon: <Box size={13} aria-hidden="true" /> },
  fuse: { name: "Cộng khối", tone: "add", icon: <Plus size={13} aria-hidden="true" /> },
  revolve: { name: "Xoay khối", tone: "add", icon: <RotateCw size={13} aria-hidden="true" /> },
  loft: { name: "Nối tiết diện", tone: "add", icon: <Layers size={13} aria-hidden="true" /> },
  sweep: { name: "Quét đường dẫn", tone: "add", icon: <Spline size={13} aria-hidden="true" /> },
  curvedrod: { name: "Thanh cong", tone: "add", icon: <Spline size={13} aria-hidden="true" /> },
  curvedcut: { name: "Khoét cong", tone: "cut", icon: <Spline size={13} aria-hidden="true" /> },
  cut: { name: "Cắt đùn", tone: "cut", icon: <Scissors size={13} aria-hidden="true" /> },
  revolvecut: { name: "Khoét xoay", tone: "cut", icon: <RotateCw size={13} aria-hidden="true" /> },
  common: { name: "Giữ phần giao", tone: "cut", icon: <Layers size={13} aria-hidden="true" /> },
  shell: { name: "Tạo vỏ", tone: "cut", icon: <Square size={13} aria-hidden="true" /> },
  fillet: { name: "Bo cạnh", tone: "finish", icon: <Radius size={13} aria-hidden="true" /> },
  chamfer: { name: "Vát cạnh", tone: "finish", icon: <Slash size={13} aria-hidden="true" /> },
  pattern: { name: "Nhân bản", tone: "transform", icon: <Copy size={13} aria-hidden="true" /> },
  mirror: { name: "Đối xứng", tone: "transform", icon: <FlipHorizontal2 size={13} aria-hidden="true" /> },
  ring: { name: "Xếp vòng", tone: "transform", icon: <RotateCw size={13} aria-hidden="true" /> },
  symmetry: { name: "Đối xứng giữ gốc", tone: "transform", icon: <FlipHorizontal2 size={13} aria-hidden="true" /> },
};

function shapeSummary(shape: NonNullable<Part["shape"]>) {
  if (shape.kind === "box") return `${shape.length}×${shape.width}×${shape.height} mm`;
  if (shape.kind === "sphere") return `R${shape.radius} mm`;
  return `R${shape.radius} · ${shape.height} mm`;
}

export function PartOutline({
  part,
  sketches,
  failedStep,
  onEditShape,
  onEditFeature,
  onOpenSketch,
}: {
  part: Part;
  sketches: Sketch[];
  failedStep?: number;
  onEditShape: (part: Part) => void;
  onEditFeature: (part: Part, step: number) => void;
  onOpenSketch: (sketchId: string) => void;
}) {
  return <div className={styles.outlineBody} data-history={part.id}>
    <div className={styles.outlineOrigin}>
      <span>Gốc tọa độ</span>
      <code>{part.xyz.join(", ")} mm</code>
    </div>
    {part.shape && <section className={styles.outlineStep}>
      <Button variant="plain" type="button" className={styles.outlineFeature} onClick={() => onEditShape(part)}
        title={`Khối gốc · ${shapeNames[part.shape.kind]} · ${shapeSummary(part.shape)}`}>
        <span className={styles.outlineIndex}>00</span>
        <span className={styles.outlineIcon} data-tone="add"><Box size={13} aria-hidden="true" /></span>
        <span className={styles.outlineName}>Khối gốc · {shapeNames[part.shape.kind]}</span>
        <small className={styles.outlineMeta}>{shapeSummary(part.shape)}</small>
      </Button>
    </section>}
    {part.features?.map((f, i, list) => {
      const n = list.slice(0, i + 1).filter(x => x.kind === f.kind).length;
      const meta = featureMeta[f.kind];
      const label = `${meta.name} ${String(n).padStart(2, "0")}`;
      const dimension = f.kind === "pattern" ? `${f.count}× · ${f.value} mm` :
        f.kind === "revolve" || f.kind === "revolvecut" ? `${f.value}°` : f.kind === "mirror" || f.kind === "symmetry" ? ["YZ", "XZ", "XY"][f.axis] : f.kind === "ring" ? `${f.count}× · ${f.value}°` :
        f.support === "through" ? `Xuyên · ${Math.abs(list[0].value)} mm` :
        ["loft", "sweep", "curvedrod", "curvedcut"].includes(f.kind) ? "" : `${f.kind === "fillet" ? "R" : ""}${f.value} mm`;
      const detail = (f.support === "end" ? "Mặt cuối · " : "") + dimension;
      const failed = failedStep === i + 1;
      const childSketches = [f.sketch, f.second]
        .map(ref => sketches.find(item => item.id === ref))
        .filter((item): item is Sketch => Boolean(item));
      const stepTitle = [`Bước ${i + 1}`, label, detail, f.suppressed ? "tạm ẩn" : "", failed ? "lỗi" : ""].filter(Boolean).join(" · ");
      return <section key={i} className={styles.outlineStep} data-failed={failed || undefined} data-suppressed={f.suppressed || undefined}>
        <Button variant="plain" type="button" className={styles.outlineFeature} onClick={() => onEditFeature(part, i)} title={stepTitle}>
          <span className={styles.outlineIndex}>{String(i + 1).padStart(2, "0")}</span>
          <span className={styles.outlineIcon} data-tone={meta.tone}>
            {failed ? <AlertCircle size={13} aria-hidden="true" /> : meta.icon}
          </span>
          <span className={styles.outlineName}>{label}</span>
          {failed ? <span className={styles.outlineFailTag}>Lỗi</span> :
            f.suppressed ? <span className={styles.outlineMutedTag}>Tạm ẩn</span> :
            detail && <small className={styles.outlineMeta}>{detail}</small>}
        </Button>
        {childSketches.length > 0 && <div className={styles.outlineChildren}>
          {childSketches.map(s => (
            <Button variant="plain" type="button" key={s.id} className={styles.outlineSketch} onClick={() => onOpenSketch(s.id)}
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

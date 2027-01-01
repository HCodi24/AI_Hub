import type { StepGroup } from "@/lib/cad/assembly-parts";
import type { ProjectStream } from "@/lib/cad/geometry-cache";
import { stepPlaneGap } from "@/lib/cad/load-model";
import { isLocalModelPath, localModelDisplayName } from "@/lib/cad/local-model-cache";
import type { PickedFace } from "@/lib/cad/model-viewer";
import { previewText as t } from "@/text/preview";
import { fmt, fmtNormal } from "./model-inspector";
import type { LoadState } from "./model-pane-store";

export type PairMeasure = {
  dist: number;
  dx: number;
  dy: number;
  dz: number;
  planeDist: number | null;
  analytic: boolean;
};

export function computePairMeasure(picked: PickedFace[]): PairMeasure | null {
  if (picked.length !== 2) return null;
  const [a, b] = picked;
  const dist = a.point.distanceTo(b.point);
  const dx = Math.abs(b.point.x - a.point.x);
  const dy = Math.abs(b.point.y - a.point.y);
  const dz = Math.abs(b.point.z - a.point.z);
  const gap = stepPlaneGap(a.surface, b.surface);
  const parallel = a.normal && b.normal && Math.abs(a.normal.dot(b.normal)) > 0.999999;
  const planeDist = gap ?? (parallel && a.normal && !(a.surface?.plane && b.surface?.plane)
    ? Math.abs(b.point.clone().sub(a.point).dot(a.normal)) : null);
  return { dist, dx, dy, dz, planeDist, analytic: gap !== null };
}

export function buildSelectionPayload({
  path,
  unit,
  state,
  picked,
  pairMeasure,
  project,
  groups,
}: {
  path: string;
  unit: string;
  state: LoadState;
  picked: PickedFace[];
  pairMeasure: PairMeasure | null;
  project?: ProjectStream | null;
  groups: StepGroup[];
}) {
  const isLocal = isLocalModelPath(path);
  const fileName = localModelDisplayName(path);
  const suffix = unit ? ` ${unit}` : "";
  const lines = [`Mô hình 3D: ${isLocal ? fileName : path}`];
  lines.push("- B-Rep: tính từ hình học STEP. Dấu ≈: gần đúng theo lưới hiển thị.");
  if (state.status === "ready") {
    lines.push(`- Kích thước tổng: ≈ ${fmt(state.size[0])} × ${fmt(state.size[1])} × ${fmt(state.size[2])}${suffix} (${state.parts} chi tiết)`);
  }
  picked.forEach((face, idx) => {
    const part = project?.items[groups.findIndex(g => g.parts.some(p => p.index === face.mesh))]?.part;
    if (part) lines.push("- Part ID: " + part.id);
    const label = t.model.faceLabel(face.brep, face.face);
    const normalText = face.normal
      ? `pháp tuyến (${fmtNormal(face.normal.x)}, ${fmtNormal(face.normal.y)}, ${fmtNormal(face.normal.z)})`
      : t.model.curved;
    lines.push(
      `- Lựa chọn ${idx + 1}: ${face.part} · ${label}${face.surface ? " · STEP #" + face.surface.id : ""} · diện tích ${face.surface?.area != null ? "B-Rep " : "≈ "}${fmt(face.area)}${unit ? ` ${unit}²` : ""} · ≈ ${normalText} · điểm ≈ (${fmt(face.point.x)}, ${fmt(face.point.y)}, ${fmt(face.point.z)})`,
    );
    if (face.surface?.diameter) lines.push(`- Đường kính B-Rep: Ø${fmt(face.surface.diameter)}${suffix}`);
  });
  if (pairMeasure) {
    lines.push(`- Khoảng cách giữa 2 điểm: ≈ ${fmt(pairMeasure.dist)}${suffix} (ΔX ${fmt(pairMeasure.dx)}, ΔY ${fmt(pairMeasure.dy)}, ΔZ ${fmt(pairMeasure.dz)})`);
    if (pairMeasure.planeDist !== null) {
      lines.push(`- Khoảng cách vuông góc giữa 2 mặt song song: ${pairMeasure.analytic ? "B-Rep " : "≈ "}${fmt(pairMeasure.planeDist)}${suffix}`);
    }
  }
  const label = picked.length === 2 && pairMeasure
    ? `${fileName} · Đo ${pairMeasure.analytic ? "" : "≈ "}${fmt(pairMeasure.planeDist ?? pairMeasure.dist)}${suffix}`
    : `${fileName} · ${t.model.faceLabel(picked[0].brep, picked[0].face)}`;
  return { label, text: lines.join("\n") };
}

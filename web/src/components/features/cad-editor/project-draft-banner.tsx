import type { ReactNode } from "react";
import { Button } from "@/components/button/button";
import type { DimensionMismatch } from "@/lib/cad/cad-program";
import type { Part, PartIssue, Project } from "@/lib/cad/mscad";
import type { ProjectStream } from "@/lib/cad/geometry-cache";
import styles from "./project-pane.module.css";

type Props = {
  doc: Project;
  builtItemsCount?: number;
  builtPartIds?: Set<string>;
  mismatch?: DimensionMismatch;
  compact: boolean;
  correction?: DimensionMismatch["correction"];
  issues: PartIssue[];
  fixedCut?: Project;
  pending: boolean;
  fitDraft: boolean;
  saving: boolean;
  complete: boolean;
  selected?: Part;
  focusIssueId?: string;
  fallback?: ProjectStream["fallback"];
  onRebuild: () => void;
  onApplyFixedCut: (next: Project, partId: string) => void;
  onToggleKeepDraft: () => void;
  onApplyCorrection: (part: Part) => void;
  onFinishDraft: (discard: boolean) => void;
  onFocusPart: (partId: string) => void;
  renderOutline: (partId: string) => ReactNode;
};

export function ProjectDraftBanner({
  doc,
  builtItemsCount,
  builtPartIds,
  mismatch,
  compact,
  correction,
  issues,
  fixedCut,
  pending,
  fitDraft,
  saving,
  complete,
  selected,
  focusIssueId,
  fallback,
  onRebuild,
  onApplyFixedCut,
  onToggleKeepDraft,
  onApplyCorrection,
  onFinishDraft,
  onFocusPart,
  renderOutline,
}: Props) {
  return <div className={styles.partial}>
    <div className={styles.row}>
      <strong role="status">Bản nháp · {builtItemsCount !== undefined ? `Đã dựng ${builtItemsCount}/${doc.parts.length} chi tiết` : "Đang dựng…"}
        {mismatch && " · Chưa đạt kích thước"}
        {issues.some(i => i.assembly) && " · Chưa đạt lắp ráp"}
      </strong>
      {issues.length > 0 && <Button size="sm" onClick={onRebuild}>Thử lại</Button>}
      {fixedCut && selected && <Button size="sm" title="Giữ nguyên Sketch và chiều sâu, bỏ liên kết mặt cuối trong bản nháp"
        onClick={() => onApplyFixedCut(fixedCut, selected.id)}>
        Thử cắt trên mặt phẳng cố định
      </Button>}
      {pending && <>
        {mismatch && <Button size="sm" onClick={onToggleKeepDraft}>{compact ? "Xem sai lệch" : "Giữ nháp và chỉnh sửa"}</Button>}
        {!compact && correction && <Button size="sm" disabled={saving} onClick={() => onApplyCorrection(correction.part)}>{correction.label}</Button>}
        <Button size="sm" disabled={saving} onClick={() => onFinishDraft(true)}>Bỏ bản nháp</Button>
        <Button size="sm" disabled={saving || !complete || !selected} onClick={() => onFinishDraft(false)}>Áp dụng bản đã sửa</Button>
      </>}
    </div>
    {!compact && !!mismatch?.details.length && <ul>{mismatch.details.map(({ part, axes, gap }) => <li key={part.id}>
      <Button variant="plain" type="button" aria-pressed={focusIssueId === part.id} onClick={() => onFocusPart(part.id)}>
        <strong>{part.name}</strong>{axes && " · Biên " + axes}
        {gap > 0.05 && " · Cách chi tiết gần nhất ít nhất " + (Math.floor(gap * 100) / 100) + " mm"}
      </Button>
    </li>)}</ul>}
    {issues.length > 0 && <>
      <p>{fitDraft ? "Có thể lưu nháp .mscad. Cần xử lý lỗi lắp ráp trước khi xuất STEP." : "Chưa thể xuất STEP hoặc lưu tệp .mscad. Chọn chi tiết để sửa."}</p>
      <ul>{issues.map(({ part, status, error }) => <li key={part.id}>
        <Button variant="plain" type="button" aria-pressed={selected?.id === part.id} onClick={() => onFocusPart(part.id)}>
          <strong>{status === "failed" ? "Lỗi" : "Đang chờ"} · {part.name}</strong> — {error.message}
          {fallback?.part.id === part.id && <strong> · {fallback.step === undefined ? "Đang xem bản đã lưu" : "Chỉ xem đến bước " + fallback.step}</strong>}
        </Button>
        {selected?.id === part.id && !builtPartIds?.has(part.id) && renderOutline(part.id)}
      </li>)}</ul>
    </>}
  </div>;
}

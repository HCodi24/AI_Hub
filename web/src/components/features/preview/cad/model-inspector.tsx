"use client";

import { useContext, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Send, X } from "lucide-react";
import { Button } from "@/components/button/button";
import { IconButton } from "@/components/icon-button/icon-button";
import type { PickedFace } from "@/lib/cad/model-viewer";
import { previewText as t } from "@/text/preview";
import { ModelWorkspace } from "./model-workspace";
import styles from "./model-pane.module.css";

export const fmt = (value: number) => Number(value.toFixed(2)).toString();
export const fmtNormal = (value: number) => Number((Math.abs(value) < 1e-4 ? 0 : value).toFixed(3)).toString();

export type PairMeasure = {
  dist: number;
  dx: number;
  dy: number;
  dz: number;
  planeDist: number | null;
  analytic: boolean;
};

function SelectionCard({ children }: { children: ReactNode }) {
  const workspace = useContext(ModelWorkspace);
  const card = <div className={styles.inspector}>{children}</div>;
  if (!workspace || workspace.mode === "split") return card;
  return workspace.inspectorSlot && createPortal(card, workspace.inspectorSlot);
}

export function ModelInspector({ single, pairMeasure, unit, unitSuffix, expanded, spread, canSketch, onSketchFace, onSendToChat, onClear }: {
  single: PickedFace | null;
  pairMeasure: PairMeasure | null;
  unit: string;
  unitSuffix: string;
  expanded: boolean | null | undefined;
  spread: number;
  canSketch: boolean;
  onSketchFace: (face: PickedFace) => void;
  onSendToChat: () => void;
  onClear: () => void;
}) {
  return (
    <SelectionCard>
      <div className={styles.inspectorMeta}>
        {single && (
          <>
            <span className={styles.inspectorTitle} title={single.part}>
              {single.surface?.diameter && <>Ø{fmt(single.surface.diameter)}{unitSuffix} · B-Rep · </>}
              {expanded ? <>{t.model.faceLabel(single.brep, single.face)} · {single.part}</>
                : <>{single.part} · {t.model.faceLabel(single.brep, single.face)}</>}
            </span>
            <span className={styles.inspectorDetail}>
              {t.model.area((single.surface?.area != null ? "" : "≈ ") + fmt(single.area), unit)}
              {single.surface?.area != null && " (B-Rep)"} ·{" "}
              {single.normal
                ? t.model.normal(fmtNormal(single.normal.x), fmtNormal(single.normal.y), fmtNormal(single.normal.z))
                : t.model.curved}
              {" · ≈ "}
              {fmt(single.size.x)} × {fmt(single.size.y)} × {fmt(single.size.z)}{unitSuffix}
            </span>
          </>
        )}
        {pairMeasure && (
          <>
            <span className={styles.inspectorTitle}>
              {pairMeasure.planeDist !== null
                ? t.model.planeDistance((pairMeasure.analytic ? "" : "≈ ") + fmt(pairMeasure.planeDist), unit) + (pairMeasure.analytic ? " (B-Rep)" : "")
                : t.model.distance("≈ " + fmt(pairMeasure.dist), unit)}
            </span>
            <span className={styles.inspectorDetail}>
              {pairMeasure.planeDist !== null && `${t.model.distance("≈ " + fmt(pairMeasure.dist), unit)} · `}
              ≈ ΔX {fmt(pairMeasure.dx)} · ΔY {fmt(pairMeasure.dy)} · ΔZ {fmt(pairMeasure.dz)}{unitSuffix}
            </span>
          </>
        )}
      </div>
      <div className={styles.inspectorActions}>
        {canSketch && single?.normal && single.brep && !spread && <Button size="sm" onClick={() => onSketchFace(single)}>Vẽ trên mặt</Button>}
        {expanded ? <IconButton type="button" size="sm" onClick={onSendToChat}
          aria-label={t.model.sendToChat} title={t.model.sendToChat}>
          <Send size={15} />
        </IconButton> : <Button size="sm" onClick={onSendToChat}>
          <Send size={13} aria-hidden="true" /> {t.model.sendToChat}
        </Button>}
        <IconButton
          type="button"
          size="sm"
          aria-label={t.model.clearPick}
          title={t.model.clearPick}
          onClick={onClear}
        >
          <X size={14} />
        </IconButton>
      </div>
    </SelectionCard>
  );
}

"use client";

import type { RefObject } from "react";
import { X } from "lucide-react";
import { Button } from "@/components/button/button";
import { Dropdown } from "@/components/select/select";
import type { ModelViewer, ViewDirection } from "@/lib/cad/model-viewer";
import orientStyles from "./model-orientation.module.css";
import styles from "./model-pane.module.css";

function focusSelector(node: HTMLDivElement | null) {
  node?.focus({ preventScroll: true });
}

const quickDirections: ViewDirection[] = [[0, 0, 1], [0, 0, -1], [-1, 0, 0], [1, 0, 0], [0, 1, 0], [0, -1, 0]];

function directionName([x, y, z]: ViewDirection) {
  return [z && (z > 0 ? "Trước" : "Sau"), x && (x > 0 ? "Phải" : "Trái"), y && (y > 0 ? "Trên" : "Dưới")].filter(Boolean).join(" · ");
}

export function OrientationOverlay({ orientation, previewDirection, setPreviewDirection, previewCanvas, onClose }: {
  orientation: NonNullable<ReturnType<ModelViewer["beginOrientation"]>>;
  previewDirection: ViewDirection;
  setPreviewDirection: (direction: ViewDirection) => void;
  previewCanvas: RefObject<HTMLCanvasElement | null>;
  onClose: (direction?: ViewDirection) => void;
}) {
  return (
    <div data-orientation className={orientStyles.orientation} role="dialog" aria-label="Chọn hướng nhìn"
      tabIndex={-1} ref={focusSelector}>
      <svg viewBox="-2 -2 4 4" aria-hidden="true" onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}>
        {orientation.faces.filter(face => face.visible).sort((a, b) => Number(b.wing) - Number(a.wing)).map(({ points, direction, wing }) => (
          <polygon key={direction.join()} points={points} data-wing={wing} data-axes={direction.filter(Boolean).length} onClick={() => onClose(direction)}
            onPointerEnter={() => setPreviewDirection(direction)}>
            <title>{directionName(direction)}</title>
          </polygon>
        ))}
      </svg>
      <div className={orientStyles.viewPreview}>
        <strong>{directionName(previewDirection)}</strong>
        <canvas ref={previewCanvas} width={512} height={512} aria-label="Xem trước hướng nhìn" />
        <span>Bấm vào mặt để đổi hướng nhìn</span>
      </div>
      <div className={orientStyles.viewPalette}>
        <div>
          <strong>Hướng nhìn</strong>
          <Button variant="plain" type="button" className={styles.chipBtn} title="Đóng (Esc)" aria-label="Đóng (Esc)" onClick={() => onClose()}><X size={16} /></Button>
        </div>
        <div>
          {quickDirections.map(direction => (
            <Button variant="plain" type="button" key={direction.join()} className={styles.chipBtn} onPointerEnter={() => setPreviewDirection(direction)}
              onFocus={() => setPreviewDirection(direction)} onClick={() => onClose(direction)}>{directionName(direction)}</Button>
          ))}
          <Button variant="plain" type="button" className={styles.chipBtn} onPointerEnter={() => setPreviewDirection([1, 1, 1])}
            onFocus={() => setPreviewDirection([1, 1, 1])} onClick={() => onClose([1, 1, 1])}>Đẳng trục</Button>
        </div>
        <Dropdown aria-label="Tất cả hướng nhìn" defaultValue="" onChange={event => onClose(orientation.faces[Number(event.target.value)].direction)}>
          <option disabled value="">Tất cả 26 hướng</option>
          {orientation.faces.map(({ direction }, index) => <option key={index} value={index}>{directionName(direction)}</option>)}
        </Dropdown>
      </div>
    </div>
  );
}

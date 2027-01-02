import { useId, type ReactNode } from "react";
import { ArrowLeftRight, Compass, Group, Layers, Maximize2, RotateCcw, RotateCw, Ruler, Scissors } from "lucide-react";
import { Button } from "@/components/button/button";
import { Switch } from "@/components/button/switch";
import { Input } from "@/components/input/input";
import { Dropdown } from "@/components/select/select";
import { Toolbar } from "@/components/surface/surface";
import type { ProjectStream } from "@/lib/cad/geometry-cache";
import type { DisplayMode, SectionAxis, ViewPreset } from "@/lib/cad/model-viewer";
import { previewText as t } from "@/text/preview";
import { DisplayTools } from "./display-tools";
import type { LoadState } from "./model-pane-store";
import styles from "./model-pane.module.css";

function DisplayToggles({
  edges,
  keepSharp,
  onToggleEdges,
  onToggleSharp,
}: {
  edges: boolean;
  keepSharp: boolean;
  onToggleEdges: () => void;
  onToggleSharp: () => void;
}) {
  const edgesId = useId();
  const sharpId = useId();
  return <>
    <div className={styles.settingRow} title={t.model.edgesTitle}>
      <label htmlFor={edgesId}>Đường viền cạnh</label>
      <Switch id={edgesId} className={styles.menuSwitch} checked={edges} onChange={onToggleEdges} />
    </div>
    <div className={styles.settingRow} title={t.model.keepSharpTitle}>
      <label htmlFor={sharpId}>Giữ nét khi xoay</label>
      <Switch id={sharpId} className={styles.menuSwitch} checked={keepSharp} onChange={onToggleSharp} />
    </div>
  </>;
}

type Props = {
  state: LoadState;
  project?: ProjectStream | null;
  loadingProject: boolean;
  emptyProject: boolean;
  previewing?: boolean;
  hasFallback: boolean;
  exploded: boolean;
  mode: DisplayMode;
  background: string;
  edges: boolean;
  keepSharp: boolean;
  measureMode: boolean;
  tool: "section" | "explode" | null;
  axis: SectionAxis;
  cut: number;
  reverse: boolean;
  spread: number;
  byGroup: boolean;
  clusterCount: number;
  onBack?: () => void;
  cadTools?: ReactNode;
  cadSettings?: ReactNode;
  historyTools?: ReactNode;
  onSetView: (preset: ViewPreset) => void;
  onChangeMode: (mode: DisplayMode) => void;
  onChangeBackground: (background: string) => void;
  onOpenOrientation: () => void;
  onToggleEdges: () => void;
  onToggleSharp: () => void;
  onToggleMeasure: () => void;
  onChangeTool: (next: "section" | "explode" | null) => void;
  onReload: () => void;
  onChangeAxis: (axis: SectionAxis) => void;
  onToggleReverse: () => void;
  onToggleByGroup: () => void;
  onChangeCut: (value: number) => void;
  onChangeSpread: (value: number) => void;
};

export function renderModelToolbar({
  state,
  project,
  loadingProject,
  emptyProject,
  previewing,
  hasFallback,
  exploded,
  mode,
  background,
  edges,
  keepSharp,
  measureMode,
  tool,
  onBack,
  cadTools,
  cadSettings,
  historyTools,
  onSetView,
  onChangeMode,
  onChangeBackground,
  onOpenOrientation,
  onToggleEdges,
  onToggleSharp,
  onToggleMeasure,
  onChangeTool,
  onReload,
}: Omit<Props, "axis" | "cut" | "reverse" | "spread" | "byGroup" | "clusterCount" | "onChangeAxis" | "onToggleReverse" | "onToggleByGroup" | "onChangeCut" | "onChangeSpread">) {
  return (
    <Toolbar className={styles.floatingBar} data-cad={!!cadTools || undefined}>
      <div data-glass="preview-chrome" className={styles.pillGroup} role="group" aria-label={t.model.fit}>
        {onBack && <>
          <Button variant="plain" type="button" className={styles.chipBtn} title="Về danh sách MSCAD" aria-label="Về danh sách MSCAD" onClick={onBack}>
            {/* eslint-disable-next-line @next/next/no-img-element -- the small app mark, as in the sidebar */}
            <img src="/app/brand/mutis-logo.svg" width={16} height={16} alt="" />
          </Button>
          <span className={styles.divider} data-collapse="fit" aria-hidden="true" />
        </>}
        {historyTools}
        {historyTools && <span className={styles.divider} aria-hidden="true" />}
        <Button variant="plain" type="button" className={styles.chipBtn} data-collapse={onBack ? "fit" : undefined} title={t.model.fit} onClick={() => onSetView("iso")}>
          <Maximize2 size={13} aria-hidden="true" />
          <span>{t.model.fit}</span>
        </Button>
        <span className={styles.divider} data-collapse="compass" aria-hidden="true" />
        <Button variant="plain" type="button" className={styles.chipBtn} data-collapse="views" onClick={() => onSetView("top")}>{t.model.top}</Button>
        <Button variant="plain" type="button" className={styles.chipBtn} data-collapse="views" onClick={() => onSetView("front")}>{t.model.front}</Button>
        <Button variant="plain" type="button" className={styles.chipBtn} data-collapse="views" onClick={() => onSetView("right")}>{t.model.right}</Button>
        <Button variant="plain" type="button" className={styles.chipBtn} data-collapse="compass" title="Hướng nhìn (Space)" aria-label="Hướng nhìn (Space)"
          disabled={state.status !== "ready"} onClick={onOpenOrientation}><Compass size={15} /></Button>
      </div>

      {cadTools}
      <DisplayTools
        cad={!!cadTools}
        cadSettings={cadSettings}
        mode={
          <Dropdown className={styles.displaySelect} value={mode} title="Chế độ hiển thị" aria-label="Chế độ hiển thị"
            onChange={event => onChangeMode(event.target.value as DisplayMode)}>
            <option>Original</option>
            <option>CAD</option>
            <option>Studio</option>
          </Dropdown>}
        background={
          <Dropdown className={styles.displaySelect} value={background} title="Nền mô hình" aria-label="Nền mô hình"
            onChange={event => onChangeBackground(event.target.value)}>
            <option value="auto">Tự động</option>
            <option value="light">Sáng</option>
            <option value="dark">Tối</option>
            <option value="gradient">Chuyển sắc</option>
          </Dropdown>}
        detail={
          <DisplayToggles
            edges={edges}
            keepSharp={keepSharp}
            onToggleEdges={onToggleEdges}
            onToggleSharp={onToggleSharp}
          />}
        measure={
          <Button variant="plain"
            type="button"
            className={styles.chipBtn}
            aria-pressed={measureMode}
            disabled={loadingProject || emptyProject || previewing || hasFallback || exploded}
            title={t.model.measureTitle}
            onClick={onToggleMeasure}
          >
            <Ruler size={13} aria-hidden="true" />
            <span>{t.model.measure}</span>
          </Button>}
        section={(state.status === "ready" || loadingProject) && <>
          <Button variant="plain" type="button" disabled={loadingProject || emptyProject} className={styles.chipBtn} aria-pressed={tool === "section"}
            title="Mặt cắt hiển thị" onClick={() => onChangeTool(tool === "section" ? null : "section")}>
            <Scissors size={13} aria-hidden="true" /> <span>Cắt</span>
          </Button>
          {(state.status === "ready" ? state.parts > 1 : (project?.total ?? 0) > 1) && <Button variant="plain" type="button" disabled={loadingProject} className={styles.chipBtn} aria-pressed={tool === "explode"}
            title="Tách cụm để xem" onClick={() => onChangeTool(tool === "explode" ? null : "explode")}>
            <Layers size={13} aria-hidden="true" /> <span>Tách</span>
          </Button>}
        </>}
        reload={<Button variant="plain"
          type="button"
          className={`${styles.chipBtn} ${styles.menuReloadBtn}`}
          aria-label={t.model.reload}
          title={t.model.reload}
          onClick={onReload}
        >
          <RotateCw size={14} aria-hidden="true" /><span>Tải lại mô hình</span>
        </Button>}
      />
    </Toolbar>
  );
}

export function ModelViewTools({
  tool,
  axis,
  cut,
  reverse,
  spread,
  byGroup,
  clusterCount,
  onChangeAxis,
  onToggleReverse,
  onToggleByGroup,
  onChangeCut,
  onChangeSpread,
  onChangeTool,
}: Pick<Props, "axis" | "cut" | "reverse" | "spread" | "byGroup" | "clusterCount" | "onChangeAxis" | "onToggleReverse" | "onToggleByGroup" | "onChangeCut" | "onChangeSpread" | "onChangeTool"> & { tool: "section" | "explode" }) {
  return (
    <div data-glass="preview-chrome" className={styles.viewTools} role="group" aria-label={tool === "section" ? "Mặt cắt" : "Tách cụm"}>
      {tool === "section" ? <>
        {(["x", "y", "z"] as const).map(a => (
          <Button variant="plain" key={a} type="button" className={styles.chipBtn} aria-pressed={axis === a}
            onClick={() => onChangeAxis(a)}>{a.toUpperCase()}</Button>
        ))}
        <Button variant="plain" type="button" className={`${styles.chipBtn} ${styles.viewIconBtn}`} aria-pressed={reverse}
          title="Đảo hướng mặt cắt" aria-label="Đảo hướng mặt cắt"
          onClick={onToggleReverse}><ArrowLeftRight size={14} aria-hidden="true" /></Button>
      </> : clusterCount > 1 && (
        <Button variant="plain" type="button" className={`${styles.chipBtn} ${styles.viewIconBtn}`} aria-pressed={byGroup}
          title="Tách theo nhóm" aria-label="Tách theo nhóm"
          onClick={onToggleByGroup}><Group size={14} aria-hidden="true" /></Button>
      )}
      <label>
        <Input type="range" min={0} max={100} value={tool === "section" ? cut : spread}
          aria-label={tool === "section" ? "Vị trí mặt cắt" : "Mức tách cụm"}
          onChange={event => {
            if (tool === "section") onChangeCut(event.target.valueAsNumber);
            else onChangeSpread(event.target.valueAsNumber);
          }} />
        <output>{tool === "section" ? cut : spread}%</output>
      </label>
      <Button variant="plain" type="button" className={`${styles.chipBtn} ${styles.viewIconBtn}`}
        title="Hoàn nguyên" aria-label="Hoàn nguyên"
        onClick={() => onChangeTool(null)}><RotateCcw size={14} aria-hidden="true" /></Button>
    </div>
  );
}

import { type FormEvent, type RefObject } from "react";
import { ExternalLink, FlaskConical, Minus, Moon, MoreHorizontal, MousePointerClick, Plus, RotateCw, Sun, X } from "lucide-react";
import { Button } from "@/components/button/button";
import { IconButton } from "@/components/icon-button/icon-button";
import { Input } from "@/components/input/input";
import { previewText as t } from "@/text/preview";
import styles from "../preview-panel.module.css";
import { demoSize, VIEWPORTS, ZOOM_STEPS, type ViewportMode } from "./preview-utils";
import { ServerStatus } from "./server-status";

type DemoFilesInfo = {
  files: number;
  bytes: number;
  dirs: { path: string }[];
};

function ZoomControls({
  className,
  zoom,
  onZoomBy,
  onZoomReset,
}: {
  className: string;
  zoom: number;
  onZoomBy: (direction: 1 | -1) => void;
  onZoomReset: () => void;
}) {
  return <div className={className} role="group" aria-label={t.zoomReset}>
    <IconButton type="button" size="sm" className={styles.zoomBtn} aria-label={t.zoomOut} title={t.zoomOut}
      disabled={zoom <= ZOOM_STEPS[0]} onClick={() => onZoomBy(-1)}><Minus size={14} /></IconButton>
    <Button variant="plain" type="button" className={styles.zoomValue} aria-label={t.zoomReset} title={t.zoomReset}
      onClick={onZoomReset}>{Math.round(zoom * 100)}%</Button>
    <IconButton type="button" size="sm" className={styles.zoomBtn} aria-label={t.zoomIn} title={t.zoomIn}
      disabled={zoom >= ZOOM_STEPS[ZOOM_STEPS.length - 1]} onClick={() => onZoomBy(1)}><Plus size={14} /></IconButton>
  </div>;
}

export function BrowserBar({
  barRef,
  moreMenuRef,
  moreMenuId,
  address,
  folder,
  dev,
  draft,
  safe,
  expanded,
  viewport,
  zoom,
  webTest,
  testing,
  picking,
  pickerReady,
  componentPage,
  previewTheme,
  hasDemo,
  demoFiles,
  removingDemo,
  collapseSecondary,
  collapseDemo,
  onSubmit,
  onDraftChange,
  onServerUp,
  onRemoveDemo,
  onViewportChange,
  onZoomBy,
  onZoomReset,
  onToggleTest,
  onPick,
  onTogglePreviewTheme,
  onHideMoreMenu,
}: {
  barRef: RefObject<HTMLFormElement | null>;
  moreMenuRef: RefObject<HTMLDivElement | null>;
  moreMenuId: string;
  address: URL | null;
  folder: string;
  dev: boolean;
  draft: string;
  safe: string | null;
  expanded: boolean;
  viewport: ViewportMode;
  zoom: number;
  webTest: boolean;
  testing: boolean;
  picking: boolean;
  pickerReady: boolean;
  componentPage: boolean;
  previewTheme: "light" | "dark";
  hasDemo: boolean;
  demoFiles?: DemoFilesInfo;
  removingDemo: boolean;
  collapseSecondary: boolean;
  collapseDemo: boolean;
  onSubmit: (event: FormEvent) => void;
  onDraftChange: (value: string) => void;
  onServerUp: () => void;
  onRemoveDemo: () => void;
  onViewportChange: (mode: ViewportMode) => void;
  onZoomBy: (direction: 1 | -1) => void;
  onZoomReset: () => void;
  onToggleTest: () => void;
  onPick: () => void;
  onTogglePreviewTheme: () => void;
  onHideMoreMenu: () => void;
}) {
  return <form ref={barRef} data-glass="preview-chrome" className={styles.bar} onSubmit={onSubmit}>
    <div className={styles.address}>
      <ServerStatus key={address?.origin} address={address} folder={folder} dev={dev} onUp={onServerUp} />
      <Input aria-label={t.url} value={draft} placeholder={t.placeholder} title={draft || t.urlExamples}
        onChange={event => onDraftChange(event.target.value)} spellCheck={false} />
      <IconButton type="submit" size="sm" className={styles.reload} aria-label={t.reload}><RotateCw size={16} /></IconButton>
    </div>
    {hasDemo && !collapseDemo && demoFiles && <Button variant="plain" type="button" className={styles.demoChip}
      disabled={removingDemo}
      title={`${t.demoFiles(demoFiles.files, demoSize(demoFiles.bytes))}\n${demoFiles.dirs.map(dir => dir.path).join("\n")}\n${t.removeDemo}`}
      aria-label={`${t.removeDemo} (${t.demoFiles(demoFiles.files, demoSize(demoFiles.bytes))})`}
      onClick={onRemoveDemo}>
      <span>Demo {demoFiles.files}</span>
      <X size={12} aria-hidden="true" />
    </Button>}
    <div className={styles.barControls}>
      {expanded && <div className={styles.viewportSwitch} role="group" aria-label={t.viewportGroup}>
        {VIEWPORTS.map(item => {
          const Icon = item.icon;
          const selected = viewport === item.id;
          return <IconButton key={item.id} type="button" size="sm" className={styles.viewportBtn}
            aria-label={item.label} title={item.label} aria-pressed={selected}
            onClick={() => onViewportChange(item.id)}>
            <Icon size={15} />
          </IconButton>;
        })}
      </div>}
      {!collapseSecondary && (
        <ZoomControls className={styles.zoom} zoom={zoom} onZoomBy={onZoomBy} onZoomReset={onZoomReset} />
      )}
      {componentPage && !collapseSecondary && (
        <IconButton
          type="button"
          aria-label={previewTheme === "dark" ? t.themeToLight : t.themeToDark}
          title={previewTheme === "dark" ? t.themeToLight : t.themeToDark}
          onClick={onTogglePreviewTheme}
        >
          {previewTheme === "dark" ? <Sun size={16} /> : <Moon size={16} />}
        </IconButton>
      )}
      {!collapseSecondary && <IconButton type="button" aria-label={t.openExternal} title={t.openExternal} disabled={!safe}
        onClick={() => { if (safe) window.open(safe, "_blank", "noopener,noreferrer"); }}>
        <ExternalLink size={16} />
      </IconButton>}
      {webTest && <IconButton type="button" data-bar-mode="" aria-label={testing ? t.ownPage : t.testView}
        title={testing ? t.ownPage : t.testView} aria-pressed={testing} onClick={onToggleTest}>
        <FlaskConical size={18} />
      </IconButton>}
      <IconButton type="button" data-bar-mode="" aria-label={t.pick} aria-pressed={picking} disabled={!pickerReady}
        title={pickerReady ? (picking ? t.picking : t.pick) : t.noPicker} onClick={onPick}>
        <MousePointerClick size={18} />
      </IconButton>
      {collapseSecondary && <IconButton type="button" aria-label={t.moreTools} title={t.moreTools}
        popoverTarget={moreMenuId}
        onClick={event => {
          const rect = event.currentTarget.getBoundingClientRect();
          if (moreMenuRef.current) {
            moreMenuRef.current.style.top = `${rect.bottom + 6}px`;
            moreMenuRef.current.style.right = `${Math.max(4, Math.min(window.innerWidth - rect.right, window.innerWidth - 220))}px`;
            moreMenuRef.current.style.maxHeight = `${Math.max(0, window.innerHeight - rect.bottom - 10)}px`;
          }
        }}>
        <MoreHorizontal size={16} />
      </IconButton>}
    </div>
    {collapseSecondary && <div id={moreMenuId} ref={moreMenuRef} popover="auto" className={styles.moreMenu}>
      <ZoomControls className={styles.moreZoomRow} zoom={zoom} onZoomBy={onZoomBy} onZoomReset={onZoomReset} />
      {componentPage && (
        <Button variant="plain" type="button" className={styles.moreItem}
          onClick={() => {
            onHideMoreMenu();
            onTogglePreviewTheme();
          }}>
          {previewTheme === "dark" ? <Sun size={15} aria-hidden="true" /> : <Moon size={15} aria-hidden="true" />}
          <span>{previewTheme === "dark" ? t.themeToLight : t.themeToDark}</span>
        </Button>
      )}
      <Button variant="plain" type="button" className={styles.moreItem} disabled={!safe}
        onClick={() => {
          onHideMoreMenu();
          if (safe) window.open(safe, "_blank", "noopener,noreferrer");
        }}>
        <ExternalLink size={15} aria-hidden="true" />
        <span>{t.openExternal}</span>
      </Button>
      {collapseDemo && hasDemo && demoFiles && <>
        <span className={styles.moreDivider} aria-hidden="true" />
        <Button variant="plain" type="button" className={styles.moreItem}
          disabled={removingDemo}
          title={`${t.demoFiles(demoFiles.files, demoSize(demoFiles.bytes))}\n${demoFiles.dirs.map(dir => dir.path).join("\n")}\n${t.removeDemo}`}
          onClick={() => {
            onHideMoreMenu();
            onRemoveDemo();
          }}>
          <X size={15} aria-hidden="true" />
          <span>{t.removeDemo}</span>
          <span className={styles.moreItemMeta}>{demoFiles.files} · {demoSize(demoFiles.bytes)}</span>
        </Button>
      </>}
    </div>}
  </form>;
}

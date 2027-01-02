"use client";

import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { AlertTriangle, ArrowRight, Check, ChevronRight, Copy, Download, Eye, EyeOff, Focus, PanelLeft, X, ZoomIn } from "lucide-react";
import { Input } from "@/components/input/input";
import { Button } from "@/components/button/button";
import { CadFileIcon } from "@/components/icons/cad-file-icon";
import type { Part, StepGroup } from "@/lib/cad/assembly-parts";
import type { ProjectStream } from "@/lib/cad/geometry-cache";
import { localModelDisplayName } from "@/lib/cad/local-model-cache";
import { StepExportDialog } from "./step-export-dialog";
import { AssemblyTree, SinglePartRow, type GroupControls } from "./assembly-tree";
import { parseReferenceWarning } from "./reference-warnings";
import treeStyles from "./model-tree.module.css";

export function ReferenceWarningCardBody({
  warnings,
  onClose,
  onFocusPart,
  canFocusPart,
}: {
  warnings: string[];
  onClose?: () => void;
  onFocusPart?: (partName: string) => void;
  canFocusPart?: (partName: string) => boolean;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | undefined>(undefined);
  const parsed = useMemo(() => warnings.map(parseReferenceWarning), [warnings]);

  useEffect(() => () => {
    if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
  }, []);

  const copyAll = () => {
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(warnings.join("\n")).catch(() => {});
    }
    setCopied(true);
    if (copyTimerRef.current !== undefined) window.clearTimeout(copyTimerRef.current);
    copyTimerRef.current = window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <>
      <div className={treeStyles.warningHeader}>
        <div className={treeStyles.warningTitleRow}>
          <AlertTriangle size={14} className={treeStyles.warningTitleIcon} aria-hidden="true" />
          <span className={treeStyles.warningTitle}>Cảnh báo tham chiếu</span>
          <span className={treeStyles.warningNum}>{parsed.length}</span>
        </div>
        <div className={treeStyles.warningHeaderActions}>
          <Button
            variant="plain"
            type="button"
            className={treeStyles.warningActionBtn}
            aria-label="Sao chép cảnh báo"
            title={copied ? "Đã sao chép" : "Sao chép cảnh báo"}
            onClick={copyAll}
          >
            {copied ? <Check size={14} /> : <Copy size={14} />}
          </Button>
          {onClose && (
            <Button
              variant="plain"
              type="button"
              className={treeStyles.warningActionBtn}
              aria-label="Đóng cảnh báo"
              title="Đóng"
              onClick={onClose}
            >
              <X size={14} />
            </Button>
          )}
        </div>
      </div>
      <ul className={treeStyles.warningList}>
        {parsed.map((item, i) => (
          <li key={i} className={treeStyles.warningItem} title={item.tags.length ? item.tags.join(" · ") : undefined}>
            {(item.part || item.metric?.delta) && (
              <div className={treeStyles.warningItemTop}>
                {item.part && (onFocusPart && (!canFocusPart || canFocusPart(item.part)) ? (
                  <Button
                    variant="plain"
                    type="button"
                    className={treeStyles.warningPartBtn}
                    title={`Chọn và phóng tới ${item.part}`}
                    onClick={() => onFocusPart(item.part!)}
                  >
                    {item.part}
                  </Button>
                ) : (
                  <span className={treeStyles.warningPart}>{item.part}</span>
                ))}
                {item.metric?.delta && (
                  <span className={treeStyles.warningDelta} title="Độ lệch (thực tế − dự kiến)">
                    Δ {item.metric.delta}
                  </span>
                )}
              </div>
            )}
            <p className={treeStyles.warningMsg}>
              {item.headline}
              {item.secondary && <span className={treeStyles.warningMsgSec}> · {item.secondary}</span>}
            </p>
            {item.metric && (
              <div className={treeStyles.warningMetric}>
                <span className={treeStyles.warningMetricPair}>
                  <span className={treeStyles.warningMetricLbl}>{item.metric.expectedLabel}</span>
                  <span className={treeStyles.warningMetricVal}>{item.metric.expected}</span>
                </span>
                <ArrowRight size={12} className={treeStyles.warningMetricArrow} aria-hidden="true" />
                <span className={treeStyles.warningMetricPair}>
                  <span className={treeStyles.warningMetricLbl}>{item.metric.actualLabel}</span>
                  <span className={`${treeStyles.warningMetricVal} ${treeStyles.warningMetricActual}`}>{item.metric.actual}</span>
                </span>
              </div>
            )}
          </li>
        ))}
      </ul>
    </>
  );
}

export function ModelTreePanel({
  path,
  project,
  projectName,
  loadingProject,
  emptyProject,
  readyParts,
  groups,
  filtered,
  parts,
  chosen,
  solo,
  hasFallback,
  treeOpen,
  onToggleTree,
  exportOpen,
  setExportOpen,
  exportBlocked,
  warnings,
  tabHidden,
  hostRef,
  cardsRef,
  query,
  setQuery,
  visible,
  toggleParts,
  setIsolated,
  selectPart,
  openMenu,
  onZoomToPart,
  outline,
  swatch,
  groupControls,
}: {
  path: string;
  project?: ProjectStream | null;
  projectName?: string;
  loadingProject: boolean;
  emptyProject: boolean;
  readyParts?: number;
  groups: StepGroup[];
  filtered: { group: StepGroup; matches: Part[] }[];
  parts: Part[];
  chosen?: Part;
  solo?: Part;
  hasFallback: boolean;
  treeOpen: boolean;
  onToggleTree: () => void;
  exportOpen: boolean;
  setExportOpen: (open: boolean) => void;
  exportBlocked?: boolean;
  warnings?: string[];
  tabHidden: boolean;
  hostRef: RefObject<HTMLDivElement | null>;
  cardsRef: RefObject<HTMLDivElement | null>;
  query: string;
  setQuery: (value: string) => void;
  visible: (part: Part) => boolean;
  toggleParts: (items: Part[], show: boolean) => void;
  setIsolated: (id: string | null) => void;
  selectPart: (part: Part) => void;
  openMenu: (event: React.MouseEvent, label: string, items: Part[]) => void;
  onZoomToPart: (index: number) => void;
  outline?: (id: string) => ReactNode;
  swatch?: (id: string) => ReactNode;
  groupControls?: GroupControls;
}) {
  const [warningOpen, setWarningOpen] = useState(false);
  const warningMenuId = useId();
  const warningMenuRef = useRef<HTMLDivElement>(null);
  const warningBtnRef = useRef<HTMLButtonElement>(null);
  const warningCount = warnings?.length ?? 0;

  useEffect(() => {
    const el = warningMenuRef.current;
    if ((tabHidden || !warningCount) && el?.matches(":popover-open")) el.hidePopover();
  }, [tabHidden, warningCount]);

  useEffect(() => {
    if (!warningOpen || !hostRef.current) return;
    let first = true;
    const observer = new ResizeObserver(() => {
      if (first) { first = false; return; }
      if (warningMenuRef.current?.matches(":popover-open")) warningMenuRef.current.hidePopover();
    });
    observer.observe(hostRef.current);
    return () => observer.disconnect();
  }, [warningOpen, hostRef]);

  const positionWarningPopover = () => {
    const btn = warningBtnRef.current;
    const el = warningMenuRef.current;
    if (!btn || !el) return;
    const rect = btn.getBoundingClientRect();
    const popWidth = Math.min(360, window.innerWidth - 16);
    const spaceRight = window.innerWidth - rect.right - 16;
    if (spaceRight >= Math.min(260, popWidth)) {
      const top = Math.max(8, Math.min(rect.top, window.innerHeight - 180));
      el.style.left = `${rect.right + 8}px`;
      el.style.top = `${top}px`;
      el.style.maxWidth = `${Math.min(360, spaceRight)}px`;
      el.style.maxHeight = `${Math.max(140, window.innerHeight - top - 12)}px`;
    } else {
      const top = Math.min(rect.bottom + 6, Math.max(8, window.innerHeight - 200));
      el.style.left = `${Math.max(8, Math.min(rect.left, window.innerWidth - popWidth - 8))}px`;
      el.style.top = `${top}px`;
      el.style.maxWidth = `${popWidth}px`;
      el.style.maxHeight = `${Math.max(140, window.innerHeight - top - 12)}px`;
    }
  };

  const findWarningPart = (partName: string) =>
    parts.find(part => part.name === partName || part.label === partName);

  const focusWarningPart = (partName: string) => {
    const target = findWarningPart(partName);
    if (!target) return;
    selectPart(target);
    onZoomToPart(target.index);
  };

  const setBranchesOpen = (open: boolean) => {
    cardsRef.current?.querySelectorAll("details").forEach(branch => { branch.open = open; });
  };

  return (
    <aside data-tree className={treeStyles.tree} data-open={treeOpen || undefined} aria-label={project !== undefined ? "Chi tiết MSCAD" : "Cấu trúc cụm STEP"}>
      <div className={treeStyles.treeHeader}>
        <Button variant="plain" type="button" className={treeStyles.treeToggle} disabled={loadingProject} aria-expanded={treeOpen} title={treeOpen ? "Thu gọn danh sách chi tiết" : "Mở danh sách chi tiết"}
          aria-label={treeOpen ? "Thu gọn danh sách chi tiết" : "Mở danh sách chi tiết"}
          onClick={onToggleTree}>
          <PanelLeft size={16} />
          {treeOpen && <>
            <span className={treeStyles.treeTitle}>Chi tiết</span>
            <span className={treeStyles.treeCount}>{hasFallback ? `${project!.items.length - 1} + 1 tạm` : readyParts !== undefined ? readyParts : project?.total ?? "…"}</span>
          </>}
          {groups.some(g => !g.parts.length) && <span className={treeStyles.warning} title="Có file lỗi">!</span>}
        </Button>
        {!emptyProject && <Button variant="plain" type="button" className={treeStyles.exportStep} disabled={loadingProject || exportBlocked} onClick={() => setExportOpen(true)}
          aria-label="Xuất STEP" title={exportBlocked ? "Hoàn tất bản nháp trước khi xuất STEP" : "Xuất STEP"}>
          <Download size={treeOpen ? 14 : 16} />
          {treeOpen && <span>STEP</span>}
        </Button>}
      </div>
      {!loadingProject && warningCount > 0 && (
        <>
          <Button variant="plain"
            type="button"
            ref={warningBtnRef}
            className={treeStyles.warningBtn}
            popoverTarget={warningMenuId}
            aria-expanded={warningOpen}
            aria-label={`Cảnh báo tham chiếu (${warningCount})`}
            title={`Cảnh báo tham chiếu (${warningCount}) · Không chặn lưu hoặc xuất`}
            onClick={positionWarningPopover}
          >
            <AlertTriangle size={treeOpen ? 14 : 16} aria-hidden="true" />
            {treeOpen ? (
              <>
                <span>Cảnh báo tham chiếu</span>
                <span className={treeStyles.warningCount}>{warningCount}</span>
              </>
            ) : (
              <span className={treeStyles.warningBadge} aria-hidden="true">{warningCount}</span>
            )}
          </Button>
          <div
            id={warningMenuId}
            ref={warningMenuRef}
            popover="auto"
            data-glass="overlay"
            className={treeStyles.warningPopover}
            role="region"
            aria-label="Cảnh báo tham chiếu"
            onToggle={event => setWarningOpen(event.currentTarget.matches(":popover-open"))}
          >
            <ReferenceWarningCardBody
              warnings={warnings!}
              onClose={() => warningMenuRef.current?.hidePopover()}
              onFocusPart={parts.length ? focusWarningPart : undefined}
              canFocusPart={parts.length ? name => Boolean(findWarningPart(name)) : undefined}
            />
          </div>
        </>
      )}
      {!loadingProject && !exportBlocked && exportOpen && <StepExportDialog groups={groups} visible={visible}
        initialName={project ? projectName || "Bản vẽ" : localModelDisplayName(path)}
        close={() => setExportOpen(false)} />}
      {treeOpen && !loadingProject && !emptyProject && <div className={treeStyles.tools}>
        <Input type="search" value={query} onChange={e => setQuery(e.target.value)}
          aria-label="Tìm cụm, file hoặc chi tiết" placeholder="Tìm cụm hoặc chi tiết…" />
        <div className={treeStyles.actions}>
          <Button variant="plain" type="button" title="Hiện tất cả" aria-label="Hiện tất cả" onClick={() => toggleParts(parts, true)}><Eye size={16} /></Button>
          <Button variant="plain" type="button" title="Ẩn tất cả" aria-label="Ẩn tất cả" onClick={() => toggleParts(parts, false)}><EyeOff size={16} /></Button>
          <Button variant="plain" type="button" disabled={!chosen && !solo} aria-pressed={!!solo}
            onClick={() => setIsolated(solo ? null : chosen?.id ?? null)}>
            <Focus size={15} />{solo ? "Khôi phục" : "Cô lập"}
          </Button>
          <Button variant="plain" type="button" disabled={!chosen} title="Phóng tới chi tiết" aria-label="Phóng tới chi tiết"
            onClick={() => { if (chosen) onZoomToPart(chosen.index); }}><ZoomIn size={16} /></Button>
        </div>
        {project && (outline || parts.some(p => p.ancestors.length)) && <div className={treeStyles.branchActions}>
          <Button variant="plain" type="button" onClick={() => setBranchesOpen(true)}>Mở tất cả</Button>
          <Button variant="plain" type="button" onClick={() => setBranchesOpen(false)}>Thu gọn tất cả</Button>
        </div>}
      </div>}
      <div className={treeStyles.cards} ref={cardsRef} hidden={!treeOpen}>
        {!filtered.length ? <p>Không tìm thấy chi tiết.</p> :
        project ? <AssemblyTree project openMenu={openMenu} outline={outline} swatch={swatch} groupControls={groupControls} parts={parts} matches={query.trim() ? filtered.flatMap(g => g.matches) : parts}
          chosen={chosen} visible={visible} toggle={toggleParts} select={selectPart} /> :
        filtered.map(({ group, matches }) => {
          const items = group.parts;
          if (items.length === 1) return <SinglePartRow key={group.file} file={group.file} label={group.file}
            part={items[0]} openMenu={openMenu} chosen={chosen} visible={visible} toggle={toggleParts} select={selectPart} />;
          const show = !items.every(visible);
          const action = (show ? "Hiện cả nhóm " : "Ẩn cả nhóm ") + group.file;
          return (
            <div className={treeStyles.fileGroup} key={group.file}>
              <details open key={query.trim() ? "filtered" : "all"}>
                <summary title={group.file} aria-haspopup={items.length ? "menu" : undefined}
                  onContextMenu={e => openMenu(e, group.file, items)}>
                  <CadFileIcon kind="step" size={20} aria-hidden="true" />
                  <span>{group.file}</span>
                  <ChevronRight size={14} aria-hidden="true" />
                </summary>
                {!items.length && <div className={treeStyles.warning}>{group.error ?? "Không đọc được file"}</div>}
                <AssemblyTree openMenu={openMenu} parts={items} matches={matches} chosen={chosen} visible={visible} toggle={toggleParts}
                  select={selectPart} />
              </details>
              {!!items.length && <Button variant="plain" type="button" className={treeStyles.groupToggle} title={action}
                aria-label={action} onClick={() => toggleParts(items, show)}>
                {show ? <EyeOff size={15} /> : <Eye size={15} />}
              </Button>}
            </div>
          );
        })}
      </div>
    </aside>
  );
}

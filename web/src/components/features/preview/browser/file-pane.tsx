"use client";

import { Fragment, useEffect, useId, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, Code2, Sparkles, Trash2 } from "lucide-react";
import { configApi } from "@/apis/config.api";
import { componentPreviewApi } from "@/apis/component-preview.api";
import { Button } from "@/components/button/button";
import { Dialog } from "@/components/dialog/dialog";
import { IconButton } from "@/components/icon-button/icon-button";
import { Textarea } from "@/components/input/input";
import { notify } from "@/components/toast/toast";
import { previewText as t } from "@/text/preview";
import { authorPreview, cancelAuthorPreview, normalizePreviewKey, usePreviewAuthorStore } from "@/lib/preview-author";
import { isRenderableComponentFile } from "@/lib/component-preview";
import { MODEL_FILE } from "@/lib/cad/load-model";
import { isLocalModelPath, localModelDisplayName } from "@/lib/cad/local-model-cache";
import { ModelPane } from "../cad/model-pane";
import { importCadTab, previewStoreFor } from "../preview-file-store";
import { unpack } from "@/lib/cad/mscad";
import { ApiError } from "@/lib/http";
import { chatText } from "@/text/chat";
import { AuthorStatusPill } from "./author-status-pill";
import styles from "./file-pane.module.css";

type LoadState =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; content: string; truncated: boolean };

const fileLoadError = (error: unknown) => {
  if (error instanceof ApiError) {
    if (error.status === 400) return chatText.fileNotText;
    if (error.status === 404) return chatText.fileBackendOutdated;
  }
  return chatText.fileLoadFailed;
};

const normalizeSlashes = (value: string) => value.replace(/\\/g, "/");

const trimTrailingSlash = (value: string) => {
  if (value === "/" || /^[a-zA-Z]:\/$/.test(value)) return value;
  return value.replace(/\/+$/, "");
};

const relativeSegments = (path: string, folder?: string | null): string[] | null => {
  if (!folder) return null;
  const normFolder = trimTrailingSlash(normalizeSlashes(folder));
  const normPath = normalizeSlashes(path);
  if (!normFolder) return null;

  const isWindowsDrive = /^[a-zA-Z]:/.test(normFolder);
  const folderCmp = isWindowsDrive ? normFolder.toLowerCase() : normFolder;
  const pathCmp = isWindowsDrive ? normPath.toLowerCase() : normPath;
  const prefix = folderCmp.endsWith("/") ? folderCmp : `${folderCmp}/`;

  if (!pathCmp.startsWith(prefix)) return null;
  const parts = normPath.slice(prefix.length).split("/").filter(Boolean);
  return parts.length > 0 ? parts : null;
};

const buildLineNumbers = (content: string) => {
  if (!content) return "1";
  let count = 1;
  const end = content.endsWith("\n") ? content.length - 1 : content.length;
  for (let i = 0; i < end; i++) {
    if (content.charCodeAt(i) === 10) count++;
  }
  const lines = new Array<string>(count);
  for (let i = 0; i < count; i++) lines[i] = String(i + 1);
  return lines.join("\n");
};

export function FilePane({ path, folder, storeId, assembly, hidden = false }: { path: string; folder?: string | null; storeId: string | null; assembly?: boolean; hidden?: boolean }) {
  // On reopening Preview, defer inactive tabs until they are first shown.
  const [visited, setVisited] = useState(!hidden);
  useEffect(() => {
    if (!hidden) setVisited(true);
  }, [hidden]);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [building, setBuilding] = useState(false);
  const [savedEntry, setSavedEntry] = useState<{ entry: string; root: string } | null>(null);
  const [entryChecked, setEntryChecked] = useState(false);
  const [editingEntry, setEditingEntry] = useState(false);
  const [entryDraft, setEntryDraft] = useState("");
  const [savingEntry, setSavingEntry] = useState(false);
  const menuId = useId();
  const menuRef = useRef<HTMLDivElement>(null);

  const fileKey = normalizePreviewKey(path);
  const authorRun = usePreviewAuthorStore((s) => s.running[fileKey] ?? null);
  const previewError = usePreviewAuthorStore((s) => s.errors[fileKey] ?? null);
  const setPreviewError = usePreviewAuthorStore((s) => s.setError);
  const canRender = Boolean(folder) && isRenderableComponentFile(path);
  const isModel = assembly || MODEL_FILE.test(path);

  const hideMenu = () => {
    try {
      if (menuRef.current?.matches(":popover-open")) menuRef.current.hidePopover();
    } catch { /* popover unsupported */ }
  };

  useEffect(() => {
    if (!canRender || !folder) {
      setSavedEntry(null);
      setEntryChecked(false);
      return;
    }
    setEntryChecked(false);
    const controller = new AbortController();
    componentPreviewApi.getEntry(folder, path, controller.signal)
      .then((res) => {
        if (res.exists && res.entry) setSavedEntry({ entry: res.entry, root: res.root ?? "" });
        else setSavedEntry(null);
        setEntryChecked(true);
      })
      .catch(() => { /* ignore status lookup errors */ });
    return () => controller.abort();
  }, [canRender, folder, path]);

  const writeData = async () => {
    hideMenu();
    notify(t.dataUiStarted);
    try {
      await authorPreview(path, storeId);
      notify(t.dataUiDone);
      if (folder) {
        const res = await componentPreviewApi.getEntry(folder, path).catch(() => null);
        if (res?.exists && res.entry) {
          setSavedEntry({ entry: res.entry, root: res.root ?? "" });
          setEntryChecked(true);
        }
      }
    } catch (error) {
      notify(error instanceof Error ? error.message : chatText.requestError);
    }
  };

  const viewUi = async () => {
    setBuilding(true);
    setPreviewError(path, null);
    try {
      const targetFolder = folder ?? "";
      const built = await componentPreviewApi.buildForFile(targetFolder, path);
      previewStoreFor(storeId).setState({
        url: built.url,
        open: true,
        active: null,
        componentSource: { folder: targetFolder, file: path, url: built.url },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : chatText.requestError;
      setPreviewError(path, message);
      notify(message);
    } finally { setBuilding(false); }
  };

  const openEntryEditor = () => {
    hideMenu();
    if (!savedEntry) return;
    setEntryDraft(savedEntry.entry);
    setEditingEntry(true);
  };

  const saveAndRebuildEntry = async () => {
    if (!folder || !entryDraft.trim()) return;
    setSavingEntry(true);
    setPreviewError(path, null);
    try {
      const root = savedEntry?.root ?? "";
      await componentPreviewApi.save(folder, path, entryDraft, root);
      setSavedEntry({ entry: entryDraft, root });
      setEntryChecked(true);
      const built = await componentPreviewApi.buildForFile(folder, path);
      previewStoreFor(storeId).setState({
        url: built.url,
        open: true,
        active: null,
        componentSource: { folder, file: path, url: built.url },
      });
      setEditingEntry(false);
      notify(t.componentRebuilt(built.ms));
    } catch (error) {
      const message = error instanceof Error ? error.message : chatText.requestError;
      setPreviewError(path, message);
      notify(message);
    } finally {
      setSavingEntry(false);
    }
  };

  const removeSavedEntry = async () => {
    hideMenu();
    if (!folder) return;
    try {
      await componentPreviewApi.deleteEntry(folder, path);
      setSavedEntry(null);
      notify(t.dataUiDeleted);
    } catch (error) {
      notify(error instanceof Error ? error.message : chatText.requestError);
    }
  };

  useEffect(() => {
    if (isModel) return;
    let active = true;
    setState({ status: "loading" });
    if (/\.mscad$/i.test(path)) {
      const controller = new AbortController();
      configApi.readModel(path, controller.signal)
        .then(bytes => unpack(new Blob([bytes])))
        .then(project => {
          if (active) importCadTab(storeId, path, project);
        })
        .catch(error => {
          if (active) setState({ status: "error", message: error instanceof Error ? error.message : "Không mở được dự án MSCAD." });
        });
      return () => { active = false; controller.abort(); };
    }
    configApi.readFile(path)
      .then(({ content, truncated }) => {
        if (active) setState({ status: "ready", content, truncated });
      })
      .catch(error => {
        if (active) setState({ status: "error", message: fileLoadError(error) });
      });
    return () => { active = false; };
  }, [path, isModel, storeId]);

  const segments = useMemo(() => isLocalModelPath(path) ? null : relativeSegments(path, folder), [path, folder]);
  const displayPath = useMemo(() => isLocalModelPath(path) ? localModelDisplayName(path) : path, [path]);
  const lineNumbers = useMemo(
    () => (state.status === "ready" ? buildLineNumbers(state.content) : ""),
    [state],
  );

  return (
    <div className={styles.pane} hidden={hidden}>
      {!isModel && (
        <div className={styles.bar}>
          <div className={styles.breadcrumb} title={displayPath}>
            {segments ? (
              segments.map((segment, index) => {
                const isLast = index === segments.length - 1;
                return (
                  <Fragment key={`${index}-${segment}`}>
                    {index > 0 && <span className={styles.sep}>{" \\ "}</span>}
                    <span className={isLast ? styles.leaf : styles.segment}>{segment}</span>
                  </Fragment>
                );
              })
            ) : (
              <span className={styles.leaf}>{displayPath}</span>
            )}
          </div>
          {canRender && (
            <div className={styles.previewActions}>
              {authorRun ? (
                <>
                  <AuthorStatusPill run={authorRun} />
                  <Button size="sm" title={t.dataUiBuilding} onClick={() => cancelAuthorPreview(path)}>
                    {t.dataUiCancel}
                  </Button>
                </>
              ) : (
                <>
                  {entryChecked && savedEntry && (
                    <span
                      className={`${styles.sampleBadge} ${styles.sampleSaved}`}
                      title={t.sampleSavedTitle}
                    >
                      <Check size={12} aria-hidden="true" />
                      <span>{t.sampleSaved}</span>
                    </span>
                  )}
                  <Button
                    size="sm"
                    title={savedEntry ? `${t.viewUiTitle} (${t.viewUiSavedTitle})` : t.viewUiTitle}
                    disabled={building}
                    onClick={() => void viewUi()}
                  >
                    {building ? t.viewUiBuilding : t.viewUi}
                  </Button>
                  <IconButton
                    type="button"
                    size="sm"
                    aria-label={t.dataUiMenu}
                    title={t.dataUiMenu}
                    disabled={building}
                    popoverTarget={menuId}
                    onClick={(event) => {
                      const rect = event.currentTarget.getBoundingClientRect();
                      if (menuRef.current) {
                        menuRef.current.style.top = `${rect.bottom + 6}px`;
                        menuRef.current.style.right = `${Math.max(4, Math.min(window.innerWidth - rect.right, window.innerWidth - 220))}px`;
                      }
                    }}
                  >
                    <ChevronDown size={15} />
                  </IconButton>
                  <div id={menuId} ref={menuRef} popover="auto" className={styles.actionMenu}>
                    {entryChecked && (
                      <div className={`${styles.actionMenuStatus} ${savedEntry ? styles.actionMenuStatusSaved : ""}`}>
                        {savedEntry && <Check size={13} aria-hidden="true" />}
                        <span>{savedEntry ? t.sampleMenuSaved : t.sampleMenuMissing}</span>
                      </div>
                    )}
                    <Button variant="plain" size="sm" className={styles.actionMenuItem} onClick={() => void writeData()}>
                      <Sparkles size={14} aria-hidden="true" />
                      <span>{savedEntry ? t.dataUiRegenerate : t.dataUi}</span>
                    </Button>
                    {savedEntry && (
                      <>
                        <Button variant="plain" size="sm" className={styles.actionMenuItem} onClick={openEntryEditor}>
                          <Code2 size={14} aria-hidden="true" />
                          <span>{t.dataUiEdit}</span>
                        </Button>
                        <Button
                          variant="plain"
                          size="sm"
                          className={`${styles.actionMenuItem} ${styles.actionMenuDanger}`}
                          onClick={() => void removeSavedEntry()}
                        >
                          <Trash2 size={14} aria-hidden="true" />
                          <span>{t.dataUiDelete}</span>
                        </Button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>
          )}
        </div>
      )}
      {!isModel && previewError && (
        <div className={styles.previewError} role="alert">
          <pre className={styles.previewErrorText}>{previewError}</pre>
          <Button size="sm" variant="ghost" onClick={() => setPreviewError(path, null)}>{t.previewErrorClose}</Button>
        </div>
      )}

      {isModel ? (
        (!hidden || visited) && <ModelPane path={path} assembly={assembly} hidden={hidden} />
      ) : (
        <>
          {state.status === "loading" && (
            <div className={styles.status} role="status">{chatText.loading}</div>
          )}
          {state.status === "error" && (
            <div className={styles.alert} role="alert">{state.message}</div>
          )}
          {state.status === "ready" && (
            <>
              <div className={styles.viewer}>
                <div className={styles.codeGrid}>
                  <pre className={styles.gutter} aria-hidden="true">{lineNumbers}</pre>
                  <pre className={styles.code}>{state.content}</pre>
                </div>
              </div>
              {state.truncated && <p className={styles.note}>{chatText.fileTruncated}</p>}
            </>
          )}
        </>
      )}

      {editingEntry && (
        <Dialog title={t.dataUiEditTitle} close={() => setEditingEntry(false)} wide>
          <div className={styles.entryEditor}>
            <Textarea
              className={styles.entryTextarea}
              value={entryDraft}
              onChange={(event) => setEntryDraft(event.target.value)}
              spellCheck={false}
            />
            <div className={styles.entryActions}>
              <Button size="sm" variant="ghost" disabled={savingEntry} onClick={() => setEditingEntry(false)}>
                {t.previewErrorClose}
              </Button>
              <Button size="sm" disabled={savingEntry || !entryDraft.trim()} onClick={() => void saveAndRebuildEntry()}>
                {savingEntry ? t.viewUiBuilding : t.dataUiSaveAndBuild}
              </Button>
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

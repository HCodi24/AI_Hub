"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { configApi } from "@/apis/config.api";
import { componentPreviewApi } from "@/apis/component-preview.api";
import { Button } from "@/components/button/button";
import { notify } from "@/components/toast/toast";
import { previewText as t } from "@/text/preview";
import { authorPreview } from "@/lib/preview-author";
import { MODEL_FILE } from "@/lib/cad/load-model";
import { isLocalModelPath, localModelDisplayName } from "@/lib/cad/local-model-cache";
import { ModelPane } from "../cad/model-pane";
import { importCadTab, previewStoreFor } from "../preview-file-store";
import { unpack } from "@/lib/cad/mscad";
import { ApiError } from "@/lib/http";
import { chatText } from "@/text/chat";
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
  const [authoring, setAuthoring] = useState(false);
  const canRender = Boolean(folder) && /\.(tsx|jsx)$/i.test(path);
  const isModel = assembly || MODEL_FILE.test(path);
  const writeData = async () => {
    setAuthoring(true);
    notify(t.dataUiStarted);
    try {
      await authorPreview(path, storeId);
      notify(t.dataUiDone);
    } catch (error) {
      notify(error instanceof Error ? error.message : chatText.requestError);
    } finally { setAuthoring(false); }
  };
  const viewUi = async () => {
    setBuilding(true);
    try {
      const built = await componentPreviewApi.buildForFile(folder ?? "", path);
      previewStoreFor(storeId).setState({ url: built.url, open: true, active: null });
    } catch (error) {
      notify(error instanceof Error ? error.message : chatText.requestError);
    } finally { setBuilding(false); }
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
          {canRender && <Button size="sm" title={t.viewUiTitle} disabled={building || authoring} onClick={() => void viewUi()}>{building ? t.viewUiBuilding : t.viewUi}</Button>}
          {canRender && <Button size="sm" title={t.dataUiTitle} disabled={building || authoring} onClick={() => void writeData()}>{authoring ? t.dataUiBuilding : t.dataUi}</Button>}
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
    </div>
  );
}

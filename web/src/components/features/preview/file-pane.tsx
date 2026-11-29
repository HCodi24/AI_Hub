"use client";

import { Fragment, useEffect, useMemo, useState } from "react";
import { configApi } from "@/apis/config.api";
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

export function FilePane({ path, folder }: { path: string; folder?: string | null }) {
  const [state, setState] = useState<LoadState>({ status: "loading" });

  useEffect(() => {
    let active = true;
    setState({ status: "loading" });
    configApi.readFile(path)
      .then(({ content, truncated }) => {
        if (active) setState({ status: "ready", content, truncated });
      })
      .catch(error => {
        if (active) setState({ status: "error", message: fileLoadError(error) });
      });
    return () => { active = false; };
  }, [path]);

  const segments = useMemo(() => relativeSegments(path, folder), [path, folder]);
  const lineNumbers = useMemo(
    () => (state.status === "ready" ? buildLineNumbers(state.content) : ""),
    [state],
  );

  return (
    <div className={styles.pane}>
      <div className={styles.breadcrumb} title={path}>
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
          <span className={styles.leaf}>{path}</span>
        )}
      </div>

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
    </div>
  );
}

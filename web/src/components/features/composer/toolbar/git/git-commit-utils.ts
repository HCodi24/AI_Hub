import type { GitCommitFileEntry, GitCommitHistoryEntry, GitStatusFile } from "@/apis/git-branch.api";

export const EMPTY_FILES: GitStatusFile[] = [];
export const EMPTY_COMMITS: GitCommitHistoryEntry[] = [];
export const EMPTY_COMMIT_FILES: GitCommitFileEntry[] = [];

export function splitFilePath(filePath: string) {
  const normalized = filePath.replace(/\\/g, "/");
  const idx = normalized.lastIndexOf("/");
  if (idx < 0) return { name: normalized, dir: "" };
  return { name: normalized.slice(idx + 1), dir: normalized.slice(0, idx) };
}

export function formatCommitRelative(timestampSec: number, nowMs: number) {
  if (!timestampSec) return "";
  const diffSec = Math.max(0, Math.floor(nowMs / 1000) - timestampSec);
  if (diffSec < 60) return "vừa xong";
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins} phút trước`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} giờ trước`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days} ngày trước`;
  return new Date(timestampSec * 1000).toLocaleDateString("vi-VN");
}

export function formatCommitDateTime(timestampSec: number) {
  if (!timestampSec) return "";
  return new Date(timestampSec * 1000).toLocaleString("vi-VN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

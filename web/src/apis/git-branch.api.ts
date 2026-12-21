import { z } from "zod";
import { http, parseResponse } from "@/lib/http";

export const GitCiStatusSchema = z.object({
  state: z.enum(["running", "failure", "success"]),
  activeCount: z.number().int().nonnegative().default(0),
  workflowName: z.string(),
  htmlUrl: z.string(),
  updatedAt: z.string().nullable().default(null),
  failureStep: z.object({
    name: z.string().min(1),
    logUrl: z.string().startsWith("https://github.com/"),
  }).nullable().optional().catch(null),
});
export type GitCiStatus = z.infer<typeof GitCiStatusSchema>;

const GitBranchFieldsSchema = z.object({
  branch: z.string().nullable(),
  detachedHead: z.string().nullable(),
  branches: z.array(z.string()).default([]),
  remote: z.string().nullable().default(null),
  upstream: z.string().nullable().default(null),
  ahead: z.number().int().nonnegative().default(0),
  behind: z.number().int().nonnegative().default(0),
  dirtyCount: z.number().int().nonnegative().default(0),
  hasConflicts: z.boolean().default(false),
  mergeState: z.enum(["none", "pending", "ready"]).default("none"),
  lastFetchedAt: z.number().int().nullable().default(null),
  fetching: z.boolean().default(false),
  ci: GitCiStatusSchema.nullable().default(null),
});

export const GitRepoBranchSchema = GitBranchFieldsSchema.extend({
  name: z.string(),
  path: z.string(),
}).refine(value => value.branch === null || value.detachedHead === null, {
  message: "branch and detachedHead cannot both be set",
});
export type GitRepoBranch = z.infer<typeof GitRepoBranchSchema>;

/** Backend contract: at most one of `branch` and `detachedHead` is non-null. */
export const GitBranchSchema = GitBranchFieldsSchema.extend({
  gitMissing: z.boolean().default(false),
  repos: z.array(GitRepoBranchSchema).default([]),
}).refine(value => value.branch === null || value.detachedHead === null, {
  message: "branch and detachedHead cannot both be set",
});
export type GitBranch = z.infer<typeof GitBranchSchema>;

export const GitStatusFileSchema = z.object({
  path: z.string(),
  oldPath: z.string().nullable().default(null),
  status: z.enum(["untracked", "added", "modified", "deleted", "renamed", "conflict"]),
  staged: z.boolean().default(false),
  unstaged: z.boolean().default(false),
});
export type GitStatusFile = z.infer<typeof GitStatusFileSchema>;

export const GitCommitStatusSchema = z.object({
  branch: z.string().nullable(),
  detachedHead: z.string().nullable(),
  remote: z.string().nullable().default(null),
  upstream: z.string().nullable().default(null),
  ahead: z.number().int().nonnegative().default(0),
  behind: z.number().int().nonnegative().default(0),
  canPush: z.boolean().default(false),
  pushRemote: z.string().nullable().default(null),
  files: z.array(GitStatusFileSchema).default([]),
  truncated: z.boolean().default(false),
});
export type GitCommitStatus = z.infer<typeof GitCommitStatusSchema>;

export const GitCommitDiffSchema = z.object({
  file: z.string(),
  diff: z.string(),
  binary: z.boolean().default(false),
  truncated: z.boolean().default(false),
});
export type GitCommitDiff = z.infer<typeof GitCommitDiffSchema>;

export const GitCommitResultSchema = z.object({
  committed: z.boolean(),
  commitHash: z.string().nullable().default(null),
  pushed: z.boolean().default(false),
  pushError: z.string().nullable().default(null),
  branchInfo: GitBranchSchema,
});
export type GitCommitResult = z.infer<typeof GitCommitResultSchema>;

export const GitCommitHistoryEntrySchema = z.object({
  hash: z.string(),
  shortHash: z.string(),
  author: z.string(),
  timestamp: z.number().int(),
  subject: z.string(),
  body: z.string().default(""),
});
export type GitCommitHistoryEntry = z.infer<typeof GitCommitHistoryEntrySchema>;

export const GitCommitHistorySchema = z.object({
  commits: z.array(GitCommitHistoryEntrySchema).default([]),
});
export type GitCommitHistory = z.infer<typeof GitCommitHistorySchema>;

export const GitCommitFileEntrySchema = z.object({
  path: z.string(),
  oldPath: z.string().nullable().default(null),
  status: z.enum(["untracked", "added", "modified", "deleted", "renamed", "conflict"]),
});
export type GitCommitFileEntry = z.infer<typeof GitCommitFileEntrySchema>;

export const GitCommitFilesSchema = z.object({
  hash: z.string(),
  files: z.array(GitCommitFileEntrySchema).default([]),
  truncated: z.boolean().default(false),
});
export type GitCommitFiles = z.infer<typeof GitCommitFilesSchema>;

export const gitBranchApi = {
  async get(folder: string, signal?: AbortSignal) {
    return parseResponse(GitBranchSchema, await http.get(`/folder/git-branch?path=${encodeURIComponent(folder)}`, signal));
  },
  async switch(folder: string, branch: string) {
    const response = await http.request("/folder/git-branch", {
      method: "POST",
      body: JSON.stringify({ path: folder, branch }),
    });
    return parseResponse(GitBranchSchema, await response.json());
  },
  async fetch(folder: string) {
    const response = await http.request("/folder/git-branch/fetch", {
      method: "POST",
      body: JSON.stringify({ path: folder }),
    });
    return parseResponse(GitBranchSchema, await response.json());
  },
  async pull(folder: string, mergeBranch?: string) {
    const response = await http.request("/folder/git-branch/pull", {
      method: "POST",
      body: JSON.stringify(mergeBranch ? { path: folder, mergeBranch } : { path: folder }),
    });
    return parseResponse(GitBranchSchema, await response.json());
  },
  async push(folder: string) {
    const response = await http.request("/folder/git-branch/push", {
      method: "POST",
      body: JSON.stringify({ path: folder }),
    });
    return parseResponse(GitBranchSchema, await response.json());
  },
  async continueMerge(folder: string) {
    const response = await http.request("/folder/git-branch/merge/continue", {
      method: "POST",
      body: JSON.stringify({ path: folder }),
    });
    return parseResponse(GitBranchSchema, await response.json());
  },
  async status(folder: string, signal?: AbortSignal) {
    return parseResponse(
      GitCommitStatusSchema,
      await http.get(`/folder/git-commit/status?path=${encodeURIComponent(folder)}`, signal),
    );
  },
  async diff(
    folder: string,
    file: string,
    signal?: AbortSignal,
    options?: { commit?: string; oldFile?: string | null },
  ) {
    const params = new URLSearchParams({ path: folder, file });
    if (options?.commit) params.set("commit", options.commit);
    if (options?.oldFile) params.set("oldFile", options.oldFile);
    return parseResponse(
      GitCommitDiffSchema,
      await http.get(`/folder/git-commit/diff?${params.toString()}`, signal),
    );
  },
  async history(folder: string, limit = 50, signal?: AbortSignal) {
    const params = new URLSearchParams({ path: folder, limit: String(limit) });
    return parseResponse(
      GitCommitHistorySchema,
      await http.get(`/folder/git-commit/history?${params.toString()}`, signal),
    );
  },
  async commitFiles(folder: string, hash: string, signal?: AbortSignal) {
    const params = new URLSearchParams({ path: folder, hash });
    return parseResponse(
      GitCommitFilesSchema,
      await http.get(`/folder/git-commit/commit-files?${params.toString()}`, signal),
    );
  },
  async commit(input: { path: string; message: string; files: string[]; push: boolean }) {
    const response = await http.request("/folder/git-commit", {
      method: "POST",
      body: JSON.stringify(input),
    });
    return parseResponse(GitCommitResultSchema, await response.json());
  },
};

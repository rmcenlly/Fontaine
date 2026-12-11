/** Git commands (src-tauri/src/git). Paths are relative to the repository top level, `/`-separated. */
import { Channel, invoke } from "@tauri-apps/api/core";

export interface GitRepo {
  toplevel: string;
  gitDir: string;
}

export interface GitBranch {
  oid: string | null;
  head: string | null;
  upstream: string | null;
  ahead: number;
  behind: number;
}

export type GitKind = "changed" | "renamed" | "conflict" | "untracked";

export interface GitEntry {
  path: string;
  origPath: string | null;
  /** Staged state: `.` (none) or M, T, A, D, R, C, U. */
  index: string;
  /** Working tree state: `.`, `?` (untracked) or M, T, A, D, R, C, U. */
  worktree: string;
  kind: GitKind;
  submodule: boolean;
}

export interface GitStatus {
  branch: GitBranch;
  entries: GitEntry[];
  stashes: number;
  truncated: boolean;
}

export interface GitBlob {
  text: string;
  bom: boolean;
  lossy: boolean;
  binary: boolean;
  tooLarge: boolean;
}

export interface GitBranchRef {
  name: string;
  remote: boolean;
  current: boolean;
  upstream: string | null;
  subject: string;
  when: string;
}

export interface GitStash {
  index: number;
  message: string;
  when: string;
}

export interface GitProgress {
  phase: string;
  percent: number | null;
}

export const gitRepo = (root: string, fresh = false) => invoke<GitRepo | null>("git_repo", { root, fresh });
export const gitStatus = (root: string) => invoke<GitStatus>("git_status", { root });
export const gitShow = (root: string, path: string, rev: "HEAD" | "index" | string) => invoke<GitBlob | null>("git_show", { root, path, rev });
export const gitStage = (root: string, paths: string[]) => invoke<void>("git_stage", { root, paths });
export const gitUnstage = (root: string, paths: string[]) => invoke<void>("git_unstage", { root, paths });
export const gitDiscard = (root: string, paths: string[], untracked: string[]) => invoke<void>("git_discard", { root, paths, untracked });
export const gitSetIndex = (root: string, path: string, text: string, bom: boolean) => invoke<void>("git_set_index", { root, path, text, bom });
export const gitCommit = (root: string, message: string, amend: boolean) => invoke<string>("git_commit", { root, message, amend });
export const gitLastMessage = (root: string) => invoke<string>("git_last_message", { root });
export const gitBranches = (root: string) => invoke<GitBranchRef[]>("git_branches", { root });
export const gitSwitch = (root: string, name: string, create = false, from: string | null = null) => invoke<void>("git_switch", { root, name, create, from });
export const gitStashList = (root: string) => invoke<GitStash[]>("git_stash_list", { root });
export const gitStash = (root: string, op: "push" | "apply" | "pop" | "drop", opts: { index?: number; message?: string; untracked?: boolean } = {}) =>
  invoke<void>("git_stash", { root, op, index: opts.index ?? null, message: opts.message ?? null, untracked: opts.untracked ?? null });
export const gitStashShow = (root: string, index: number) => invoke<string>("git_stash_show", { root, index });
export const gitInit = (root: string) => invoke<void>("git_init", { root });

export function gitRemote(root: string, op: "fetch" | "pull" | "push", jobId: number, onProgress: (p: GitProgress) => void) {
  const ch = new Channel<GitProgress>();
  ch.onmessage = onProgress;
  return invoke<string>("git_remote", { root, op, jobId, onProgress: ch });
}

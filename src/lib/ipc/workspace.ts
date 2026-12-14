/** Typed wrappers for the workspace, Acquire and Inquire commands (src-tauri/src/{workspace,acquire,inquire}). */
import { Channel, invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export interface WorkspaceInfo {
  root: string;
  name: string;
}

export interface DirEntry {
  name: string;
  isDir: boolean;
  ignored: boolean;
}

export interface IndexProgress {
  root: string;
  count: number;
  done: boolean;
  elapsedMs: number;
}

export interface AcquireHit {
  path: string;
  score: number;
  indices: number[];
}

export interface AcquireResult {
  hits: AcquireHit[];
  matched: number;
  indexed: number;
  complete: boolean;
  micros: number;
}

export interface InquireQuery {
  pattern: string;
  regex: boolean;
  matchCase: boolean;
  wholeWord: boolean;
  include: string;
  exclude: string;
  maxMatches?: number;
  /** Relative paths to search first (open files). */
  priority?: string[];
}

export interface LineHit {
  line: number;
  col: number;
  preview: string;
  ranges: [number, number][];
}

export interface FileHits {
  path: string;
  hits: LineHit[];
}

export type InquireEvent =
  | { kind: "files"; files: FileHits[]; atMs: number }
  | { kind: "done"; files: number; matches: number; limitHit: boolean; cancelled: boolean; elapsedMs: number }
  | { kind: "error"; message: string };

export interface PreviewLine {
  line: number;
  before: string;
  after: string;
}

export interface ReplaceReport {
  filesChanged: number;
  replacements: number;
  errors: string[];
}

export const openWorkspace = (root: string) => invoke<WorkspaceInfo>("open_workspace", { root });
/** What walks and listings hide: .gitignore'd files (when `gitignore`) and the user's patterns. */
export const setWorkspaceFilters = (gitignore: boolean, exclude: string[]) => invoke<void>("set_workspace_filters", { gitignore, exclude });
export const workspaceStatus = () => invoke<{ count: number; done: boolean } | null>("workspace_status");
export const closeWorkspace = () => invoke<void>("close_workspace");
export const listDir = (path: string) => invoke<DirEntry[]>("list_dir", { path });
export const gitHead = (root: string) => invoke<string | null>("git_head", { root });
export const createFile = (path: string) => invoke<void>("create_file", { path });
export const createDir = (path: string) => invoke<void>("create_dir", { path });
export const renamePath = (from: string, to: string) => invoke<void>("rename_path", { from, to });
export const deletePaths = (paths: string[], permanent = false) => invoke<void>("delete_paths", { paths, permanent });
export const acquireQuery = (query: string, limit = 50) => invoke<AcquireResult | null>("acquire_query", { query, limit });
export const cancelJob = (id: number) => invoke<void>("cancel_job", { id });

export function inquireSearch(jobId: number, query: InquireQuery, onEvent: (e: InquireEvent) => void): Promise<void> {
  const channel = new Channel<InquireEvent>();
  channel.onmessage = onEvent;
  return invoke<void>("inquire_search", { jobId, query, onEvent: channel });
}

export const inquireReplacePreview = (path: string, query: InquireQuery, replacement: string) =>
  invoke<PreviewLine[]>("inquire_replace_preview", { path, query, replacement });

export const inquireReplace = (query: InquireQuery, replacement: string, targets: { path: string; skip: number[] }[]) =>
  invoke<ReplaceReport>("inquire_replace", { query, replacement, targets });

export const onIndexProgress = (cb: (p: IndexProgress) => void): Promise<UnlistenFn> => listen<IndexProgress>("workspace-index", (e) => cb(e.payload));
export const onWorkspaceChanged = (cb: (e: { root: string; paths: string[] }) => void): Promise<UnlistenFn> =>
  listen<{ root: string; paths: string[] }>("workspace-changed", (e) => cb(e.payload));

/** Joins a workspace-relative `/` path onto the root with Windows separators. */
export function absPath(root: string, rel: string): string {
  return `${root.replace(/[\\/]+$/, "")}\\${rel.replace(/\//g, "\\")}`;
}

/** The workspace-relative `/` path for an absolute path, or null when it is outside the root. */
export function relPath(root: string, abs: string): string | null {
  const r = root.replace(/[\\/]+$/, "").toLowerCase() + "\\";
  const a = abs.replace(/\//g, "\\");
  if (!a.toLowerCase().startsWith(r)) return null;
  return a.slice(r.length).replace(/\\/g, "/");
}

/**
 * Explorer tree. Folders load lazily (`list_dir` on expand) and are refreshed when the watcher
 * reports a change inside them. The visible tree is flattened into rows for a virtualised list, so
 * a folder with 10,000 entries costs the same to render as one with ten.
 */
import { absPath, listDir, type DirEntry } from "../ipc/workspace";
import { onChange, onOpen, workspace } from "./workspace.svelte";

export interface Row {
  rel: string;
  name: string;
  depth: number;
  isDir: boolean;
  ignored: boolean;
  expanded: boolean;
  loading: boolean;
}

interface DirNode {
  entries: DirEntry[] | null;
  loading: boolean;
  error: string | null;
}

/** `version` bumps on every structural change; components derive their rows from it. */
export const tree = $state({ version: 0, selected: null as string | null });

const nodes = new Map<string, DirNode>();
const expanded = new Set<string>();

const join = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
export const parentOf = (rel: string) => (rel.includes("/") ? rel.slice(0, rel.lastIndexOf("/")) : "");

function bump() {
  tree.version++;
}

async function load(dir: string) {
  const root = workspace.root;
  if (!root) return;
  const node = nodes.get(dir) ?? { entries: null, loading: false, error: null };
  node.loading = true;
  nodes.set(dir, node);
  bump();
  try {
    node.entries = await listDir(dir ? absPath(root, dir) : root);
    node.error = null;
  } catch (e) {
    node.entries = [];
    node.error = String(e);
  } finally {
    node.loading = false;
    if (workspace.root === root) bump();
  }
}

export function isExpanded(rel: string) {
  return expanded.has(rel);
}

export async function expand(rel: string) {
  expanded.add(rel);
  if (!nodes.get(rel)?.entries) await load(rel);
  else bump();
}

export function collapse(rel: string) {
  expanded.delete(rel);
  bump();
}

export function toggle(rel: string) {
  return expanded.has(rel) ? collapse(rel) : expand(rel);
}

/** Collapses everything below the root. */
export function collapseAll() {
  expanded.clear();
  expanded.add("");
  bump();
}

/** Expands the folders above `rel` and selects it (auto-reveal of the active file). */
export async function reveal(rel: string) {
  const parts = rel.split("/");
  let dir = "";
  for (let i = 0; i < parts.length - 1; i++) {
    dir = join(dir, parts[i]);
    if (!expanded.has(dir) || !nodes.get(dir)?.entries) await expand(dir);
  }
  tree.selected = rel;
}

export function rows(): Row[] {
  void tree.version;
  const out: Row[] = [];
  const walk = (dir: string, depth: number) => {
    const node = nodes.get(dir);
    if (!node?.entries) return;
    for (const e of node.entries) {
      const rel = join(dir, e.name);
      const open = e.isDir && expanded.has(rel);
      out.push({ rel, name: e.name, depth, isDir: e.isDir, ignored: e.ignored, expanded: open, loading: !!nodes.get(rel)?.loading });
      if (open) walk(rel, depth + 1);
    }
  };
  walk("", 0);
  return out;
}

export function rootError(): string | null {
  return nodes.get("")?.error ?? null;
}

export function entryOf(rel: string): DirEntry | undefined {
  return nodes.get(parentOf(rel))?.entries?.find((e) => e.name === rel.slice(rel.lastIndexOf("/") + 1));
}

/* Watcher: re-list each loaded folder that had something change inside it (coalesced). */
let pendingDirs = new Set<string>();
let refreshTimer: ReturnType<typeof setTimeout> | undefined;

onChange((paths) => {
  for (const p of paths) {
    if (p.startsWith(".git/")) continue;
    const dir = parentOf(p);
    if (nodes.has(dir)) pendingDirs.add(dir);
    // A removed folder: forget its cached listing so a re-created one loads fresh.
    if (nodes.has(p)) pendingDirs.add(p);
  }
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => {
    const dirs = pendingDirs;
    pendingDirs = new Set();
    for (const d of dirs) {
      if (d === "" || expanded.has(d)) load(d);
      else nodes.delete(d);
    }
  }, 60);
});

onOpen((root) => {
  nodes.clear();
  expanded.clear();
  tree.selected = null;
  bump();
  if (root) {
    expanded.add("");
    load("");
  }
});

/** Expanded folders, for persisting per workspace. */
export function expandedList(): string[] {
  return [...expanded].filter((d) => d !== "");
}

export async function restoreExpanded(list: string[]) {
  // Parents first so each child's listing has somewhere to attach.
  for (const d of [...list].sort((a, b) => a.split("/").length - b.split("/").length)) {
    if (expanded.has(parentOf(d)) || parentOf(d) === "") await expand(d);
  }
}

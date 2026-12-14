/**
 * The open folder: root, name, branch, index progress and recent workspaces. Rust owns the walk,
 * index and watcher; this store mirrors what the UI shows and fans out change events to the
 * explorer tree and Inquire.
 */
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { closeWorkspace, gitHead, onIndexProgress, onWorkspaceChanged, openWorkspace, setWorkspaceFilters, workspaceStatus } from "../ipc/workspace";
import { excludePatterns, settings } from "../settings.svelte";
import { notify } from "../ui/overlays.svelte";

export const workspace = $state({
  root: null as string | null,
  name: "",
  branch: null as string | null,
  /** Files indexed so far, and whether the first walk has finished. */
  indexed: 0,
  indexing: false,
  recent: [] as string[],
});

type ChangeListener = (paths: string[]) => void;
const changeListeners = new Set<ChangeListener>();
const openListeners = new Set<(root: string | null) => void>();

export function onChange(fn: ChangeListener) {
  changeListeners.add(fn);
  return () => changeListeners.delete(fn);
}

export function onOpen(fn: (root: string | null) => void) {
  openListeners.add(fn);
  return () => openListeners.delete(fn);
}

let wiring: Promise<unknown> | null = null;
/** Registers the event listeners once, and resolves only when they are live: a small folder can
 * finish indexing before an unawaited `listen` is registered, which would lose the "done" event. */
function wire() {
  wiring ??= Promise.all([
    onIndexProgress((p) => {
      if (!workspace.root || p.root.toLowerCase() !== workspace.root.toLowerCase()) return;
      workspace.indexed = p.count;
      workspace.indexing = !p.done;
    }),
    onWorkspaceChanged((e) => {
      if (!workspace.root || e.root.toLowerCase() !== workspace.root.toLowerCase()) return;
      if (e.paths.includes(".git/HEAD")) refreshBranch();
      for (const fn of changeListeners) fn(e.paths);
    }),
  ]);
  return wiring;
}

async function refreshBranch() {
  if (!workspace.root) return;
  workspace.branch = await gitHead(workspace.root).catch(() => null);
}

export async function openFolder(root: string): Promise<boolean> {
  await wire();
  try {
    // Set before the call returns: progress events can arrive before `openWorkspace` resolves.
    workspace.indexing = true;
    workspace.indexed = 0;
    workspace.root = root;
    await applyFilters();
    const info = await openWorkspace(root);
    workspace.root = info.root;
    workspace.name = info.name;
    workspace.branch = null;
    workspace.recent = [info.root, ...workspace.recent.filter((r) => r.toLowerCase() !== info.root.toLowerCase())].slice(0, 12);
    refreshBranch();
    for (const fn of openListeners) fn(info.root);
    // A small folder may already be indexed (and its events may have raced the root update).
    const st = await workspaceStatus().catch(() => null);
    if (st && workspace.root === info.root && (st.done || st.count > workspace.indexed)) {
      workspace.indexed = st.count;
      workspace.indexing = !st.done;
    }
    return true;
  } catch (e) {
    workspace.root = null;
    workspace.indexing = false;
    notify(String(e), "error");
    workspace.recent = workspace.recent.filter((r) => r.toLowerCase() !== root.toLowerCase());
    return false;
  }
}

let appliedFilters = "";

/** Sends the hide settings to the backend; true when they changed since the last call. */
export async function applyFilters(): Promise<boolean> {
  const exclude = excludePatterns(settings.filesExclude);
  const key = JSON.stringify([settings.filesUseGitignore, exclude]);
  if (key === appliedFilters) return false;
  await setWorkspaceFilters(settings.filesUseGitignore, exclude);
  appliedFilters = key;
  return true;
}

export async function openFolderDialog() {
  const picked = await openDialog({ directory: true, multiple: false, title: "Open folder" });
  if (typeof picked === "string") await openFolder(picked);
}

export async function closeFolder() {
  await closeWorkspace().catch(() => {});
  workspace.root = null;
  workspace.name = "";
  workspace.branch = null;
  workspace.indexed = 0;
  workspace.indexing = false;
  for (const fn of openListeners) fn(null);
}

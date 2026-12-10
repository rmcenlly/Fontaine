/**
 * Named sessions: each is a set of tabs (files and notes), the folder they belong to and its
 * expanded tree, kept in `<data>/sessions/<id>.json`. One session is always active and is saved
 * as you work, so there is no "save session" step; switching stashes this one and restores the
 * other the way a restart would (lazily, unsaved text included).
 */
import { backupName, newStoreId, storeDelete, storeList, storeRead, storeWrite } from "../ipc/store";
import { dropAllTabs, flushStashes, restoreTabs, snapshotTabs, type PersistedTab } from "../tabs/tabs.svelte";
import { closeFolder, openFolder, workspace } from "../workspace/workspace.svelte";
import { collapseAll, expandedList, restoreExpanded } from "../workspace/tree.svelte";
import { confirmDialog, notify, openQuickPick, type PickItem } from "../ui/overlays.svelte";

export interface SessionFile {
  version: 1;
  id: string;
  name: string;
  /** Epoch ms of the last change. */
  updated: number;
  workspace: { root: string | null; expanded: string[] };
  tabs: PersistedTab[];
  activeIndex: number;
}

export interface SessionSummary {
  id: string;
  name: string;
  updated: number;
  files: number;
  notes: number;
  /** Files with unsaved changes (held in backups). */
  unsaved: number;
  root: string | null;
}

export const sessions = $state({
  activeId: "",
  list: [] as SessionSummary[],
  /** True while a switch is running: persistence pauses so a half-built session is never saved. */
  switching: false,
});

const fileName = (id: string) => `${id}.json`;
/** Last text written per session, so an unchanged session isn't rewritten on every persist. */
const lastWritten = new Map<string, string>();

function summarize(s: SessionFile): SessionSummary {
  return {
    id: s.id,
    name: s.name,
    updated: s.updated,
    files: s.tabs.filter((t) => t.path).length,
    notes: s.tabs.filter((t) => t.note).length,
    unsaved: s.tabs.filter((t) => t.path && t.dirty).length,
    root: s.workspace.root,
  };
}

function upsertSummary(s: SessionFile) {
  const sum = summarize(s);
  const i = sessions.list.findIndex((x) => x.id === s.id);
  if (i >= 0) sessions.list[i] = sum;
  else sessions.list.push(sum);
  sessions.list.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }));
}

async function readSession(id: string): Promise<SessionFile | null> {
  const raw = await storeRead("sessions", fileName(id)).catch(() => null);
  if (!raw) return null;
  try {
    const s = JSON.parse(raw) as SessionFile;
    if (s.version !== 1 || typeof s.name !== "string" || !Array.isArray(s.tabs)) return null;
    s.id = id;
    s.workspace ??= { root: null, expanded: [] };
    s.workspace.expanded ??= [];
    lastWritten.set(id, contentKey(s));
    return s;
  } catch {
    return null;
  }
}

/** Everything but the timestamp: what decides whether a write is needed. */
const contentKey = (s: SessionFile) => JSON.stringify({ ...s, updated: 0 });

async function writeSession(s: SessionFile, force = false) {
  const key = contentKey(s);
  if (!force && lastWritten.get(s.id) === key) return;
  s.updated = Date.now();
  await storeWrite("sessions", fileName(s.id), JSON.stringify(s));
  lastWritten.set(s.id, key);
  upsertSummary(s);
}

function blankSession(name: string): SessionFile {
  return { version: 1, id: newStoreId("s"), name, updated: Date.now(), workspace: { root: null, expanded: [] }, tabs: [], activeIndex: 0 };
}

/** The live session, from the open tabs and folder. */
function snapshotActive(): SessionFile | null {
  const cur = sessions.list.find((s) => s.id === sessions.activeId);
  if (!cur) return null;
  return {
    version: 1,
    id: cur.id,
    name: cur.name,
    updated: cur.updated,
    workspace: { root: workspace.root, expanded: workspace.root ? expandedList() : [] },
    ...snapshotTabs(),
  };
}

/** Saves the active session (called from `persistNow`). Paused while a switch is running. */
export async function writeActiveSession() {
  if (sessions.switching) return;
  const s = snapshotActive();
  if (s) await writeSession(s).catch(() => {});
}

/** Pre-sessions `state.json`: its tabs and folder become the first session. */
export interface LegacyState {
  session?: string;
  tabs?: PersistedTab[];
  activePath?: string | null;
  workspace?: { root: string | null; expanded?: string[] };
}

/**
 * Loads the session list and returns the session to restore: the one last active, else the most
 * recently used, else a new "Default" built from the old single-session state.
 */
export async function initSessions(legacy: LegacyState | null): Promise<SessionFile> {
  const names = await storeList("sessions").catch(() => [] as string[]);
  const all = (await Promise.all(names.filter((n) => n.endsWith(".json")).map((n) => readSession(n.slice(0, -5))))).filter((s): s is SessionFile => !!s);
  sessions.list = [];
  for (const s of all) upsertSummary(s);
  let active = all.find((s) => s.id === legacy?.session) ?? [...all].sort((a, b) => b.updated - a.updated)[0];
  if (!active) {
    active = blankSession("Default");
    if (legacy?.tabs?.length) {
      active.tabs = legacy.tabs;
      const i = legacy.activePath ? legacy.tabs.findIndex((t) => t.path?.toLowerCase() === legacy.activePath!.toLowerCase()) : 0;
      active.activeIndex = Math.max(0, i);
    }
    if (legacy?.workspace?.root) active.workspace = { root: legacy.workspace.root, expanded: legacy.workspace.expanded ?? [] };
    await writeSession(active, true).catch(() => {});
  }
  sessions.activeId = active.id;
  void pruneBackups(all.length ? all : [active]);
  return active;
}

/** Backups for files no session has open can never be restored: delete them. */
async function pruneBackups(all: SessionFile[]) {
  const keep = new Set(all.flatMap((s) => s.tabs.filter((t) => t.path).map((t) => backupName(t.path!))));
  for (const n of await storeList("backups").catch(() => [] as string[])) {
    if (!keep.has(n)) await storeDelete("backups", n).catch(() => {});
  }
}

/** Restores a session's folder; tabs are restored separately so they appear first. */
async function applyWorkspace(s: SessionFile) {
  const root = s.workspace.root;
  if (!root) {
    if (workspace.root) await closeFolder();
    return;
  }
  if (workspace.root?.toLowerCase() === root.toLowerCase()) {
    collapseAll();
    await restoreExpanded(s.workspace.expanded);
  } else if (await openFolder(root)) {
    await restoreExpanded(s.workspace.expanded);
  }
}

/**
 * Makes `target` the active session: stashes the current one (unsaved text included), drops its
 * tabs without asking, then restores the target's tabs (only the active one loads) and folder.
 */
async function swapTo(target: SessionFile) {
  sessions.switching = true;
  try {
    await flushStashes();
    const cur = snapshotActive();
    if (cur) await writeSession(cur).catch(() => {});
    dropAllTabs();
    sessions.activeId = target.id;
    upsertSummary(target);
    await restoreTabs(target);
    await applyWorkspace(target);
  } finally {
    sessions.switching = false;
  }
  await writeActiveSession();
  persistHook?.();
}

/** Set by app.svelte.ts so a switch also records the new active session in state.json. */
let persistHook: (() => void) | null = null;
export function onSessionChanged(fn: () => void) {
  persistHook = fn;
}

export async function switchSession(id: string) {
  if (id === sessions.activeId || sessions.switching) return;
  const target = await readSession(id);
  if (!target) {
    notify("That session couldn't be read.", "error");
    sessions.list = sessions.list.filter((s) => s.id !== id);
    return;
  }
  await swapTo(target);
}

const nameTaken = (name: string, except?: string) => sessions.list.some((s) => s.id !== except && s.name.toLowerCase() === name.toLowerCase());

/** A new, empty session (no tabs, no folder), made active. */
export async function newSession(name: string) {
  if (sessions.switching) return;
  const s = blankSession(name);
  await writeSession(s, true);
  await swapTo(s);
}

/** Copies the active session under a new name and switches to the copy. Notes are copied too. */
export async function saveSessionAs(name: string) {
  if (sessions.switching) return;
  await flushStashes();
  const cur = snapshotActive();
  if (!cur) return;
  const copy: SessionFile = { ...cur, id: newStoreId("s"), name, tabs: [] };
  for (const t of cur.tabs) {
    if (!t.note) {
      copy.tabs.push({ ...t });
      continue;
    }
    const id = newStoreId("n");
    const text = await storeRead("notes", t.note).catch(() => null);
    if (text !== null) await storeWrite("notes", id, text);
    copy.tabs.push({ ...t, note: id });
  }
  await writeSession(copy, true);
  await swapTo(copy);
}

export async function renameSession(id: string, name: string) {
  const s = id === sessions.activeId ? snapshotActive() : await readSession(id);
  if (!s) return;
  s.name = name;
  await writeSession(s, true);
}

/**
 * Deletes a session with its notes. The active one hands over to the most recently used other
 * session first; the last session can't be deleted (there is always one).
 */
export async function deleteSession(id: string) {
  if (sessions.switching) return;
  const others = sessions.list.filter((s) => s.id !== id).sort((a, b) => b.updated - a.updated);
  if (!others.length) return notify("There's always one session. Create another before deleting this one.");
  const victim = id === sessions.activeId ? snapshotActive() : await readSession(id);
  if (id === sessions.activeId) {
    const target = await readSession(others[0].id);
    if (!target) return;
    await swapTo(target);
  }
  await storeDelete("sessions", fileName(id)).catch(() => {});
  lastWritten.delete(id);
  sessions.list = sessions.list.filter((s) => s.id !== id);
  if (!victim) return;
  for (const t of victim.tabs) if (t.note) await storeDelete("notes", t.note).catch(() => {});
  // Backups only matter while some session still has the file open.
  const stillOpen = new Set<string>();
  for (const s of sessions.list) {
    const f = s.id === sessions.activeId ? snapshotActive() : await readSession(s.id);
    for (const t of f?.tabs ?? []) if (t.path) stillOpen.add(t.path.toLowerCase());
  }
  for (const t of victim.tabs) if (t.path && !stillOpen.has(t.path.toLowerCase())) await storeDelete("backups", backupName(t.path)).catch(() => {});
}

export function activeSessionName(): string {
  return sessions.list.find((s) => s.id === sessions.activeId)?.name ?? "";
}

/* ---------- Pickers ---------- */

export function sessionDetail(s: SessionSummary): string {
  const parts: string[] = [];
  if (s.root) parts.push(s.root.split(/[\\/]/).pop()!);
  if (s.files) parts.push(s.files === 1 ? "1 file" : `${s.files} files`);
  if (s.notes) parts.push(s.notes === 1 ? "1 note" : `${s.notes} notes`);
  if (!s.files && !s.notes) parts.push("empty");
  return parts.join(" · ");
}

/** Asks for a session name in the card drawer. */
export function promptSessionName(title: string, onName: (name: string) => void, opts: { initial?: string; except?: string } = {}) {
  openQuickPick({
    title,
    placeholder: "Name the session",
    noun: "sessions",
    initialQuery: opts.initial ?? "",
    acceptQuery: true,
    items: (q): PickItem[] => {
      const name = q.trim();
      if (!name) return [{ id: "::none", label: "Type a name", dim: true }];
      if (name.length > 60) return [{ id: "::none", label: "That name is too long (60 characters at most)", dim: true }];
      if (nameTaken(name, opts.except)) return [{ id: "::none", label: `There's already a session called ${name}`, dim: true }];
      return [{ id: "::ok", label: name, tag: "NAME", detail: "Enter to confirm" }];
    },
    onPick: (item, q) => {
      const name = q.trim();
      if (item?.id !== "::ok" || !name) return;
      onName(name);
    },
  });
}

export function pickSession() {
  const items: PickItem[] = sessions.list.map((s) => ({
    id: s.id,
    label: s.name,
    detail: sessionDetail(s),
    tag: s.id === sessions.activeId ? "CURRENT" : undefined,
  }));
  items.push({ id: "::new", label: "New session…", detail: "starts empty" });
  openQuickPick({
    title: "Sessions",
    placeholder: "Switch to a session",
    noun: "sessions",
    initialIndex: Math.min(1, items.length - 1),
    items,
    onPick: (item) => {
      if (!item) return;
      if (item.id === "::new") return promptNewSession();
      void switchSession(item.id);
    },
  });
}

export const promptNewSession = () => promptSessionName("New session", (n) => void newSession(n));
export const promptSaveSessionAs = () => promptSessionName("Save session as", (n) => void saveSessionAs(n));
export function promptRenameSession(id = sessions.activeId) {
  const s = sessions.list.find((x) => x.id === id);
  if (s) promptSessionName("Rename session", (n) => void renameSession(id, n), { initial: s.name, except: id });
}

function deleteMessage(s: SessionSummary): string {
  const lost: string[] = [];
  if (s.notes) lost.push(s.notes === 1 ? "its note" : `its ${s.notes} notes`);
  if (s.unsaved) lost.push(s.unsaved === 1 ? "unsaved changes to 1 file" : `unsaved changes to ${s.unsaved} files`);
  const files = "Files on disk are not touched.";
  return lost.length ? `This also deletes ${lost.join(" and ")}. ${files}` : files;
}

export async function confirmDeleteSession(id = sessions.activeId) {
  const s = sessions.list.find((x) => x.id === id);
  if (!s) return;
  if (sessions.list.length < 2) return notify("There's always one session. Create another before deleting this one.");
  const choice = await confirmDialog({
    title: `Delete the session ${s.name}?`,
    message: deleteMessage(s),
    buttons: [
      { label: "Delete", value: "delete", danger: true },
      { label: "Cancel", value: "cancel" },
    ],
  });
  if (choice === "delete") await deleteSession(id);
}

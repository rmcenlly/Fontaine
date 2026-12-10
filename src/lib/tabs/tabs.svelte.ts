import { EditorState, Text } from "@codemirror/state";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import {
  basename,
  copyFile,
  openFile,
  samePath,
  saveFile,
  statFile,
  unwatchFile,
  watchFile,
  type Eol,
  type FileMeta,
} from "../ipc/files";
import { createDocState, EOL_STR, lineSepC, indentC, indentExt, type EditorHooks } from "../editor/setup";
import { detectIndent } from "../editor/indent";
import { detectLanguage, languageLabel } from "../editor/languages";
import { settings } from "../settings.svelte";
import { confirmDialog, notify } from "../ui/overlays.svelte";

export interface Tab {
  id: string;
  path: string | null;
  title: string;
  untitledNo: number;
  pinned: boolean;
  loaded: boolean;
  loading: boolean;
  encoding: string;
  bom: boolean;
  eol: Eol;
  mixedEol: boolean;
  /** Encoding / EOL changed by the user since the last save. */
  metaChanged: boolean;
  dirty: boolean;
  conflict: "none" | "changed" | "deleted";
  large: boolean;
  readonly: boolean;
  binary: boolean;
  lossy: boolean;
  error: string | null;
  size: number;
  diskMtime: number;
  cursorLine: number;
  cursorCol: number;
  selections: number;
  selectedChars: number;
  insertSpaces: boolean;
  tabSize: number;
  language: string;
  /** `detectLanguage` id; picks the lazily loaded language pack. */
  languageId: string;
  /** Set by Change Language Mode; detection then leaves the language alone. */
  languageManual?: boolean;
}

/** CodeMirror states and the document as last loaded/saved live outside Svelte's reactivity. */
const docStates = new Map<string, EditorState>();
const cleanDocs = new Map<string, Text>();
/** Positions to restore when a lazily restored tab is first loaded. */
const pendingRestore = new Map<string, { anchor: number; head: number; scrollTop: number }>();
/** Scroll position per tab while it is in the background. */
export const scrollTops = new Map<string, number>();

let nextId = 1;
const newId = () => `t${nextId++}`;

export const tabsState = $state({
  tabs: [] as Tab[],
  activeId: null as string | null,
  /** Most-recently-used order of tab ids (Ctrl+Tab). */
  mru: [] as string[],
  recentFiles: [] as string[],
});

/** Notifies the editor view that the active document must be (re)installed. */
type Listener = (tab: Tab | null) => void;
const activeListeners = new Set<Listener>();
export function onActiveDocChange(fn: Listener) {
  activeListeners.add(fn);
  return () => activeListeners.delete(fn);
}
function emitActive() {
  const t = activeTab();
  for (const fn of activeListeners) fn(t);
}

export function activeTab(): Tab | null {
  return tabsState.tabs.find((t) => t.id === tabsState.activeId) ?? null;
}

export function getTab(id: string): Tab | undefined {
  return tabsState.tabs.find((t) => t.id === id);
}

export function getDocState(id: string): EditorState | undefined {
  return docStates.get(id);
}

/** Called by the editor view after each transaction so the stored state stays current. */
export function setDocState(id: string, state: EditorState) {
  docStates.set(id, state);
}

export function takeRestore(id: string) {
  const r = pendingRestore.get(id);
  pendingRestore.delete(id);
  return r;
}

function blankTab(partial: Partial<Tab>): Tab {
  return {
    id: newId(),
    path: null,
    title: "Untitled",
    untitledNo: 0,
    pinned: false,
    loaded: false,
    loading: false,
    encoding: "utf-8",
    bom: false,
    eol: "crlf",
    mixedEol: false,
    metaChanged: false,
    dirty: false,
    conflict: "none",
    large: false,
    readonly: false,
    binary: false,
    lossy: false,
    error: null,
    size: 0,
    diskMtime: 0,
    cursorLine: 1,
    cursorCol: 1,
    selections: 1,
    selectedChars: 0,
    insertSpaces: settings.insertSpaces,
    tabSize: settings.tabSize,
    ...languageFields(partial.path ?? null),
    ...partial,
  };
}

function hooksFor(id: string): EditorHooks {
  return {
    onDocChanged: (state) => {
      docStates.set(id, state);
      const tab = getTab(id);
      if (!tab) return;
      const clean = cleanDocs.get(id);
      const changed = !clean || clean.length !== state.doc.length || !clean.eq(state.doc);
      const dirty = changed || tab.metaChanged;
      if (tab.dirty !== dirty) tab.dirty = dirty;
      // Untitled documents follow their first line (`#!/bin/bash`, `<?xml`), as in VS Code.
      if (!tab.path && !tab.languageManual) {
        const l = detectLanguage(null, state.doc.line(1).text);
        if (l.id !== tab.languageId) Object.assign(tab, { language: l.label, languageId: l.id });
      }
    },
    onSelection: (state) => {
      const tab = getTab(id);
      if (!tab) return;
      const sel = state.selection;
      const line = state.doc.lineAt(sel.main.head);
      tab.cursorLine = line.number;
      tab.cursorCol = sel.main.head - line.from + 1;
      tab.selections = sel.ranges.length;
      tab.selectedChars = sel.ranges.reduce((n, r) => n + (r.to - r.from), 0);
    },
  };
}

/* ---------- Opening ---------- */

function nextUntitledNo(): number {
  const used = new Set(tabsState.tabs.filter((t) => !t.path).map((t) => t.untitledNo));
  let n = 1;
  while (used.has(n)) n++;
  return n;
}

export function newUntitled(text = "") {
  const no = nextUntitledNo();
  const tab = blankTab({ title: `Untitled-${no}`, untitledNo: no, loaded: true, eol: "crlf" });
  docStates.set(tab.id, createDocState(text, docOptions(tab), hooksFor(tab.id)));
  cleanDocs.set(tab.id, Text.empty);
  insertTab(tab);
  activate(tab.id);
  return tab;
}

function docOptions(tab: Tab) {
  return {
    eol: tab.eol,
    large: tab.large,
    readonly: tab.readonly,
    wrap: settings.wordWrap,
    tabSize: tab.tabSize,
    insertSpaces: tab.insertSpaces,
  };
}

function insertTab(tab: Tab) {
  const active = tabsState.tabs.findIndex((t) => t.id === tabsState.activeId);
  const firstUnpinned = tabsState.tabs.findIndex((t) => !t.pinned);
  let at = active >= 0 ? active + 1 : tabsState.tabs.length;
  if (firstUnpinned >= 0 && at < firstUnpinned) at = firstUnpinned;
  tabsState.tabs.splice(at, 0, tab);
}

function rememberRecent(path: string) {
  tabsState.recentFiles = [path, ...tabsState.recentFiles.filter((p) => !samePath(p, path))].slice(0, 30);
}

/** Opens `path` in a tab (or focuses the existing one). */
export async function openPath(path: string, opts: { activate?: boolean; restore?: { anchor: number; head: number; scrollTop: number }; pinned?: boolean } = {}) {
  const existing = tabsState.tabs.find((t) => samePath(t.path, path));
  if (existing) {
    if (opts.activate !== false) await activate(existing.id);
    return existing;
  }
  const tab = blankTab({ path, title: basename(path), pinned: !!opts.pinned });
  insertTab(tab);
  if (opts.restore) pendingRestore.set(tab.id, opts.restore);
  rememberRecent(path);
  if (opts.activate !== false) await activate(tab.id);
  return getTab(tab.id)!;
}

export async function openWithDialog() {
  const picked = await openDialog({ multiple: true, directory: false, title: "Open file" });
  if (!picked) return;
  const paths = Array.isArray(picked) ? picked : [picked];
  for (const p of paths) await openPath(p);
}

function applyMeta(tab: Tab, meta: FileMeta) {
  tab.encoding = meta.encoding;
  tab.bom = meta.bom;
  tab.eol = meta.eol;
  tab.mixedEol = meta.mixedEol;
  tab.binary = meta.binary;
  tab.lossy = meta.lossy;
  tab.readonly = meta.readonly;
  tab.size = meta.size;
  tab.diskMtime = meta.mtimeMs;
  tab.large = meta.size >= settings.largeFileBytes || meta.maxLineLen > 20000;
}

/** Loads (or reloads) a file-backed tab's content from disk. */
export async function loadTab(id: string, opts: { encoding?: string; keepView?: boolean } = {}) {
  const tab = getTab(id);
  if (!tab?.path) return;
  tab.loading = true;
  try {
    const { meta, text } = await openFile(tab.path, { encoding: opts.encoding });
    const t = getTab(id);
    if (!t) return;
    applyMeta(t, meta);
    t.error = null;
    t.conflict = "none";
    t.metaChanged = false;
    if (meta.binary) {
      t.loaded = true;
      docStates.delete(id);
      return;
    }
    const indent = detectIndent(text.length > 200_000 ? text.slice(0, 200_000) : text, { insertSpaces: settings.insertSpaces, size: settings.tabSize });
    t.insertSpaces = indent.insertSpaces;
    t.tabSize = indent.size;
    // Extensionless files (scripts, `LICENSE`) get a second look at their first line.
    if (!t.languageManual && t.languageId === "plaintext") Object.assign(t, languageFields(t.path, firstLine(text)));
    const prev = docStates.get(id);
    const state = createDocState(text, docOptions(t), hooksFor(id));
    docStates.set(id, state);
    cleanDocs.set(id, state.doc);
    if (opts.keepView && prev) {
      const head = Math.min(prev.selection.main.head, state.doc.length);
      pendingRestore.set(id, { anchor: head, head, scrollTop: scrollTops.get(id) ?? 0 });
    }
    t.dirty = false;
    t.loaded = true;
    watchFile(t.path!).catch(() => {});
  } catch (e) {
    const t = getTab(id);
    if (t) {
      t.error = String(e);
      t.loaded = true;
    }
  } finally {
    const t = getTab(id);
    if (t) t.loading = false;
    if (tabsState.activeId === id) emitActive();
  }
}

export async function activate(id: string) {
  const tab = getTab(id);
  if (!tab) return;
  tabsState.activeId = id;
  tabsState.mru = [id, ...tabsState.mru.filter((x) => x !== id)];
  if (!tab.loaded && !tab.loading && tab.path) {
    emitActive();
    await loadTab(id);
  } else {
    emitActive();
  }
}

/* ---------- Saving ---------- */

/** Called after every successful save with the written path (settings.json reload etc.). */
export const savedHooks = new Set<(path: string) => void>();

async function writeTab(tab: Tab, path: string, sourcePath: string | null): Promise<boolean> {
  const state = docStates.get(tab.id);
  if (!state) return false;
  try {
    const unchanged = !tab.dirty && !tab.metaChanged && sourcePath;
    let saved;
    if (unchanged && samePath(sourcePath, path)) {
      // Nothing to write: the file on disk already holds these exact bytes.
      const st = await statFile(path);
      if (st.exists && st.mtimeMs === tab.diskMtime && st.size === tab.size) return true;
      saved = await saveFile(path, state.sliceDoc(), tab.encoding, tab.bom);
    } else if (unchanged) {
      // Save As of an untouched file: copy the original bytes so the result is byte-identical.
      saved = await copyFile(sourcePath!, path);
    } else {
      saved = await saveFile(path, state.sliceDoc(), tab.encoding, tab.bom);
    }
    tab.diskMtime = saved.mtimeMs;
    tab.size = saved.size;
    cleanDocs.set(tab.id, state.doc);
    tab.dirty = false;
    tab.metaChanged = false;
    tab.conflict = "none";
    if (tab.mixedEol) tab.mixedEol = false;
    for (const fn of savedHooks) fn(path);
    return true;
  } catch (e) {
    const msg = String(e);
    if (msg.includes("cannot represent")) {
      const choice = await confirmDialog({
        title: `Can't save as ${tab.encoding.toUpperCase()}`,
        message: msg,
        detail: "Save as UTF-8 instead, or go back and change the text.",
        buttons: [
          { label: "Save as UTF-8", value: "utf8", primary: true },
          { label: "Cancel", value: "cancel" },
        ],
      });
      if (choice === "utf8") {
        tab.encoding = "utf-8";
        tab.bom = false;
        tab.metaChanged = true;
        return writeTab(tab, path, sourcePath);
      }
      return false;
    }
    notify(`Couldn't save ${basename(path)}. ${msg}`, "error");
    return false;
  }
}

export async function saveTab(id: string): Promise<boolean> {
  const tab = getTab(id);
  if (!tab || tab.binary || !tab.loaded) return false;
  if (!tab.path) return saveTabAs(id);
  if (tab.conflict === "changed") {
    const choice = await confirmDialog({
      title: "File changed on disk",
      message: `${tab.title} was changed by another program since you opened it.`,
      detail: "Overwrite it with your version, or reload theirs and lose your changes.",
      buttons: [
        { label: "Overwrite", value: "overwrite", danger: true },
        { label: "Reload theirs", value: "reload" },
        { label: "Cancel", value: "cancel" },
      ],
    });
    if (choice === "reload") {
      await loadTab(id, { keepView: true });
      return false;
    }
    if (choice !== "overwrite") return false;
  }
  return writeTab(tab, tab.path, tab.path);
}

export async function saveTabAs(id: string): Promise<boolean> {
  const tab = getTab(id);
  if (!tab || tab.binary || !tab.loaded) return false;
  const target = await saveDialog({ defaultPath: tab.path ?? `${tab.title}.txt`, title: "Save as" });
  if (!target) return false;
  const source = tab.path;
  const ok = await writeTab(tab, target, source);
  if (!ok) return false;
  if (!samePath(source, target)) {
    if (source) unwatchFile(source).catch(() => {});
    tab.path = target;
    tab.title = basename(target);
    if (!tab.languageManual) Object.assign(tab, languageFields(target));
    tab.untitledNo = 0;
    watchFile(target).catch(() => {});
    rememberRecent(target);
  }
  return true;
}

export async function saveAll() {
  for (const t of tabsState.tabs) if (t.dirty) await saveTab(t.id);
}

/* ---------- Closing ---------- */

async function confirmDiscard(tabs: Tab[]): Promise<"save" | "discard" | "cancel"> {
  const one = tabs.length === 1;
  const choice = await confirmDialog({
    title: one ? `Save changes to ${tabs[0].title}?` : `Save changes to ${tabs.length} files?`,
    message: one ? "Your changes will be lost if you don't save them." : tabs.map((t) => t.title).join(", "),
    buttons: [
      { label: one ? "Save" : "Save all", value: "save", primary: true },
      { label: "Don't save", value: "discard", danger: true },
      { label: "Cancel", value: "cancel" },
    ],
  });
  return choice as "save" | "discard" | "cancel";
}

function removeTab(id: string) {
  const tab = getTab(id);
  if (tab?.path) unwatchFile(tab.path).catch(() => {});
  const idx = tabsState.tabs.findIndex((t) => t.id === id);
  tabsState.tabs.splice(idx, 1);
  tabsState.mru = tabsState.mru.filter((x) => x !== id);
  docStates.delete(id);
  cleanDocs.delete(id);
  scrollTops.delete(id);
  pendingRestore.delete(id);
  if (tabsState.activeId === id) {
    const next = tabsState.mru[0] ?? tabsState.tabs[Math.min(idx, tabsState.tabs.length - 1)]?.id ?? null;
    tabsState.activeId = null;
    if (next) activate(next);
    else emitActive();
  }
}

export async function closeTab(id: string): Promise<boolean> {
  const tab = getTab(id);
  if (!tab) return true;
  if (tab.dirty) {
    const c = await confirmDiscard([tab]);
    if (c === "cancel") return false;
    if (c === "save" && !(await saveTab(id))) return false;
  }
  removeTab(id);
  return true;
}

export async function closeMany(ids: string[]): Promise<boolean> {
  const dirty = ids.map(getTab).filter((t): t is Tab => !!t && t.dirty);
  if (dirty.length) {
    const c = await confirmDiscard(dirty);
    if (c === "cancel") return false;
    if (c === "save") for (const t of dirty) if (!(await saveTab(t.id))) return false;
  }
  for (const id of ids) removeTab(id);
  return true;
}

export const closeOthers = (id: string) => closeMany(tabsState.tabs.filter((t) => t.id !== id && !t.pinned).map((t) => t.id));
export const closeAll = () => closeMany(tabsState.tabs.filter((t) => !t.pinned).map((t) => t.id));
export const closeToRight = (id: string) => {
  const i = tabsState.tabs.findIndex((t) => t.id === id);
  return closeMany(tabsState.tabs.slice(i + 1).filter((t) => !t.pinned).map((t) => t.id));
};

/* ---------- Ordering and pinning ---------- */

export function togglePin(id: string) {
  const tab = getTab(id);
  if (!tab) return;
  const from = tabsState.tabs.indexOf(tab);
  tabsState.tabs.splice(from, 1);
  tab.pinned = !tab.pinned;
  const firstUnpinned = tabsState.tabs.findIndex((t) => !t.pinned);
  const at = tab.pinned ? (firstUnpinned < 0 ? tabsState.tabs.length : firstUnpinned) : firstUnpinned < 0 ? tabsState.tabs.length : firstUnpinned;
  tabsState.tabs.splice(at, 0, tab);
}

/** Moves a tab to `to` (index in the current list), keeping pinned tabs ahead of unpinned ones. */
export function moveTab(id: string, to: number) {
  const from = tabsState.tabs.findIndex((t) => t.id === id);
  if (from < 0) return;
  const [tab] = tabsState.tabs.splice(from, 1);
  const pinnedCount = tabsState.tabs.filter((t) => t.pinned).length;
  let at = Math.max(0, Math.min(to, tabsState.tabs.length));
  at = tab.pinned ? Math.min(at, pinnedCount) : Math.max(at, pinnedCount);
  tabsState.tabs.splice(at, 0, tab);
}

export function cycle(delta: 1 | -1) {
  const n = tabsState.tabs.length;
  if (!n) return;
  const i = tabsState.tabs.findIndex((t) => t.id === tabsState.activeId);
  activate(tabsState.tabs[(i + delta + n) % n].id);
}

/* ---------- Encoding and line endings ---------- */

export async function reopenWithEncoding(id: string, encoding: string) {
  const tab = getTab(id);
  if (!tab?.path) return;
  if (tab.dirty) {
    const c = await confirmDialog({
      title: "Reopen with a different encoding?",
      message: "Reopening reads the file from disk again and discards your unsaved changes.",
      buttons: [
        { label: "Reopen", value: "ok", danger: true },
        { label: "Cancel", value: "cancel" },
      ],
    });
    if (c !== "ok") return;
  }
  await loadTab(id, { encoding, keepView: true });
}

export function saveWithEncoding(id: string, encoding: string, bom: boolean) {
  const tab = getTab(id);
  if (!tab) return;
  if (tab.encoding === encoding && tab.bom === bom) return;
  tab.encoding = encoding;
  tab.bom = bom;
  tab.metaChanged = true;
  tab.dirty = true;
}

/** Changes the line separator. Applies on save; the whole document is written with it. */
export function setEol(id: string, eol: Eol, view?: { dispatch: (tr: object) => void }) {
  const tab = getTab(id);
  const state = docStates.get(id);
  if (!tab || !state || (tab.eol === eol && !tab.mixedEol)) return;
  tab.eol = eol;
  tab.metaChanged = true;
  tab.dirty = true;
  const effects = lineSepC.reconfigure(EditorState.lineSeparator.of(EOL_STR[eol]));
  if (view && id === tabsState.activeId) view.dispatch({ effects });
  else docStates.set(id, state.update({ effects }).state);
}

export function setIndent(id: string, insertSpaces: boolean, size: number, view?: { dispatch: (tr: object) => void }) {
  const tab = getTab(id);
  const state = docStates.get(id);
  if (!tab || !state) return;
  tab.insertSpaces = insertSpaces;
  tab.tabSize = size;
  const effects = indentC.reconfigure(indentExt(size, insertSpaces));
  if (view && id === tabsState.activeId) view.dispatch({ effects });
  else docStates.set(id, state.update({ effects }).state);
}

/* ---------- External changes ---------- */

export async function handleExternalChange(path: string, removed: boolean) {
  const tab = tabsState.tabs.find((t) => samePath(t.path, path));
  if (!tab || !tab.loaded) return;
  const st = await statFile(path);
  if (!st.exists || removed) {
    if (!st.exists) tab.conflict = "deleted";
    return;
  }
  // Our own save. Size is checked too: copies keep the source's mtime on Windows.
  if (st.mtimeMs === tab.diskMtime && st.size === tab.size) return;
  if (tab.dirty) {
    tab.conflict = "changed";
    tab.diskMtime = tab.diskMtime; // keep ours; the banner offers reload
  } else {
    await loadTab(tab.id, { keepView: true });
  }
}

export function dirtyTabs(): Tab[] {
  return tabsState.tabs.filter((t) => t.dirty);
}

/* ---------- Persistence ---------- */

export interface PersistedTab {
  path: string;
  pinned: boolean;
  anchor: number;
  head: number;
  scrollTop: number;
}

export function snapshotTabs(): { tabs: PersistedTab[]; activePath: string | null; recentFiles: string[] } {
  const tabs: PersistedTab[] = [];
  for (const t of tabsState.tabs) {
    if (!t.path) continue; // untitled notes persist in M4
    const s = docStates.get(t.id);
    const r = pendingRestore.get(t.id);
    tabs.push({
      path: t.path,
      pinned: t.pinned,
      anchor: s?.selection.main.anchor ?? r?.anchor ?? 0,
      head: s?.selection.main.head ?? r?.head ?? 0,
      scrollTop: scrollTops.get(t.id) ?? r?.scrollTop ?? 0,
    });
  }
  return { tabs, activePath: activeTab()?.path ?? null, recentFiles: tabsState.recentFiles };
}

export async function restoreTabs(saved: { tabs?: PersistedTab[]; activePath?: string | null; recentFiles?: string[] } | null) {
  if (!saved) return;
  tabsState.recentFiles = (saved.recentFiles ?? []).slice(0, 30);
  for (const p of saved.tabs ?? []) {
    const tab = blankTab({ path: p.path, title: basename(p.path), pinned: p.pinned });
    tabsState.tabs.push(tab);
    pendingRestore.set(tab.id, { anchor: p.anchor, head: p.head, scrollTop: p.scrollTop });
  }
  const active = tabsState.tabs.find((t) => samePath(t.path, saved.activePath)) ?? tabsState.tabs[0];
  if (active) {
    tabsState.mru = [active.id, ...tabsState.tabs.filter((t) => t.id !== active.id).map((t) => t.id)];
    await activate(active.id);
  }
}

/** After a rename or move in the explorer: point tabs at the new path (a folder moves its files). */
export function retargetTabs(from: string, to: string) {
  const f = from.toLowerCase();
  for (const t of tabsState.tabs) {
    if (!t.path) continue;
    const p = t.path.toLowerCase();
    if (p !== f && !p.startsWith(f + "\\")) continue;
    const next = to + t.path.slice(from.length);
    unwatchFile(t.path).catch(() => {});
    t.path = next;
    t.title = basename(next);
    if (!t.languageManual) Object.assign(t, languageFields(next));
    if (t.conflict === "deleted") t.conflict = "none";
    watchFile(next).catch(() => {});
  }
}

function firstLine(text: string): string {
  const end = text.search(/[\r\n]/);
  return end < 0 ? text.slice(0, 500) : text.slice(0, Math.min(end, 500));
}

/** Sets a tab's language by hand (`id`), or returns it to detection (`null`). */
export function setLanguage(id: string, languageId: string | null) {
  const tab = getTab(id);
  if (!tab) return;
  if (languageId === null) {
    const state = docStates.get(id);
    Object.assign(tab, { languageManual: false }, languageFields(tab.path, state ? state.doc.line(1).text : ""));
  } else {
    Object.assign(tab, { languageManual: true, language: languageLabel(languageId), languageId });
  }
}

function languageFields(path: string | null, line = ""): { language: string; languageId: string } {
  const l = detectLanguage(path, line);
  return { language: l.label, languageId: l.id };
}

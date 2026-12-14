import { EditorState, Text, type ChangeSpec, type TransactionSpec } from "@codemirror/state";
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
import { saveFixes } from "../editor/saveFixes";
import { detectLanguage, languageLabel } from "../editor/languages";
import { settings } from "../settings.svelte";
import { confirmDialog, notify } from "../ui/overlays.svelte";
import { backupName, newStoreId, storeDelete, storeRead, storeWrite } from "../ipc/store";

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
  /** Untitled tabs are notes: their text lives in `<data>/notes/<noteId>.txt` until saved as a file. */
  noteId: string | null;
  /** Markdown only: text, live (rendered while editing), split (editor and preview) or preview. */
  mdView: MdView | null;
  /** A PDF, shown in the read-only viewer (no editor state). */
  pdf: boolean;
  /** Not a file: a git diff, or read-only text such as a stash's patch. Never persisted. */
  virtual: VirtualTab | null;
}

/** What a virtual tab shows. `key` identifies it, so opening the same thing again reuses the tab. */
export type VirtualTab =
  | { kind: "diff"; key: string; path: string; mode: "worktree" | "staged" }
  | { kind: "text"; key: string }
  /** The Settings editor. */
  | { kind: "settings"; key: string };

export type MdView = "text" | "live" | "split" | "preview";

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

/** Every edit to any tab's document (the Markdown preview re-renders from it). */
const docListeners = new Set<(id: string, state: EditorState) => void>();
export function onDocEdited(fn: (id: string, state: EditorState) => void) {
  docListeners.add(fn);
  return () => docListeners.delete(fn);
}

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
    noteId: null,
    mdView: null,
    pdf: false,
    virtual: null,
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
      scheduleStash(id);
      if (settings.autoSave === "afterDelay") scheduleAutoSave(id);
      for (const fn of docListeners) fn(id, state);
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

/* ---------- Notes and hot-exit backups ---------- */

/**
 * Unsaved work is stashed in the app data folder a moment after each edit, so quitting never has
 * to ask: a note's text goes to `notes/<noteId>.txt`; a dirty file's text, encoding and line
 * endings go to `backups/<hash of path>.json`, with the disk mtime and size it was based on.
 */
interface Backup {
  version: 1;
  path: string;
  text: string;
  encoding: string;
  bom: boolean;
  eol: Eol;
  baseMtime: number;
  baseSize: number;
}

/** Tab ids whose backup file exists on disk (so turning clean deletes it). */
const backedUp = new Set<string>();
/** Tab ids restored from a session: their first load looks for a backup. */
const restoreBackups = new Set<string>();
const stashTimers = new Map<string, ReturnType<typeof setTimeout>>();
const stashing = new Map<string, Promise<void>>();

function scheduleStash(id: string) {
  clearTimeout(stashTimers.get(id));
  const large = getTab(id)?.large;
  stashTimers.set(id, setTimeout(() => void runStash(id), large ? 2000 : 500));
}

function runStash(id: string): Promise<void> {
  clearTimeout(stashTimers.get(id));
  stashTimers.delete(id);
  // Chain per tab so an older write can never land after a newer one.
  const next = (stashing.get(id) ?? Promise.resolve()).then(() => stashNow(id)).catch(() => {});
  stashing.set(id, next);
  return next;
}

async function stashNow(id: string) {
  const tab = getTab(id);
  const state = docStates.get(id);
  if (!tab || !state || !tab.loaded) return;
  if (!tab.path) {
    if (tab.noteId) await storeWrite("notes", tab.noteId, state.sliceDoc());
    return;
  }
  const name = backupName(tab.path);
  if (!tab.dirty) {
    if (backedUp.delete(id)) await storeDelete("backups", name);
    return;
  }
  const b: Backup = {
    version: 1,
    path: tab.path,
    text: state.sliceDoc(),
    encoding: tab.encoding,
    bom: tab.bom,
    eol: tab.eol,
    baseMtime: tab.diskMtime,
    baseSize: tab.size,
  };
  await storeWrite("backups", name, JSON.stringify(b));
  backedUp.add(id);
}

/** Writes every pending note and backup now (before quitting or switching sessions). */
export async function flushStashes() {
  await Promise.all([...stashTimers.keys()].map(runStash));
  await Promise.all(stashing.values());
}

async function readBackup(path: string): Promise<Backup | null> {
  const raw = await storeRead("backups", backupName(path)).catch(() => null);
  if (!raw) return null;
  try {
    const b = JSON.parse(raw) as Backup;
    return b.version === 1 && samePath(b.path, path) && typeof b.text === "string" ? b : null;
  } catch {
    return null;
  }
}

/** Puts a backup's text over the disk text (`meta`), or over nothing when the file is gone. */
function applyBackup(t: Tab, b: Backup, meta: FileMeta | null) {
  const id = t.id;
  const prev = docStates.get(id);
  t.encoding = b.encoding;
  t.bom = b.bom;
  t.eol = b.eol;
  t.mixedEol = false;
  t.error = null;
  if (!meta) {
    t.conflict = "deleted";
    t.diskMtime = 0;
    t.size = 0;
    cleanDocs.set(id, Text.empty);
  } else {
    t.metaChanged = b.encoding !== meta.encoding || b.bom !== meta.bom || b.eol !== meta.eol;
    t.conflict = meta.mtimeMs !== b.baseMtime || meta.size !== b.baseSize ? "changed" : "none";
  }
  const state = createDocState(b.text, docOptions(t), hooksFor(id));
  docStates.set(id, state);
  const clean = cleanDocs.get(id);
  t.dirty = t.metaChanged || !clean || !clean.eq(state.doc);
  t.loaded = true;
  t.loading = false;
  backedUp.add(id);
  if (prev) {
    // Keep the restored cursor that was waiting for this load.
    const head = Math.min(prev.selection.main.head, state.doc.length);
    if (!pendingRestore.has(id)) pendingRestore.set(id, { anchor: head, head, scrollTop: scrollTops.get(id) ?? 0 });
  }
  if (!t.dirty) scheduleStash(id); // identical to disk after all: drop the backup
  if (tabsState.activeId === id) emitActive();
}

/** Deletes a tab's stashed text: its note, or its backup. The user chose to discard it. */
function discardStash(tab: Tab) {
  clearTimeout(stashTimers.get(tab.id));
  stashTimers.delete(tab.id);
  const wait = stashing.get(tab.id) ?? Promise.resolve();
  stashing.delete(tab.id);
  const hadBackup = backedUp.delete(tab.id);
  const path = tab.path;
  const noteId = tab.noteId;
  void wait.then(() => {
    if (noteId) return storeDelete("notes", noteId);
    if (path && (hadBackup || restoreBackups.has(tab.id))) return storeDelete("backups", backupName(path));
  }).catch(() => {});
  restoreBackups.delete(tab.id);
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
  const tab = blankTab({ title: `Untitled-${no}`, untitledNo: no, loaded: true, eol: settings.defaultEol, noteId: newStoreId("n") });
  docStates.set(tab.id, createDocState(text, docOptions(tab), hooksFor(tab.id)));
  cleanDocs.set(tab.id, Text.empty);
  insertTab(tab);
  const t = getTab(tab.id)!;
  if (text) {
    // Starting text never passes through onDocChanged: mark and stash it here.
    t.dirty = true;
    scheduleStash(t.id);
  }
  activate(tab.id);
  return t;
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

/**
 * Opens (or focuses) a virtual tab. A "text" tab is a read-only document with `text`; a "diff"
 * tab has no editor state of its own (the diff view builds its editors).
 */
export function openVirtual(spec: VirtualTab, title: string, opts: { text?: string; languageId?: string } = {}) {
  const existing = tabsState.tabs.find((t) => t.virtual?.key === spec.key);
  if (existing) {
    Object.assign(existing, { virtual: spec, title });
    if (spec.kind === "text" && opts.text !== undefined) {
      const state = createDocState(opts.text, docOptions(existing), hooksFor(existing.id));
      docStates.set(existing.id, state);
      cleanDocs.set(existing.id, state.doc);
    }
    void activate(existing.id);
    return existing;
  }
  const lang = opts.languageId ? { languageId: opts.languageId, language: languageLabel(opts.languageId) } : {};
  const tab = blankTab({ title, loaded: true, readonly: true, virtual: spec, eol: "lf", ...lang });
  if (spec.kind === "text") {
    const state = createDocState(opts.text ?? "", docOptions(tab), hooksFor(tab.id));
    docStates.set(tab.id, state);
    cleanDocs.set(tab.id, state.doc);
  }
  insertTab(tab);
  void activate(tab.id);
  return getTab(tab.id)!;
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

/** Loads (or reloads) a tab's content: a file from disk, or a note from the notes folder. */
export async function loadTab(id: string, opts: { encoding?: string; keepView?: boolean } = {}) {
  const tab = getTab(id);
  if (!tab) return;
  if (!tab.path) return loadNote(tab);
  if (/\.pdf$/i.test(tab.path)) {
    // PDFs open in the viewer; it reads the bytes itself.
    Object.assign(tab, { pdf: true, loaded: true, loading: false, readonly: true, binary: false, error: null, language: "PDF", languageId: "pdf" });
    restoreBackups.delete(id);
    if (tabsState.activeId === id) emitActive();
    return;
  }
  tab.loading = true;
  // A tab restored after a hot exit may have unsaved edits waiting in a backup.
  const backup = restoreBackups.delete(id) ? await readBackup(tab.path) : null;
  try {
    let disk: Awaited<ReturnType<typeof openFile>>;
    try {
      disk = await openFile(tab.path, { encoding: opts.encoding });
    } catch (e) {
      // The file is gone, but its unsaved text survived: show it, flagged as deleted.
      if (backup && getTab(id)) return applyBackup(getTab(id)!, backup, null);
      throw e;
    }
    const { meta, text } = disk;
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
    const indent = settings.detectIndentation
      ? detectIndent(text.length > 200_000 ? text.slice(0, 200_000) : text, { insertSpaces: settings.insertSpaces, size: settings.tabSize })
      : { insertSpaces: settings.insertSpaces, size: settings.tabSize };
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
    if (backup) applyBackup(t, backup, meta);
    else if (backedUp.has(id)) scheduleStash(id); // reloaded from disk: the old backup is stale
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

async function loadNote(tab: Tab) {
  const id = tab.id;
  tab.loading = true;
  const text = tab.noteId ? ((await storeRead("notes", tab.noteId).catch(() => null)) ?? "") : "";
  const t = getTab(id);
  if (!t) return;
  if (!t.languageManual) Object.assign(t, languageFields(null, firstLine(text)));
  docStates.set(id, createDocState(text, docOptions(t), hooksFor(id)));
  cleanDocs.set(id, Text.empty);
  t.dirty = text.length > 0;
  t.loaded = true;
  t.loading = false;
  if (tabsState.activeId === id) emitActive();
}

export async function activate(id: string) {
  const tab = getTab(id);
  if (!tab) return;
  tabsState.activeId = id;
  tabsState.mru = [id, ...tabsState.mru.filter((x) => x !== id)];
  if (!tab.loaded && !tab.loading) {
    emitActive();
    await loadTab(id);
  } else {
    emitActive();
  }
}

/* ---------- Saving ---------- */

/** Called after every successful save with the written path (settings.json reload etc.). */
export const savedHooks = new Set<(path: string) => void>();

/** The editor view, and which tab it is showing (Editor.svelte binds it). */
let boundView: { state: EditorState; dispatch: (spec: TransactionSpec) => void } | null = null;
let boundTab: () => string | null = () => null;

export function bindEditorView(view: NonNullable<typeof boundView>, tabId: () => string | null) {
  boundView = view;
  boundTab = tabId;
  return () => {
    if (boundView === view) boundView = null;
  };
}

/** Applies changes to a tab's document, through the view when it is the one on screen. */
function changeDoc(id: string, changes: ChangeSpec[]): EditorState | undefined {
  if (boundView && boundTab() === id) {
    boundView.dispatch({ changes, userEvent: "input.save" });
    return boundView.state;
  }
  const state = docStates.get(id);
  if (!state) return undefined;
  const next = state.update({ changes }).state;
  docStates.set(id, next);
  return next;
}

async function writeTab(tab: Tab, path: string, sourcePath: string | null, fixes = true): Promise<boolean> {
  let state = docStates.get(tab.id);
  if (!state) return false;
  if (fixes && (tab.dirty || tab.metaChanged) && !tab.readonly && (settings.trimTrailingWhitespace || settings.insertFinalNewline)) {
    const fixes = saveFixes(state, { trim: settings.trimTrailingWhitespace, finalNewline: settings.insertFinalNewline, markdown: tab.languageId === "markdown" });
    if (fixes.length) state = changeDoc(tab.id, fixes) ?? state;
  }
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
    if (backedUp.has(tab.id)) void runStash(tab.id);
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
    if (tab.noteId) {
      discardStash(tab);
      tab.noteId = null;
    }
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

/* ---------- Auto save ---------- */

const autoSaveTimers = new Map<string, ReturnType<typeof setTimeout>>();
const autoSaving = new Set<string>();

/** Auto save writes only files that are safe to write unasked: never notes, read-only files or conflicts. */
function autoSavable(t: Tab): boolean {
  return !!t.path && t.dirty && t.loaded && !t.binary && !t.readonly && !t.virtual && t.conflict === "none";
}

async function autoSaveTab(id: string) {
  const tab = getTab(id);
  if (!tab || !autoSavable(tab) || autoSaving.has(id)) return;
  autoSaving.add(id);
  try {
    // No trim or final newline: they would eat the space just typed while the user is still typing.
    await writeTab(tab, tab.path!, tab.path, false);
  } finally {
    autoSaving.delete(id);
  }
}

function scheduleAutoSave(id: string) {
  clearTimeout(autoSaveTimers.get(id));
  autoSaveTimers.set(
    id,
    setTimeout(() => {
      autoSaveTimers.delete(id);
      if (settings.autoSave === "afterDelay") void autoSaveTab(id);
    }, settings.autoSaveDelay),
  );
}

/** "When the window loses focus" auto save. */
export async function autoSaveAll() {
  for (const t of tabsState.tabs) if (autoSavable(t)) await autoSaveTab(t.id);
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

/** Removes a tab. `discard` also deletes its note or backup; a session switch keeps them. */
function removeTab(id: string, discard = true) {
  const tab = getTab(id);
  if (!tab) return;
  if (discard) discardStash(tab);
  else {
    clearTimeout(stashTimers.get(id));
    stashTimers.delete(id);
    stashing.delete(id);
    backedUp.delete(id);
    restoreBackups.delete(id);
  }
  if (tab.path) unwatchFile(tab.path).catch(() => {});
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

/** Restored tabs that were never shown may hold unsaved text: load them before asking. */
async function loadForClose(ids: string[]) {
  for (const id of ids) {
    const t = getTab(id);
    if (t && !t.loaded && (t.dirty || restoreBackups.has(id))) await loadTab(id);
  }
}

export async function closeTab(id: string): Promise<boolean> {
  await loadForClose([id]);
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
  await loadForClose(ids);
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
  scheduleStash(id);
}

/** Changes the line separator. Applies on save; the whole document is written with it. */
export function setEol(id: string, eol: Eol, view?: { dispatch: (tr: object) => void }) {
  const tab = getTab(id);
  const state = docStates.get(id);
  if (!tab || !state || (tab.eol === eol && !tab.mixedEol)) return;
  tab.eol = eol;
  tab.metaChanged = true;
  tab.dirty = true;
  scheduleStash(id);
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

/** A tab in a session file: a file (`path`) or a note (`note`, its id in the notes folder). */
export interface PersistedTab {
  path?: string;
  note?: string;
  untitledNo?: number;
  pinned: boolean;
  /** Had unsaved text (a note with content, or a file with a backup) when last saved. */
  dirty?: boolean;
  anchor: number;
  head: number;
  scrollTop: number;
}

export interface TabsSnapshot {
  tabs: PersistedTab[];
  activeIndex: number;
}

export function snapshotTabs(): TabsSnapshot {
  const tabs: PersistedTab[] = [];
  let activeIndex = 0;
  for (const t of tabsState.tabs) {
    if (!t.path && !t.noteId) continue;
    const s = docStates.get(t.id);
    const r = pendingRestore.get(t.id);
    if (t.id === tabsState.activeId) activeIndex = tabs.length;
    tabs.push({
      ...(t.path ? { path: t.path } : { note: t.noteId!, untitledNo: t.untitledNo }),
      pinned: t.pinned,
      // An unloaded restored tab keeps the flag it was restored with.
      dirty: t.dirty || undefined,
      anchor: s?.selection.main.anchor ?? r?.anchor ?? 0,
      head: s?.selection.main.head ?? r?.head ?? 0,
      scrollTop: scrollTops.get(t.id) ?? r?.scrollTop ?? 0,
    });
  }
  return { tabs, activeIndex };
}

/**
 * Recreates a session's tabs. Only the active one loads now; the rest load when first shown,
 * which is what keeps restarts and session switches instant whatever the tab count.
 * (`activePath` is the pre-sessions state format.)
 */
export async function restoreTabs(saved: (Partial<TabsSnapshot> & { activePath?: string | null }) | null) {
  if (!saved) return;
  for (const p of saved.tabs ?? []) {
    let tab: Tab;
    if (p.path) {
      tab = blankTab({ path: p.path, title: basename(p.path), pinned: p.pinned, dirty: !!p.dirty });
      restoreBackups.add(tab.id);
    } else if (p.note) {
      const no = p.untitledNo && !tabsState.tabs.some((t) => !t.path && t.untitledNo === p.untitledNo) ? p.untitledNo : nextUntitledNo();
      tab = blankTab({ title: `Untitled-${no}`, untitledNo: no, eol: "crlf", noteId: p.note, pinned: p.pinned, dirty: !!p.dirty });
    } else continue;
    tabsState.tabs.push(tab);
    pendingRestore.set(tab.id, { anchor: p.anchor, head: p.head, scrollTop: p.scrollTop });
  }
  const byPath = saved.activePath ? tabsState.tabs.find((t) => samePath(t.path, saved.activePath)) : undefined;
  const active = byPath ?? tabsState.tabs[saved.activeIndex ?? 0] ?? tabsState.tabs[0];
  if (active) {
    tabsState.mru = [active.id, ...tabsState.tabs.filter((t) => t.id !== active.id).map((t) => t.id)];
    await activate(active.id);
  }
}

/** Removes every tab without asking and without deleting notes or backups (session switch). */
export function dropAllTabs() {
  tabsState.activeId = null; // so removing the active tab doesn't load the next one
  for (const t of [...tabsState.tabs]) removeTab(t.id, false);
  tabsState.activeId = null;
  tabsState.mru = [];
  emitActive();
}

export function setRecentFiles(list: string[]) {
  tabsState.recentFiles = list.slice(0, 30);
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
    // A backup is keyed by path: move it with the file.
    if (backedUp.delete(t.id)) {
      storeDelete("backups", backupName(t.path)).catch(() => {});
      scheduleStash(t.id);
    }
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

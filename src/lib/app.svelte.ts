import { EditorView } from "@codemirror/view";
import { undo, redo } from "@codemirror/commands";
import { openSearchPanel, gotoLine } from "@codemirror/search";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getCurrentWebview } from "@tauri-apps/api/webview";
import { register, run, allCommands, getCommand, paletteKeywords } from "./commands/registry.svelte";
import {
  activate,
  activeTab,
  closeAll,
  closeTab,
  cycle,
  flushStashes,
  newUntitled,
  openPath,
  openVirtual,
  openWithDialog,
  reopenWithEncoding,
  saveAll,
  saveTab,
  saveTabAs,
  saveWithEncoding,
  setEol,
  setIndent,
  setLanguage,
  tabsState,
  togglePin,
  type Tab,
} from "./tabs/tabs.svelte";
import { basename, dataFilePath, dirname, loadJson, quit, saveJson, type Eol } from "./ipc/files";
import { settings, updateSettings } from "./settings.svelte";
import { open as openDialog } from "@tauri-apps/plugin-dialog";
import { allLanguages, detectLanguage, languageHint } from "./editor/languages";
import { activeThemeName, importedThemes, importThemeFile, refreshImportedThemes, removeImportedTheme, setActiveTheme, themeList, type ThemeSource } from "./theme/runtime.svelte";
import { closeQuickPick, notify, openQuickPick, type PickItem } from "./ui/overlays.svelte";
import { closeFolder, openFolderDialog, workspace } from "./workspace/workspace.svelte";
import { focusInquire, inquire as inquireState } from "./workspace/inquire.svelte";
const inquireShowReplace = () => (inquireState.showReplace = true);
import { absPath, acquireQuery } from "./ipc/workspace";
import { MD_VIEWS, cycleView, hasViews, isHtml, isMarkdown, onViewsChanged, rememberedViews, setView, viewOf, viewsFor } from "./markdown/views.svelte";
import { liveHtmlPreview } from "./ipc/markdown";
import { gitCommands } from "./git/commands";
import {
  closeTerminal,
  focusOrToggleTerminal,
  newTerminal,
  newTerminalWithShell,
  selectDefaultShell,
  terminals,
  toggleTerminal,
} from "./terminal/terminals.svelte";
import {
  confirmDeleteSession,
  onSessionChanged,
  pickSession,
  promptNewSession,
  promptRenameSession,
  promptSaveSessionAs,
  sessions,
  writeActiveSession,
  type LegacyState,
} from "./sessions/sessions.svelte";

export type SideView = "explorer" | "inquire" | "scm" | "sessions";

export const layout = $state({
  sidebarVisible: true,
  view: "explorer" as SideView,
  zoom: 1,
});

/** The single editor view, set by Editor.svelte. */
export const editorRef: { view: EditorView | null } = { view: null };

export function focusEditor() {
  editorRef.view?.focus();
}

/* ---------- Persistence of window state ---------- */

let persistTimer: ReturnType<typeof setTimeout> | undefined;
export function schedulePersist() {
  clearTimeout(persistTimer);
  persistTimer = setTimeout(persistNow, 400);
}

/**
 * `state.json` holds what is global (layout, recent files and folders, which session is active);
 * the active session's tabs and folder go to its own file in `sessions/`.
 */
export async function persistNow() {
  clearTimeout(persistTimer);
  if (sessions.switching) return;
  await Promise.all([
    saveJson("state", {
      version: 2,
      session: sessions.activeId,
      recentFiles: tabsState.recentFiles,
      markdownViews: rememberedViews(),
      layout: { sidebarVisible: layout.sidebarVisible, view: layout.view },
      workspace: { recent: workspace.recent },
    }).catch(() => {}),
    writeActiveSession(),
  ]);
}
onSessionChanged(() => void persistNow());
onViewsChanged(() => schedulePersist());

export type SavedState = LegacyState & {
  recentFiles?: string[];
  markdownViews?: unknown;
  layout?: Partial<typeof layout>;
  workspace?: { root: string | null; recent?: string[]; expanded?: string[] };
};

export async function loadAppState() {
  return loadJson<SavedState>("state").catch(() => null);
}

/* ---------- Pickers ---------- */

const ENCODINGS: [string, string][] = [
  ["utf-8", "UTF-8"],
  ["utf-8-bom", "UTF-8 with BOM"],
  ["utf-16le", "UTF-16 LE"],
  ["utf-16be", "UTF-16 BE"],
  ["windows-1252", "Western (Windows 1252)"],
  ["iso-8859-1", "Western (ISO 8859-1)"],
  ["iso-8859-15", "Western (ISO 8859-15)"],
  ["windows-1250", "Central European (Windows 1250)"],
  ["windows-1251", "Cyrillic (Windows 1251)"],
  ["koi8-r", "Cyrillic (KOI8-R)"],
  ["windows-1253", "Greek (Windows 1253)"],
  ["windows-1254", "Turkish (Windows 1254)"],
  ["windows-1255", "Hebrew (Windows 1255)"],
  ["windows-1256", "Arabic (Windows 1256)"],
  ["windows-1257", "Baltic (Windows 1257)"],
  ["windows-1258", "Vietnamese (Windows 1258)"],
  ["windows-874", "Thai (Windows 874)"],
  ["shift_jis", "Japanese (Shift JIS)"],
  ["euc-jp", "Japanese (EUC-JP)"],
  ["gbk", "Simplified Chinese (GBK)"],
  ["gb18030", "Simplified Chinese (GB18030)"],
  ["big5", "Traditional Chinese (Big5)"],
  ["euc-kr", "Korean (EUC-KR)"],
];

export function encodingLabel(tab: Tab): string {
  if (tab.encoding === "utf-8") return tab.bom ? "UTF-8 with BOM" : "UTF-8";
  if (tab.encoding === "utf-16le") return "UTF-16 LE";
  if (tab.encoding === "utf-16be") return "UTF-16 BE";
  return tab.encoding.toUpperCase();
}

export function pickEncoding() {
  const tab = activeTab();
  if (!tab || tab.binary) return;
  openQuickPick({
    title: "Encoding",
    placeholder: "Reopen or save with an encoding",
    noun: "actions",
    items: [
      { id: "reopen", label: "Reopen with encoding", detail: "Reads the file again", dim: !tab.path },
      { id: "save", label: "Save with encoding", detail: "Applies on the next save" },
    ],
    onPick: (item) => {
      if (!item) return;
      const mode = item.id;
      if (mode === "reopen" && !tab.path) return;
      openQuickPick({
        title: mode === "reopen" ? "Reopen with encoding" : "Save with encoding",
        placeholder: "Choose an encoding",
        noun: "encodings",
        initialIndex: Math.max(0, ENCODINGS.findIndex(([id]) => id === (tab.encoding === "utf-8" && tab.bom ? "utf-8-bom" : tab.encoding))),
        items: ENCODINGS.filter(([id]) => mode === "save" || id !== "utf-8-bom").map(([id, label]) => ({
          id,
          label,
          tag: id === (tab.encoding === "utf-8" && tab.bom ? "utf-8-bom" : tab.encoding) ? "CURRENT" : undefined,
          detail: id,
        })),
        onPick: (enc) => {
          if (!enc) return;
          if (mode === "reopen") reopenWithEncoding(tab.id, enc.id);
          else if (enc.id === "utf-8-bom") saveWithEncoding(tab.id, "utf-8", true);
          else saveWithEncoding(tab.id, enc.id, enc.id.startsWith("utf-16"));
          focusEditor();
        },
      });
    },
  });
}

export function pickEol() {
  const tab = activeTab();
  if (!tab || tab.binary) return;
  const items: PickItem[] = [
    { id: "lf", label: "LF", detail: "Line feed (Linux, macOS)" },
    { id: "crlf", label: "CRLF", detail: "Carriage return + line feed (Windows)" },
  ];
  openQuickPick({
    title: "Line endings",
    placeholder: tab.mixedEol ? "This file mixes line endings; pick one to normalise on save" : "Choose line endings",
    noun: "options",
    initialIndex: tab.eol === "crlf" ? 1 : 0,
    items,
    onPick: (item) => {
      if (item) setEol(tab.id, item.id as Eol, editorRef.view ?? undefined);
      focusEditor();
    },
  });
}

export function pickIndent() {
  const tab = activeTab();
  if (!tab) return;
  const items: PickItem[] = [];
  for (const spaces of [true, false]) for (const n of [2, 4, 8]) items.push({ id: `${spaces ? "s" : "t"}${n}`, label: spaces ? `Spaces: ${n}` : `Tab size: ${n}`, detail: spaces ? "Indent with spaces" : "Indent with tabs" });
  openQuickPick({
    title: "Indentation",
    placeholder: "Indent using…",
    noun: "options",
    initialIndex: Math.max(0, items.findIndex((i) => i.id === `${tab.insertSpaces ? "s" : "t"}${tab.tabSize}`)),
    items,
    onPick: (item) => {
      if (item) setIndent(tab.id, item.id[0] === "s", Number(item.id.slice(1)), editorRef.view ?? undefined);
      focusEditor();
    },
  });
}

/** Words people search for the theme picker with (the palette matches them in any order). */
export const THEME_KEYWORDS = "colour change switch select set dark light mode appearance";

const SOURCE_LABEL: Record<ThemeSource, string> = { fontaine: "Fontaine", vscode: "VS Code", imported: "Imported" };

export async function pickTheme() {
  // One quick IPC so themes imported in another window or by hand show up.
  await refreshImportedThemes();
  const items: PickItem[] = [
    { id: "system", label: "Follow system", detail: `${settings.themeLight} / ${settings.themeDark}` },
    ...themeList().map((t) => ({ id: t.name, label: t.name, detail: SOURCE_LABEL[t.source] })),
    { id: "::import", label: "Import a VS Code theme…", detail: "choose a .json theme file" },
  ];
  const before = settings.theme;
  openQuickPick({
    title: "Theme",
    placeholder: "Choose a colour theme",
    noun: "themes",
    initialIndex: Math.max(0, items.findIndex((i) => i.id === settings.theme)),
    items: items.map((i) => ({ ...i, tag: i.id === before ? "CURRENT" : undefined })),
    onPick: (item) => {
      if (!item) return;
      if (item.id === "::import") return void importTheme();
      updateSettings({ theme: item.id });
      setActiveTheme();
    },
  });
}

/** Imports a VS Code colour theme file (JSONC, `include`s resolved) and switches to it. */
export async function importTheme() {
  const picked = await openDialog({
    multiple: false,
    directory: false,
    title: "Import a VS Code colour theme",
    filters: [{ name: "VS Code theme", extensions: ["json", "jsonc"] }],
  });
  if (!picked || Array.isArray(picked)) return;
  try {
    const name = await importThemeFile(picked);
    updateSettings({ theme: name });
    await setActiveTheme();
    notify(`Imported ${name}.`);
  } catch (e) {
    notify(`Couldn't import that theme: ${e}`, "error");
  }
}

export async function pickRemoveTheme() {
  const list = await refreshImportedThemes();
  if (!list.length) return notify("No imported themes to remove.");
  openQuickPick({
    title: "Remove imported theme",
    placeholder: "Choose a theme to remove",
    noun: "themes",
    items: importedThemes().map((t) => ({ id: t.file, label: t.name, detail: t.type })),
    onPick: async (item) => {
      const t = list.find((x) => x.file === item?.id);
      if (!t) return;
      await removeImportedTheme(t);
      // The removed theme may be in use: fall back to following the system.
      const s: Partial<typeof settings> = {};
      if (settings.theme === t.name) s.theme = "system";
      if (settings.themeLight === t.name) s.themeLight = "Fontaine Light";
      if (settings.themeDark === t.name) s.themeDark = "Fontaine Dark";
      if (Object.keys(s).length) updateSettings(s);
      await setActiveTheme();
      notify(`Removed ${t.name}.`);
    },
  });
}

/** Change Language Mode: pick a language for the active tab, or go back to detection. */
export function pickLanguage() {
  const tab = activeTab();
  if (!tab) return;
  const detected = detectLanguage(tab.path);
  const items: PickItem[] = [
    { id: "::auto", label: "Auto detect", detail: tab.languageManual ? `back to detection` : `currently ${detected.label}` },
    ...allLanguages()
      .sort((a, b) => a.label.localeCompare(b.label))
      .map((l) => ({ id: l.id, label: l.label, detail: languageHint(l.id) || undefined, tag: l.id === tab.languageId ? "CURRENT" : undefined })),
  ];
  openQuickPick({
    title: "Language",
    placeholder: "Choose a language for this file",
    noun: "languages",
    initialIndex: Math.max(0, items.findIndex((i) => i.id === tab.languageId)),
    items,
    onPick: (item) => {
      if (item) setLanguage(tab.id, item.id === "::auto" ? null : item.id);
      focusEditor();
    },
  });
}

/** View picker (status bar): text, live (Markdown), split or preview; HTML adds a live window. */
export function pickMdView() {
  const tab = activeTab();
  if (!hasViews(tab)) return;
  const cur = viewOf(tab);
  const views = MD_VIEWS.filter((v) => viewsFor(tab).includes(v.id));
  const items: PickItem[] = views.map((v) => ({ id: v.id, label: v.label, detail: v.detail, tag: v.id === cur ? "CURRENT" : undefined }));
  if (isHtml(tab) && tab.path) items.push({ id: "::live", label: "Live preview window", detail: "runs the page's scripts in a separate window; reloads on save" });
  openQuickPick({
    title: isHtml(tab) ? "HTML view" : "Markdown view",
    placeholder: "Show this file as…",
    noun: "views",
    initialIndex: Math.max(0, views.findIndex((v) => v.id === cur)),
    items,
    onPick: (item) => {
      if (item?.id === "::live") return void openLiveHtml();
      if (item) setView(tab, item.id as (typeof MD_VIEWS)[number]["id"]);
      focusEditor();
    },
  });
}

/** HTML: the page with its scripts running, in a window of its own (a second renderer). */
export async function openLiveHtml() {
  const tab = activeTab();
  if (!isHtml(tab) || !tab.path) return;
  if (tab.dirty) notify("The live preview shows the file as saved. Save to see your changes.");
  await liveHtmlPreview(tab.path).catch((e) => notify(`Couldn't open the live preview: ${e}`, "error"));
}

export function pickDensity() {
  openQuickPick({
    title: "Density",
    placeholder: "Row height and code size",
    noun: "options",
    initialIndex: settings.density === "compact" ? 0 : 1,
    items: [
      { id: "compact", label: "Compact", detail: "22px rows, 13px code" },
      { id: "comfortable", label: "Comfortable", detail: "26px rows, 14px code" },
    ],
    onPick: (item) => {
      if (!item) return;
      updateSettings({ density: item.id as "compact" | "comfortable" });
    },
  });
}

function extTag(path: string | null): string {
  if (!path) return "NOTE";
  const name = basename(path);
  const dot = name.lastIndexOf(".");
  return dot > 0 ? name.slice(dot + 1).toUpperCase().slice(0, 6) : "FILE";
}

/** Acquire hit from the workspace index: name on the card, relative folder after it. */
function hitItem(h: { path: string; indices: number[] }): PickItem {
  const cut = h.path.lastIndexOf("/") + 1;
  const name = h.path.slice(cut);
  return {
    id: `path:${absPath(workspace.root!, h.path)}`,
    label: name,
    tag: extTag(name),
    detail: cut ? h.path.slice(0, cut - 1).replace(/\//g, "\\") : "",
    labelHits: h.indices.filter((i) => i >= cut).map((i) => i - cut),
  };
}

/**
 * Acquire. With no query it shows open editors and recent files (most recent first). With a query
 * and a folder open, each keystroke matches the whole workspace index in Rust.
 */
export function openAcquire(initialQuery = "") {
  const seen = new Set<string>();
  const items: PickItem[] = [];
  for (const id of tabsState.mru) {
    const t = tabsState.tabs.find((x) => x.id === id);
    if (!t) continue;
    if (t.path) seen.add(t.path.toLowerCase());
    items.push({ id: `tab:${t.id}`, label: t.title, tag: extTag(t.path), detail: t.path ? dirname(t.path) : "Unsaved note", keywords: t.path ?? "" });
  }
  for (const p of tabsState.recentFiles) {
    if (seen.has(p.toLowerCase())) continue;
    items.push({ id: `path:${p}`, label: basename(p), tag: extTag(p), detail: dirname(p), keywords: p });
  }
  openQuickPick({
    title: "Acquire",
    placeholder: workspace.root ? `Acquire a file in ${workspace.name} by name` : "Acquire a file by name (open editors and recent files)",
    hint: "Enter to open · : to go to a line",
    noun: "cards",
    initialQuery,
    initialIndex: initialQuery ? 0 : Math.min(1, items.length - 1),
    acceptQuery: true,
    empty: workspace.root ? "No file in this folder matches." : "No matching files. Open a folder (Ctrl+K Ctrl+O) to Acquire across a whole workspace.",
    search: workspace.root
      ? async (q) => {
          const query = q.trim();
          if (!query || query.startsWith(":")) return null;
          // 30 cards: the drawer shows ~18, and every card rendered costs time per keystroke.
          // Refining the query beats scrolling a long fuzzy list.
          const r = await acquireQuery(query, 30).catch(() => null);
          if (!r) return null;
          return { items: r.hits.map(hitItem), total: r.indexed, matched: r.matched, partial: !r.complete };
        }
      : undefined,
    items: (q) => {
      if (q.startsWith(":")) {
        const n = parseInt(q.slice(1), 10);
        return [{ id: "line", label: isNaN(n) ? "Type a line number" : `Go to line ${n}`, tag: "LINE" }];
      }
      return items;
    },
    onPick: (item, q) => {
      if (q.startsWith(":")) {
        const [line, col] = q.slice(1).split(/[:,]/).map((x) => parseInt(x, 10));
        goToLine(line, col);
        return;
      }
      if (!item) return;
      if (item.id.startsWith("tab:")) activate(item.id.slice(4));
      else openPath(item.id.slice(5));
      requestAnimationFrame(focusEditor);
    },
  });
}

/** Selects columns [from, to) (UTF-16, 0-based) on a 1-based line and scrolls it to the middle. */
export function selectInLine(line: number, from: number, to: number, focus = false) {
  const view = editorRef.view;
  if (!view) return;
  const l = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
  const a = Math.min(l.from + from, l.to);
  const b = Math.min(l.from + to, l.to);
  view.dispatch({ selection: { anchor: a, head: b }, effects: EditorView.scrollIntoView(a, { y: "center" }) });
  if (focus) view.focus();
}

export function goToLine(line: number, col = 1) {
  const view = editorRef.view;
  if (!view || isNaN(line)) return;
  const l = view.state.doc.line(Math.max(1, Math.min(line, view.state.doc.lines)));
  const pos = Math.min(l.from + Math.max(0, (col || 1) - 1), l.to);
  view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
  view.focus();
}

export function openPalette(initialQuery = "") {
  openQuickPick({
    title: "Commands",
    placeholder: "Type a command",
    noun: "commands",
    initialQuery,
    items: allCommands().map((c) => ({
      id: c.id,
      // Category goes in the tag column (DESIGN.md section 6); the full "File: Save" still matches.
      label: c.title,
      tag: c.category?.toUpperCase(),
      keywords: paletteKeywords(c),
      keys: c.key,
      dim: c.when ? !c.when() : false,
    })),
    onPick: (item) => {
      if (!item) return;
      closeQuickPick();
      // Unavailable commands are listed dimmed; picking one says so rather than doing nothing.
      const c = getCommand(item.id);
      if (c?.when && !c.when()) {
        notify(`${c.title} isn't available here${c.whenHint ? `: ${c.whenHint}` : "."}`);
        return;
      }
      requestAnimationFrame(() => run(item.id));
    },
  });
}

/** Ctrl+Tab: MRU list, accept when Ctrl is released (VS Code behaviour). */
export function openEditorSwitcher(reverse = false) {
  const items: PickItem[] = tabsState.mru
    .map((id) => tabsState.tabs.find((t) => t.id === id))
    .filter((t): t is Tab => !!t)
    .map((t) => ({ id: t.id, label: t.title, tag: extTag(t.path), detail: t.path ? dirname(t.path) : "Unsaved note" }));
  if (items.length < 2) return;
  openQuickPick({
    title: "Open editors",
    placeholder: "Switch editor",
    noun: "editors",
    holdKey: "Control",
    initialIndex: reverse ? items.length - 1 : 1,
    items,
    onPick: (item) => {
      if (item) activate(item.id);
      requestAnimationFrame(focusEditor);
    },
  });
}

/* ---------- Window ---------- */

/**
 * Hot exit: nothing to ask. Notes and unsaved changes are already stashed (or are now), and the
 * next launch puts everything back as it was.
 */
export async function requestQuit() {
  await flushStashes();
  await persistNow();
  await quit();
}

/** Sets the window zoom (a factor; 1 = 100%). Ctrl+0 returns to the baseZoom setting. */
export function setZoom(z: number) {
  layout.zoom = Math.round(Math.max(0.5, Math.min(3, z)) * 100) / 100;
  getCurrentWebview().setZoom(layout.zoom).catch(() => {});
}

export const baseZoomFactor = () => settings.baseZoom / 100;

/** Ctrl+Shift+F: always shows and focuses Inquire, prefilled with the selection (VS Code behaviour). */
function showInquire(replace = false) {
  layout.view = "inquire";
  layout.sidebarVisible = true;
  schedulePersist();
  const view = editorRef.view;
  const sel = view ? view.state.sliceDoc(view.state.selection.main.from, view.state.selection.main.to) : "";
  if (replace) inquireShowReplace();
  focusInquire(sel || undefined);
}

/** Shows Source control and puts the cursor in the commit message. */
export function showScm() {
  layout.view = "scm";
  layout.sidebarVisible = true;
  schedulePersist();
  setTimeout(() => document.querySelector<HTMLTextAreaElement>(".scm .msg")?.focus(), 60);
}

export function toggleSidebar(view?: SideView) {
  if (view && (!layout.sidebarVisible || layout.view !== view)) {
    layout.view = view;
    layout.sidebarVisible = true;
  } else {
    layout.sidebarVisible = !layout.sidebarVisible;
  }
  schedulePersist();
}

async function openDataFile(name: string, seed: unknown) {
  const existing = await loadJson(name.replace(/\.json$/, ""));
  if (existing === null) await saveJson(name.replace(/\.json$/, ""), seed);
  await openPath(await dataFilePath(name));
}

/* ---------- Commands ---------- */

const hasEditor = () => !!activeTab() && !!editorRef.view;

export function registerCommands() {
  register(
    { id: "file.new", title: "New Text File", category: "File", key: "Ctrl+N", run: () => newUntitled() },
    { id: "file.open", title: "Open File…", category: "File", key: "Ctrl+O", run: openWithDialog },
    { id: "file.openFolder", title: "Open Folder…", category: "File", key: "Ctrl+K Ctrl+O", run: () => openFolderDialog() },
    { id: "file.closeFolder", title: "Close Folder", category: "File", key: "Ctrl+K F", when: () => !!workspace.root, run: () => closeFolder() },
    { id: "file.save", title: "Save", category: "File", key: "Ctrl+S", when: () => !!activeTab(), run: () => saveTab(activeTab()!.id) },
    { id: "file.saveAs", title: "Save As…", category: "File", key: "Ctrl+Shift+S", when: () => !!activeTab(), run: () => saveTabAs(activeTab()!.id) },
    { id: "file.saveAll", title: "Save All", category: "File", key: "Ctrl+K S", run: saveAll },
    { id: "file.close", title: "Close Editor", category: "File", key: "Ctrl+W", keys: ["Ctrl+F4"], when: () => !!activeTab(), run: () => closeTab(activeTab()!.id) },
    { id: "file.closeAll", title: "Close All Editors", category: "File", key: "Ctrl+K Ctrl+W", run: closeAll },
    { id: "file.pin", title: "Pin / Unpin Editor", category: "File", key: "Ctrl+K Shift+Enter", when: () => !!activeTab(), run: () => togglePin(activeTab()!.id) },
    { id: "file.revealRecent", title: "Open Recent…", category: "File", key: "Ctrl+R", run: () => openAcquire() },
    { id: "app.quit", title: "Exit", category: "File", key: "Alt+F4", run: requestQuit },

    { id: "edit.undo", title: "Undo", category: "Edit", hidden: true, run: () => editorRef.view && undo(editorRef.view) },
    { id: "edit.redo", title: "Redo", category: "Edit", hidden: true, run: () => editorRef.view && redo(editorRef.view) },
    { id: "edit.find", title: "Find", category: "Edit", when: hasEditor, run: () => editorRef.view && openSearchPanel(editorRef.view) },
    { id: "edit.gotoLine", title: "Go to Line…", category: "Go", key: "Ctrl+G", when: hasEditor, run: () => openAcquire(":") },
    { id: "edit.gotoLineNative", title: "Go to Line (inline)", hidden: true, run: () => editorRef.view && gotoLine(editorRef.view) },

    { id: "view.palette", title: "Show All Commands", category: "View", key: "Ctrl+Shift+P", keys: ["F1"], run: () => openPalette() },
    { id: "view.acquire", title: "Acquire File…", category: "Go", key: "Ctrl+P", keys: ["Ctrl+E"], run: () => openAcquire() },
    { id: "view.sidebar", title: "Toggle Sidebar", category: "View", key: "Ctrl+B", run: () => toggleSidebar() },
    { id: "view.explorer", title: "Show Explorer", category: "View", key: "Ctrl+Shift+E", run: () => toggleSidebar("explorer") },
    { id: "view.inquire", title: "Inquire in Folder", category: "View", key: "Ctrl+Shift+F", run: () => showInquire() },
    { id: "view.inquireReplace", title: "Replace in Folder", category: "View", key: "Ctrl+Shift+H", run: () => showInquire(true) },
    { id: "view.scm", title: "Show Source Control", category: "View", key: "Ctrl+Shift+G", run: () => toggleSidebar("scm") },
    { id: "view.sessions", title: "Show Sessions", category: "View", run: () => toggleSidebar("sessions") },
    { id: "view.terminal", title: "Toggle Terminal", category: "View", key: "Ctrl+J", run: () => toggleTerminal() },
    { id: "terminal.focus", title: "Focus Terminal", category: "Terminal", key: "Ctrl+`", run: () => focusOrToggleTerminal() },
    { id: "terminal.new", title: "New Terminal", category: "Terminal", key: "Ctrl+Shift+`", run: () => newTerminal() },
    { id: "terminal.newWithShell", title: "New Terminal with Shell…", category: "Terminal", run: () => newTerminalWithShell() },
    { id: "terminal.close", title: "Close Terminal", category: "Terminal", when: () => terminals.tabs.length > 0, run: () => closeTerminal() },
    { id: "terminal.selectShell", title: "Select Default Shell…", category: "Terminal", run: () => selectDefaultShell() },
    { id: "session.switch", title: "Switch Session…", category: "Session", key: "Ctrl+Alt+S", run: pickSession },
    { id: "session.new", title: "New Session…", category: "Session", run: promptNewSession },
    { id: "session.saveAs", title: "Save Session As…", category: "Session", run: promptSaveSessionAs },
    { id: "session.rename", title: "Rename Session…", category: "Session", run: () => promptRenameSession() },
    { id: "session.delete", title: "Delete Session…", category: "Session", when: () => sessions.list.length > 1, run: () => confirmDeleteSession() },
    {
      id: "view.wordWrap",
      title: "Toggle Word Wrap",
      category: "View",
      key: "Alt+Z",
      run: () => updateSettings({ wordWrap: !settings.wordWrap }),
    },
    { id: "view.theme", title: "Color Theme…", category: "Preferences", keywords: THEME_KEYWORDS, key: "Ctrl+K Ctrl+T", run: pickTheme },
    { id: "theme.import", title: "Import Color Theme…", category: "Preferences", keywords: "colour vs code", run: importTheme },
    { id: "theme.remove", title: "Remove Imported Color Theme…", category: "Preferences", keywords: "colour delete", run: pickRemoveTheme },
    { id: "view.density", title: "Density…", category: "Preferences", run: pickDensity },
    { id: "view.zoomIn", title: "Zoom In", category: "View", key: "Ctrl+=", keys: ["Ctrl+Shift+="], run: () => setZoom(layout.zoom + 0.1) },
    { id: "view.zoomOut", title: "Zoom Out", category: "View", key: "Ctrl+-", run: () => setZoom(layout.zoom - 0.1) },
    { id: "view.zoomReset", title: "Reset Zoom", category: "View", key: "Ctrl+0", run: () => setZoom(baseZoomFactor()) },
    {
      id: "pref.settings",
      title: "Open Settings",
      category: "Preferences",
      key: "Ctrl+,",
      keywords: "preferences options configure",
      run: () => void openVirtual({ kind: "settings", key: "settings" }, "Settings"),
    },
    {
      id: "pref.settingsJson",
      title: "Open Settings (JSON)",
      category: "Preferences",
      keywords: "preferences settings.json edit file",
      run: () => openDataFile("settings.json", $state.snapshot(settings)),
    },
    {
      id: "pref.colors",
      title: "Customize Colors (colors.json)",
      category: "Preferences",
      run: () =>
        openDataFile("colors.json", {
          "//": "Overrides for any VS Code colour key, like workbench.colorCustomizations. Use \"[Theme Name]\": { … } to target one theme.",
          [`[${activeThemeName()}]`]: {},
        }),
    },

    { id: "go.nextEditor", title: "Next Editor", category: "Go", key: "Ctrl+PageDown", run: () => cycle(1) },
    { id: "go.prevEditor", title: "Previous Editor", category: "Go", key: "Ctrl+PageUp", run: () => cycle(-1) },
    { id: "go.switchEditor", title: "Switch Editor (most recent)", category: "Go", key: "Ctrl+Tab", run: () => openEditorSwitcher(false) },
    { id: "go.switchEditorBack", title: "Switch Editor (least recent)", category: "Go", key: "Ctrl+Shift+Tab", hidden: true, run: () => openEditorSwitcher(true) },

    { id: "status.encoding", title: "Change File Encoding", category: "File", when: () => !!activeTab()?.loaded, run: pickEncoding },
    { id: "status.eol", title: "Change End of Line Sequence", category: "File", when: () => !!activeTab()?.loaded, run: pickEol },
    { id: "status.indent", title: "Change Indentation", category: "File", when: () => !!activeTab()?.loaded, run: pickIndent },
    { id: "status.language", title: "Change Language Mode…", category: "File", key: "Ctrl+K M", when: () => !!activeTab()?.loaded, run: pickLanguage },
    {
      id: "markdown.cycle",
      title: "Cycle View (Text, Live, Split, Preview)",
      category: "Preview",
      key: "Ctrl+Shift+V",
      keywords: "markdown md html toggle",
      whenHint: "it's for Markdown and HTML files.",
      when: () => hasViews(activeTab()),
      run: () => {
        cycleView(activeTab()!);
        focusEditor();
      },
    },
    {
      id: "markdown.fullWidth",
      title: "Toggle Markdown Full Width",
      category: "Markdown",
      keywords: "md wide width measure column reading preview live",
      whenHint: "it's for Markdown files.",
      when: () => isMarkdown(activeTab()),
      run: () => updateSettings({ markdownFullWidth: !settings.markdownFullWidth }),
    },
    {
      id: "html.live",
      title: "Open Live Preview Window",
      category: "Preview",
      keywords: "html browser scripts",
      whenHint: "it's for saved HTML files.",
      when: () => isHtml(activeTab()) && !!activeTab()?.path,
      run: openLiveHtml,
    },
    ...MD_VIEWS.map((v) => ({
      id: `markdown.${v.id}`,
      title: v.command,
      category: v.id === "live" ? "Markdown" : "Preview",
      keywords: v.keywords,
      whenHint: v.id === "live" ? "it's for Markdown files." : "it's for Markdown and HTML files.",
      when: () => viewsFor(activeTab()).includes(v.id),
      run: () => {
        setView(activeTab()!, v.id);
        focusEditor();
      },
    })),
    ...gitCommands(showScm),
  );
  for (let i = 1; i <= 9; i++) {
    register({
      id: `go.editor${i}`,
      title: `Open Editor ${i}`,
      hidden: true,
      key: `Alt+${i}`,
      run: () => {
        const t = i === 9 ? tabsState.tabs.at(-1) : tabsState.tabs[i - 1];
        if (t) activate(t.id);
      },
    });
  }
}

export async function windowControls(action: "min" | "max" | "close") {
  const w = getCurrentWindow();
  if (action === "min") await w.minimize();
  else if (action === "max") await w.toggleMaximize();
  else await requestQuit();
}

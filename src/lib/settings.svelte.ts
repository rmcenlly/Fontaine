import { loadJson, saveJson } from "./ipc/files";

/** User settings (`settings.json` in the app data folder). Opinionated, short list. */
export interface Settings {
  /** "system" follows the OS light/dark setting using `themeLight` / `themeDark`. */
  theme: string;
  themeLight: string;
  themeDark: string;
  density: "compact" | "comfortable";
  editorFontFamily: string;
  /** Code font size in px (the editor, code in Markdown; Markdown prose is 2px larger). */
  editorFontSize: number;
  /** 0 = automatic (1.54 × size); below 8 a multiple of the font size; otherwise px (as VS Code). */
  editorLineHeight: number;
  editorFontLigatures: boolean;
  lineNumbers: boolean;
  /** Typing an opening bracket or quote inserts its closing partner. */
  autoCloseBrackets: boolean;
  /** Draw spaces and tabs: nowhere, only at line ends, or everywhere. */
  renderWhitespace: "none" | "trailing" | "all";
  cursorBlinking: boolean;
  highlightCurrentLine: boolean;
  /** Let the last line scroll up to the top of the editor. */
  scrollBeyondLastLine: boolean;
  wordWrap: boolean;
  tabSize: number;
  insertSpaces: boolean;
  /** Opened files keep the indentation they use; off applies tabSize/insertSpaces to every file. */
  detectIndentation: boolean;
  /** On save: remove spaces and tabs at line ends (never in Markdown, where two mean a line break). */
  trimTrailingWhitespace: boolean;
  /** On save: end the file with a line break. */
  insertFinalNewline: boolean;
  /** Line ending for new files. */
  defaultEol: "crlf" | "lf";
  /** Save edited files by themselves: never, a moment after typing stops, or when the window loses focus. */
  autoSave: "off" | "afterDelay" | "onFocusChange";
  /** Milliseconds after the last edit before "afterDelay" saves. */
  autoSaveDelay: number;
  /** Zoom (%) that Ctrl+0 returns to and Fontaine starts at; Ctrl+= and Ctrl+- step from it. */
  baseZoom: number;
  /** Ctrl + mouse wheel zooms the window. */
  mouseWheelZoom: boolean;
  sidebarWidth: number;
  /** Hide what .gitignore (and .ignore) lists from the Explorer, Acquire and Inquire. Off shows them all. */
  filesUseGitignore: boolean;
  /** Patterns to hide everywhere, gitignore syntax, separated by commas or line breaks (e.g. "*.tmp, dist"). */
  filesExclude: string;
  /** Ask before deleting from the Explorer. */
  explorerConfirmDelete: boolean;
  /** Files at or above this many bytes open in large-file mode (no highlighting). */
  largeFileBytes: number;
  /** How a Markdown file opens the first time: "text", "live", "split" or "preview". */
  markdownDefaultView: "text" | "live" | "split" | "preview";
  /** Markdown live and preview fill the pane instead of a centred column (96rem). */
  markdownFullWidth: boolean;
  /** Git diffs: inline (one column) instead of side by side. */
  diffInline: boolean;
  /** Fetch from the remote every few minutes while a repository is open. */
  gitAutoFetch: boolean;
  /** Shell for new terminals: "pwsh", "powershell", "cmd", "gitbash", "wsl" or a path; empty picks the first found. */
  terminalShell: string;
  /** Height of the terminal panel in pixels. */
  terminalHeight: number;
  /** Terminal font; empty uses the editor font plus any installed Nerd Font for prompt icons. */
  terminalFontFamily: string;
  /** Terminal font size in px; 0 uses the editor's. */
  terminalFontSize: number;
  /** Lines each terminal keeps to scroll back through. */
  terminalScrollback: number;
}

export const DEFAULTS: Settings = {
  theme: "system",
  themeLight: "Fontaine Light",
  themeDark: "Fontaine Dark",
  density: "compact",
  editorFontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, monospace',
  editorFontSize: 13,
  editorLineHeight: 0,
  editorFontLigatures: false,
  lineNumbers: true,
  autoCloseBrackets: true,
  renderWhitespace: "none",
  cursorBlinking: true,
  highlightCurrentLine: true,
  scrollBeyondLastLine: false,
  wordWrap: false,
  tabSize: 4,
  insertSpaces: true,
  detectIndentation: true,
  trimTrailingWhitespace: false,
  insertFinalNewline: false,
  defaultEol: "crlf",
  autoSave: "off",
  autoSaveDelay: 1000,
  baseZoom: 100,
  mouseWheelZoom: false,
  sidebarWidth: 256,
  filesUseGitignore: true,
  filesExclude: ".DS_Store, Thumbs.db",
  explorerConfirmDelete: true,
  largeFileBytes: 2 * 1024 * 1024,
  markdownDefaultView: "text",
  markdownFullWidth: false,
  diffInline: false,
  gitAutoFetch: false,
  terminalShell: "",
  terminalHeight: 260,
  terminalFontFamily: "",
  terminalFontSize: 0,
  terminalScrollback: 5000,
};

export const settings: Settings = $state({ ...DEFAULTS });

let saveTimer: ReturnType<typeof setTimeout> | undefined;

export async function loadSettings() {
  const stored = await loadJson<Partial<Settings>>("settings").catch(() => null);
  if (stored && typeof stored === "object") Object.assign(settings, sanitize(stored));
}

function sanitize(s: Partial<Settings>): Partial<Settings> {
  const out: Partial<Settings> = {};
  for (const k of Object.keys(DEFAULTS) as (keyof Settings)[]) {
    if (k in s && typeof s[k] === typeof DEFAULTS[k]) (out as Record<string, unknown>)[k] = s[k];
  }
  if (out.density && !["compact", "comfortable"].includes(out.density)) delete out.density;
  if (out.markdownDefaultView && !["text", "live", "split", "preview"].includes(out.markdownDefaultView)) delete out.markdownDefaultView;
  if (out.renderWhitespace && !["none", "trailing", "all"].includes(out.renderWhitespace)) delete out.renderWhitespace;
  if (out.autoSave && !["off", "afterDelay", "onFocusChange"].includes(out.autoSave)) delete out.autoSave;
  if (out.defaultEol && !["crlf", "lf"].includes(out.defaultEol)) delete out.defaultEol;
  type NumKey = "editorFontSize" | "baseZoom" | "terminalFontSize" | "editorLineHeight" | "autoSaveDelay" | "terminalScrollback";
  const clamp = (k: NumKey, lo: number, hi: number) => {
    if (out[k] !== undefined && !(out[k]! >= lo && out[k]! <= hi)) delete out[k];
  };
  clamp("editorFontSize", 6, 72);
  clamp("editorLineHeight", 0, 150);
  clamp("terminalFontSize", 0, 72);
  clamp("baseZoom", 50, 300);
  clamp("autoSaveDelay", 100, 600000);
  clamp("terminalScrollback", 0, 1000000);
  return out;
}

/** `filesExclude` as a list of patterns. */
export function excludePatterns(value: string): string[] {
  return value.split(/[,\n]/).map((p) => p.trim()).filter((p) => p && !p.startsWith("#"));
}

/** Line height in px for a font size, per `editorLineHeight` (VS Code's rules). */
export function codeLineHeight(size: number, setting: number): number {
  if (!setting) return Math.round(size * 1.54);
  return Math.round(setting < 8 ? size * setting : setting);
}

export function updateSettings(patch: Partial<Settings>) {
  Object.assign(settings, patch);
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => saveJson("settings", $state.snapshot(settings)), 300);
}

/** Re-reads settings after the user saves settings.json in a tab. */
export async function reloadSettings() {
  Object.assign(settings, DEFAULTS);
  await loadSettings();
}

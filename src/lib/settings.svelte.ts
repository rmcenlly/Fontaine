import { loadJson, saveJson } from "./ipc/files";

/** User settings (`settings.json` in the app data folder). Opinionated, short list. */
export interface Settings {
  /** "system" follows the OS light/dark setting using `themeLight` / `themeDark`. */
  theme: string;
  themeLight: string;
  themeDark: string;
  density: "compact" | "comfortable";
  editorFontFamily: string;
  wordWrap: boolean;
  tabSize: number;
  insertSpaces: boolean;
  sidebarWidth: number;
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
}

export const DEFAULTS: Settings = {
  theme: "system",
  themeLight: "Fontaine Light",
  themeDark: "Fontaine Dark",
  density: "compact",
  editorFontFamily: '"Cascadia Code", "Cascadia Mono", Consolas, monospace',
  wordWrap: false,
  tabSize: 4,
  insertSpaces: true,
  sidebarWidth: 256,
  largeFileBytes: 2 * 1024 * 1024,
  markdownDefaultView: "text",
  markdownFullWidth: false,
  diffInline: false,
  gitAutoFetch: false,
  terminalShell: "",
  terminalHeight: 260,
  terminalFontFamily: "",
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
  return out;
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

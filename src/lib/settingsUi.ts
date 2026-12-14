/**
 * What the Settings editor shows: every key in `Settings`, grouped, with a title, a sentence of
 * help and the kind of control. `settingsUi.test.ts` checks that no setting is left out.
 */
import type { Settings } from "./settings.svelte";

export type SettingKind =
  | { type: "boolean" }
  | { type: "number"; min: number; max: number; step?: number; unit?: string }
  | { type: "string"; placeholder?: string; mono?: boolean }
  | { type: "enum"; options: { value: string; label: string }[] }
  /** A theme name; the options come from the installed themes at render time. */
  | { type: "theme"; system?: boolean }
  /** A shell id; the options come from the shells found on this machine. */
  | { type: "shell" };

export interface SettingDef {
  key: keyof Settings;
  group: string;
  title: string;
  description: string;
  kind: SettingKind;
  /** Extra words the search box matches. */
  keywords?: string;
}

export const GROUPS = ["Appearance", "Editor", "Files", "Markdown", "Git", "Terminal", "Layout"] as const;

export const SETTINGS_UI: SettingDef[] = [
  {
    key: "theme",
    group: "Appearance",
    title: "Colour Theme",
    description: "The colour theme. Follow system switches between the light and dark themes below with Windows' light or dark mode.",
    kind: { type: "theme", system: true },
    keywords: "color dark light mode",
  },
  { key: "themeLight", group: "Appearance", title: "Light Theme", description: "Used when following the system and Windows is in light mode.", kind: { type: "theme" }, keywords: "color" },
  { key: "themeDark", group: "Appearance", title: "Dark Theme", description: "Used when following the system and Windows is in dark mode.", kind: { type: "theme" }, keywords: "color" },
  {
    key: "density",
    group: "Appearance",
    title: "Density",
    description: "Row height in the sidebar, lists and pickers.",
    kind: {
      type: "enum",
      options: [
        { value: "compact", label: "Compact" },
        { value: "comfortable", label: "Comfortable" },
      ],
    },
    keywords: "spacing rows",
  },
  {
    key: "baseZoom",
    group: "Appearance",
    title: "Base Zoom",
    description: "The size of the whole window. Fontaine starts here; Ctrl+= and Ctrl+- zoom in steps of 10% and Ctrl+0 comes back to it.",
    kind: { type: "number", min: 50, max: 300, step: 10, unit: "%" },
    keywords: "zoom scale size dpi bigger smaller",
  },
  { key: "mouseWheelZoom", group: "Appearance", title: "Mouse Wheel Zoom", description: "Zoom the whole window with Ctrl and the mouse wheel.", kind: { type: "boolean" }, keywords: "zoom scroll ctrl" },
  {
    key: "editorFontFamily",
    group: "Editor",
    title: "Font Family",
    description: "Fonts for code, as a CSS font list: the first one installed is used.",
    kind: { type: "string", mono: true },
    keywords: "typeface cascadia consolas",
  },
  { key: "editorFontSize", group: "Editor", title: "Font Size", description: "Size of code, in the editor and in Markdown. Markdown prose is 2px larger.", kind: { type: "number", min: 6, max: 72, unit: "px" }, keywords: "text bigger smaller" },
  {
    key: "editorLineHeight",
    group: "Editor",
    title: "Line Height",
    description: "0 picks one from the font size. Below 8 it multiplies the font size (1.6 is 1.6 times); 8 or more is in pixels.",
    kind: { type: "number", min: 0, max: 150, step: 0.1 },
    keywords: "spacing leading",
  },
  { key: "editorFontLigatures", group: "Editor", title: "Font Ligatures", description: "Join character pairs such as => and != into one glyph, in fonts that have them (Cascadia Code does).", kind: { type: "boolean" }, keywords: "arrows" },
  { key: "lineNumbers", group: "Editor", title: "Line Numbers", description: "Show line numbers beside the code.", kind: { type: "boolean" }, keywords: "gutter" },
  { key: "autoCloseBrackets", group: "Editor", title: "Auto Close Brackets", description: "Typing an opening bracket or quote adds the closing one after the cursor.", kind: { type: "boolean" }, keywords: "quotes parentheses pairs" },
  { key: "highlightCurrentLine", group: "Editor", title: "Highlight Current Line", description: "Shade the line the cursor is on (not while text is selected).", kind: { type: "boolean" }, keywords: "active line" },
  { key: "cursorBlinking", group: "Editor", title: "Cursor Blinking", description: "Blink the text cursor. Off keeps it steady.", kind: { type: "boolean" }, keywords: "caret" },
  {
    key: "renderWhitespace",
    group: "Editor",
    title: "Show Whitespace",
    description: "Draw spaces as dots and tabs as arrows, or only mark spaces left at the ends of lines.",
    kind: {
      type: "enum",
      options: [
        { value: "none", label: "None" },
        { value: "trailing", label: "Trailing only" },
        { value: "all", label: "All" },
      ],
    },
    keywords: "spaces tabs render invisible",
  },
  { key: "scrollBeyondLastLine", group: "Editor", title: "Scroll Beyond Last Line", description: "Let the last line scroll up to the top of the editor.", kind: { type: "boolean" }, keywords: "end" },
  { key: "wordWrap", group: "Editor", title: "Word Wrap", description: "Wrap long lines at the edge of the editor instead of scrolling sideways (Alt+Z).", kind: { type: "boolean" }, keywords: "wrap lines" },
  { key: "tabSize", group: "Editor", title: "Tab Size", description: "Spaces per indent level for new files. Opened files keep the indentation they already use.", kind: { type: "number", min: 1, max: 16 }, keywords: "indent" },
  { key: "insertSpaces", group: "Editor", title: "Insert Spaces", description: "Indent with spaces rather than tab characters, for new files.", kind: { type: "boolean" }, keywords: "indent tabs" },
  {
    key: "detectIndentation",
    group: "Editor",
    title: "Detect Indentation",
    description: "Opened files keep the indentation they already use. Off uses Tab Size and Insert Spaces for every file.",
    kind: { type: "boolean" },
    keywords: "indent tabs spaces",
  },
  {
    key: "trimTrailingWhitespace",
    group: "Files",
    title: "Trim Trailing Whitespace",
    description: "On save, remove spaces and tabs at the ends of lines. Markdown files are left alone, since two trailing spaces there are a line break.",
    kind: { type: "boolean" },
    keywords: "save spaces clean",
  },
  {
    key: "autoSave",
    group: "Files",
    title: "Auto Save",
    description: "Save edited files by themselves. Untitled files and notes are never saved this way.",
    kind: {
      type: "enum",
      options: [
        { value: "off", label: "Off" },
        { value: "afterDelay", label: "After a delay" },
        { value: "onFocusChange", label: "When the window loses focus" },
      ],
    },
    keywords: "save automatically",
  },
  { key: "autoSaveDelay", group: "Files", title: "Auto Save Delay", description: "With Auto Save set to After a delay: how long after you stop typing to save.", kind: { type: "number", min: 100, max: 600000, step: 100, unit: "ms" }, keywords: "save automatically" },
  { key: "insertFinalNewline", group: "Files", title: "Insert Final Newline", description: "On save, end the file with a line break if it doesn't have one.", kind: { type: "boolean" }, keywords: "save eol end" },
  {
    key: "defaultEol",
    group: "Files",
    title: "Line Ending for New Files",
    description: "Opened files keep theirs; change one from the status bar.",
    kind: {
      type: "enum",
      options: [
        { value: "crlf", label: "CRLF (Windows)" },
        { value: "lf", label: "LF (Unix, macOS)" },
      ],
    },
    keywords: "eol newline crlf lf",
  },
  {
    key: "filesUseGitignore",
    group: "Files",
    title: "Follow .gitignore",
    description: "Hide what .gitignore lists from Explorer search, Acquire and Inquire; the Explorer shows it dimmed. Off treats ignored files like any other.",
    kind: { type: "boolean" },
    keywords: "ignore hide exclude git",
  },
  {
    key: "filesExclude",
    group: "Files",
    title: "Files to Hide",
    description: "Hidden everywhere: the Explorer, Acquire and Inquire. Patterns as in .gitignore, separated by commas: a name such as dist hides it in every folder, *.tmp hides by extension, /build only at the top.",
    kind: { type: "string", mono: true, placeholder: "dist, *.tmp" },
    keywords: "ignore hide exclude patterns glob",
  },
  { key: "explorerConfirmDelete", group: "Files", title: "Confirm Delete", description: "Ask before the Explorer deletes a file or folder.", kind: { type: "boolean" }, keywords: "explorer remove trash" },
  {
    key: "largeFileBytes",
    group: "Editor",
    title: "Large File Threshold",
    description: "Files at least this big open in large-file mode: no syntax colours or wrapping, so they stay fast.",
    kind: { type: "number", min: 0.1, max: 512, step: 0.1, unit: "MB" },
    keywords: "size performance",
  },
  {
    key: "markdownDefaultView",
    group: "Markdown",
    title: "Default View",
    description: "How a Markdown file opens the first time. After that, each file remembers its last view.",
    kind: {
      type: "enum",
      options: [
        { value: "text", label: "Text" },
        { value: "live", label: "Live" },
        { value: "split", label: "Split" },
        { value: "preview", label: "Preview" },
      ],
    },
    keywords: "md preview live",
  },
  { key: "markdownFullWidth", group: "Markdown", title: "Full Width", description: "Live and Preview fill the pane instead of a centred reading column.", kind: { type: "boolean" }, keywords: "md column width" },
  { key: "diffInline", group: "Git", title: "Inline Diffs", description: "Show changes in one column instead of side by side.", kind: { type: "boolean" }, keywords: "diff compare" },
  { key: "gitAutoFetch", group: "Git", title: "Auto Fetch", description: "Fetch from the remote every few minutes while a repository is open.", kind: { type: "boolean" }, keywords: "remote pull" },
  { key: "terminalShell", group: "Terminal", title: "Default Shell", description: "The shell new terminals start.", kind: { type: "shell" }, keywords: "pwsh powershell cmd bash wsl" },
  {
    key: "terminalFontFamily",
    group: "Terminal",
    title: "Font Family",
    description: "Font for the terminal. Empty uses the editor font, plus any installed Nerd Font for prompt icons.",
    kind: { type: "string", mono: true, placeholder: "Same as the editor" },
    keywords: "typeface nerd",
  },
  { key: "terminalFontSize", group: "Terminal", title: "Font Size", description: "Size of terminal text. 0 uses the editor's font size.", kind: { type: "number", min: 0, max: 72, unit: "px" }, keywords: "text bigger smaller" },
  { key: "terminalScrollback", group: "Terminal", title: "Scrollback", description: "Lines each terminal keeps to scroll back through.", kind: { type: "number", min: 0, max: 1000000, step: 1000, unit: "lines" }, keywords: "history buffer lines" },
  { key: "terminalHeight", group: "Terminal", title: "Panel Height", description: "Height of the terminal panel. Dragging its top edge changes this too.", kind: { type: "number", min: 120, max: 2000, unit: "px" } },
  { key: "sidebarWidth", group: "Layout", title: "Sidebar Width", description: "Width of the sidebar. Dragging its edge changes this too.", kind: { type: "number", min: 180, max: 480, unit: "px" } },
];

/** Settings whose title, description, group, key or keywords contain every word of the query. */
export function filterSettings(query: string, defs: SettingDef[] = SETTINGS_UI): SettingDef[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return defs;
  return defs.filter((d) => {
    const hay = `${d.group} ${d.title} ${d.description} ${d.key} ${d.keywords ?? ""}`.toLowerCase();
    return words.every((w) => hay.includes(w));
  });
}

/** A number setting's value as shown (`largeFileBytes` is edited in MB). */
export function toDisplay(key: keyof Settings, v: number): number {
  return key === "largeFileBytes" ? Math.round((v / 1024 / 1024) * 10) / 10 : v;
}

export function fromDisplay(key: keyof Settings, v: number): number {
  return key === "largeFileBytes" ? Math.round(v * 1024 * 1024) : v;
}

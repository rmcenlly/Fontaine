/**
 * The xterm.js side of the terminal, loaded the first time the panel opens. One xterm instance per
 * tab, attached to its host element in the panel; its shell starts once the host has a size, so
 * the pty begins with the right rows and columns.
 */
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebLinksAddon } from "@xterm/addon-web-links";
import "@xterm/xterm/css/xterm.css";
import { terminalKill, terminalResize, terminalSpawn, terminalWrite } from "../ipc/terminal";
import { openExternal } from "../ipc/markdown";
import { settings } from "../settings.svelte";
import { themeState } from "../theme/runtime.svelte";
import { workspace } from "../workspace/workspace.svelte";
import { notify } from "../ui/overlays.svelte";
import { terminalTheme } from "./theme";
import { removeTab, setRuntime, terminals, type TermTab } from "./terminals.svelte";

interface Live {
  term: Terminal;
  fit: FitAddon;
  pty: number | null;
  host: HTMLElement | null;
  observer: ResizeObserver | null;
  /** The shell has been asked to start (once, when the host first has a size). */
  started: boolean;
}

const live = new Map<number, Live>();

function codeSize(): number {
  if (settings.terminalFontSize > 0) return settings.terminalFontSize;
  const v = parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--f-code-size"));
  return Number.isFinite(v) ? v : 13;
}

/**
 * Nerd Font Mono families tried after the code font: browsers fall back per character, so letters
 * keep the code font and prompt icons (oh-my-posh, Starship) come from whichever of these is
 * installed. The Mono variants keep icons to one cell.
 */
const SYMBOL_FONTS = [
  "Symbols Nerd Font Mono",
  "CaskaydiaCove Nerd Font Mono",
  "CaskaydiaMono Nerd Font Mono",
  "MesloLGM Nerd Font Mono",
  "MesloLGS Nerd Font Mono",
  "JetBrainsMono Nerd Font Mono",
  "FiraCode Nerd Font Mono",
  "Hack Nerd Font Mono",
].map((f) => `"${f}"`);

/** `terminalFontFamily` if set, else the editor's font with the symbol fonts before its generic. */
function fontStack(): string {
  if (settings.terminalFontFamily.trim()) return settings.terminalFontFamily;
  const parts = settings.editorFontFamily.split(",").map((s) => s.trim()).filter(Boolean);
  const generic = parts.at(-1) === "monospace" ? parts.pop()! : "monospace";
  return [...parts, ...SYMBOL_FONTS, generic].join(", ");
}

function tabOf(key: number): TermTab | undefined {
  return terminals.tabs.find((t) => t.key === key);
}

function create(key: number): Live {
  const term = new Terminal({
    fontFamily: fontStack(),
    fontSize: codeSize(),
    lineHeight: 1.2,
    cursorBlink: true,
    cursorStyle: "bar",
    cursorInactiveStyle: "outline",
    scrollback: settings.terminalScrollback,
    // Raises any foreground below AA against the background, as VS Code does by default.
    minimumContrastRatio: 4.5,
    allowTransparency: false,
    theme: themeState.active ? terminalTheme(themeState.active) : undefined,
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new WebLinksAddon((_e, uri) => void openExternal(uri).catch(() => {})));
  // Clipboard the Windows way: Ctrl+C copies when there's a selection (otherwise it interrupts),
  // Ctrl+V and Ctrl+Shift+V paste through the browser's paste event (bracketed paste included).
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== "keydown" || !e.ctrlKey || e.altKey || e.metaKey) return true;
    if (e.code === "KeyC" && (e.shiftKey || term.hasSelection())) {
      if (term.hasSelection()) void navigator.clipboard.writeText(term.getSelection()).catch(() => {});
      term.clearSelection();
      e.preventDefault();
      return false;
    }
    if (e.code === "KeyV") return false;
    return true;
  });
  const l: Live = { term, fit, pty: null, host: null, observer: null, started: false };
  term.onData((d) => l.pty !== null && void terminalWrite(l.pty, d).catch(() => {}));
  term.onResize(({ cols, rows }) => l.pty !== null && void terminalResize(l.pty, cols, rows).catch(() => {}));
  // Shells set the title to what's running. ConPTY's first title is just the shell's exe path
  // ("pwsh.exe"), which says less than the shell's name, so exe-only titles are skipped.
  term.onTitleChange((title) => {
    const t = tabOf(key);
    const name = title.trim().split(/[\\/]/).pop() ?? "";
    if (t && name && !/\.exe$/i.test(name)) t.title = name;
  });
  // A finished terminal closes on the next key, as in VS Code.
  term.onKey(() => {
    const t = tabOf(key);
    if (t && t.exit !== undefined) {
      dispose(key);
      removeTab(key);
    }
  });
  live.set(key, l);
  return l;
}

async function start(key: number, l: Live) {
  l.started = true;
  const tab = tabOf(key);
  try {
    const s = await terminalSpawn({
      shell: tab?.shell,
      cwd: workspace.root,
      cols: l.term.cols,
      rows: l.term.rows,
      onData: (b) => l.term.write(b),
      onExit: (code) => onExit(key, code),
    });
    l.pty = s.id;
    if (tab && tab.title === "Terminal") tab.title = s.shell.name;
  } catch (e) {
    l.term.write(`\x1b[31m${String(e)}\x1b[0m\r\n`);
    if (tab) tab.exit = null;
    notify(String(e), "error");
  }
}

function onExit(key: number, code: number | null) {
  const l = live.get(key);
  const t = tabOf(key);
  if (!l || !t) return;
  l.pty = null;
  t.exit = code;
  // `exit` typed in the shell (code 0) closes the tab; anything else stays to be read.
  if (code === 0) {
    dispose(key);
    removeTab(key);
    return;
  }
  const why = code === null ? "The terminal was stopped." : `The shell exited with code ${code}.`;
  l.term.write(`\r\n\x1b[2m${why} Press any key to close.\x1b[0m\r\n`);
}

function dispose(key: number) {
  const l = live.get(key);
  if (!l) return;
  live.delete(key);
  l.observer?.disconnect();
  if (l.pty !== null) void terminalKill(l.pty).catch(() => {});
  l.term.dispose();
}

/** Svelte action for a tab's host element. */
export function attach(host: HTMLElement, key: number) {
  const l = live.get(key) ?? create(key);
  l.host = host;
  // The padding around the grid matches the terminal's own background (a theme may set one).
  host.style.background = l.term.options.theme?.background ?? "";
  // xterm opens in an unpadded box: the fit addon sizes the grid from its parent's height and
  // ignores the parent's own padding, so padding on the host made the grid a row too tall.
  const box = document.createElement("div");
  box.className = "term-box";
  host.append(box);
  l.term.open(box);
  let frame = 0;
  const refit = () => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      // Hidden (inactive tab, closed panel): nothing to measure.
      if (!box.offsetWidth || !box.offsetHeight) return;
      l.fit.fit();
      if (!l.started) void start(key, l);
    });
  };
  l.observer = new ResizeObserver(refit);
  l.observer.observe(host);
  refit();
  // xterm measures its cell when it opens. If the code font (or a symbol font) finishes loading
  // after that, the cell changes size and the grid no longer fits the panel; setting the family
  // again makes xterm measure afresh, then the grid is refitted.
  void document.fonts.ready.then(() => {
    if (!live.has(key)) return;
    l.term.options.fontFamily = fontStack();
    refit();
  });
  return {
    destroy() {
      cancelAnimationFrame(frame);
      dispose(key);
    },
  };
}

/** Follows theme and font changes. */
export function restyle() {
  const theme = themeState.active ? terminalTheme(themeState.active) : undefined;
  for (const l of live.values()) {
    l.term.options.theme = theme;
    if (l.host) l.host.style.background = theme?.background ?? "";
    l.term.options.fontFamily = fontStack();
    l.term.options.fontSize = codeSize();
    l.term.options.scrollback = settings.terminalScrollback;
    if (l.host?.offsetWidth) l.fit.fit();
  }
}

setRuntime({
  focus(key) {
    // After the panel and tab have rendered.
    requestAnimationFrame(() => live.get(key)?.term.focus());
  },
  kill(key) {
    dispose(key);
  },
  hasFocus() {
    return !!document.activeElement?.closest(".terminal-panel");
  },
});

/** For the smoke test: the visible text of a tab's buffer. */
export function bufferText(key: number): string {
  const l = live.get(key);
  if (!l) return "";
  const b = l.term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? "");
  return lines.join("\n");
}

export function ptyOf(key: number): number | null {
  return live.get(key)?.pty ?? null;
}

/** For the smoke test: types into a tab as the keyboard would (through xterm's onData). */
export function typeInto(key: number, text: string) {
  live.get(key)?.term.input(text, true);
}

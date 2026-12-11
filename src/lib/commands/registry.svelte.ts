/**
 * One registry of commands drives keyboard shortcuts, the command palette and the menus.
 * Keybindings follow VS Code's defaults so muscle memory carries over; chords ("Ctrl+K Ctrl+O")
 * are supported.
 */

export interface Command {
  id: string;
  title: string;
  category?: string;
  /** Extra words the palette matches on but doesn't show ("markdown html" for the preview views). */
  keywords?: string;
  /** Primary keybinding, VS Code syntax: "Ctrl+Shift+P", "Ctrl+K Ctrl+O". */
  key?: string;
  /** Extra bindings for the same command. */
  keys?: string[];
  /** Hidden from the palette (still bound to keys). */
  hidden?: boolean;
  /** When false, the key falls through (e.g. to CodeMirror) and the palette greys it out. */
  when?: () => boolean;
  /** Why `when` is false, finishing "<title> isn't available here: …" when it's picked anyway. */
  whenHint?: string;
  run: () => unknown;
}

const commands = new Map<string, Command>();
let version = $state(0);

export function register(...cmds: Command[]) {
  for (const c of cmds) commands.set(c.id, c);
  version++;
}

export function getCommand(id: string) {
  return commands.get(id);
}

/**
 * What the palette matches a command on besides its title: keywords first, then "Category:" and the
 * title. The match is a subsequence, so "markdown preview" needs the keywords ahead of the title.
 */
export function paletteKeywords(c: Command): string {
  return [c.keywords, c.category && `${c.category}:`, c.title].filter(Boolean).join(" ");
}

export function allCommands(): Command[] {
  void version;
  return [...commands.values()].filter((c) => !c.hidden);
}

export function run(id: string) {
  const c = commands.get(id);
  if (c && (!c.when || c.when())) return c.run();
}

/** Normalised chord token from a keyboard event, e.g. "ctrl+shift+p". */
export function eventToken(e: KeyboardEvent): string | null {
  const k = e.key;
  if (["Control", "Shift", "Alt", "Meta"].includes(k)) return null;
  let key: string;
  if (e.code.startsWith("Key")) key = e.code.slice(3).toLowerCase();
  else if (e.code.startsWith("Digit")) key = e.code.slice(5);
  else if (e.code === "Backquote") key = "`";
  else if (e.code === "Backslash") key = "\\";
  else if (e.code === "Equal") key = "=";
  else if (e.code === "Minus") key = "-";
  else if (e.code === "Comma") key = ",";
  else if (e.code === "Period") key = ".";
  else if (e.code === "Slash") key = "/";
  else key = k.toLowerCase();
  const mods = [e.ctrlKey && "ctrl", e.shiftKey && "shift", e.altKey && "alt", e.metaKey && "meta"].filter(Boolean);
  return [...mods, key].join("+");
}

export function normaliseBinding(b: string): string[] {
  return b
    .trim()
    .split(/\s+/)
    .map((chord) => {
      const parts = chord.toLowerCase().split("+");
      const key = parts.pop()!;
      const order = ["ctrl", "shift", "alt", "meta"];
      const mods = order.filter((m) => parts.includes(m));
      return [...mods, key === "pagedown" ? "pagedown" : key].join("+");
    });
}

/** Display form: "Ctrl+Shift+P". */
export function formatBinding(b?: string): string {
  return b ?? "";
}

let pending: string | null = null;
let pendingTimer: ReturnType<typeof setTimeout> | undefined;
export const chordState = $state({ pending: "" });

function bindingsFor(c: Command): string[][] {
  return [c.key, ...(c.keys ?? [])].filter((x): x is string => !!x).map(normaliseBinding);
}

/**
 * Keys the app still takes while a terminal has focus; everything else goes to the shell
 * (Ctrl+C, Ctrl+R, Ctrl+K and the rest mean something there). Like VS Code's
 * `commandsToSkipShell`: the panel and view toggles, the palette, Acquire, zoom.
 */
export const TERMINAL_PASSTHROUGH = new Set([
  "ctrl+j",
  "ctrl+`",
  "ctrl+shift+`",
  "ctrl+shift+p",
  "f1",
  "ctrl+p",
  "ctrl+b",
  "ctrl+shift+e",
  "ctrl+shift+f",
  "ctrl+shift+g",
  "ctrl+shift+h",
  "ctrl+=",
  "ctrl+shift+=",
  "ctrl+-",
  "ctrl+0",
  "ctrl+pageup",
  "ctrl+pagedown",
]);

/**
 * Global key handler (capture phase). Returns true when the event was consumed.
 * Commands whose `when` is false let the event fall through to the focused control.
 * `inTerminal`: only `TERMINAL_PASSTHROUGH` keys are handled; the rest reach the shell.
 */
export function handleKey(e: KeyboardEvent, inTerminal = false): boolean {
  const token = eventToken(e);
  if (!token) return false;
  if (inTerminal && !pending && !TERMINAL_PASSTHROUGH.has(token)) return false;
  const seq = pending ? [pending, token] : [token];
  let partial = false;
  for (const c of commands.values()) {
    for (const b of bindingsFor(c)) {
      if (b.length === seq.length && b.every((x, i) => x === seq[i])) {
        if (c.when && !c.when()) continue;
        clearPending();
        e.preventDefault();
        e.stopPropagation();
        c.run();
        return true;
      }
      if (!pending && b.length === 2 && b[0] === token) partial = true;
    }
  }
  if (partial) {
    pending = token;
    chordState.pending = token;
    clearTimeout(pendingTimer);
    pendingTimer = setTimeout(clearPending, 1500);
    e.preventDefault();
    e.stopPropagation();
    return true;
  }
  if (pending) {
    clearPending();
    e.preventDefault();
    return true;
  }
  return false;
}

function clearPending() {
  pending = null;
  chordState.pending = "";
  clearTimeout(pendingTimer);
}

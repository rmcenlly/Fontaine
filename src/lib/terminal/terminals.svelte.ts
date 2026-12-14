/**
 * The terminal panel: visibility, height and its tabs. Light on purpose, so the commands can live
 * in the app's registry; xterm.js and the panel component load the first time it opens
 * (`./xterm.ts`, `TerminalPanel.svelte`). Terminals are not restored across restarts.
 */
import { settings, updateSettings } from "../settings.svelte";
import { openQuickPick } from "../ui/overlays.svelte";
import { terminalShells, type Shell } from "../ipc/terminal";

export interface TermTab {
  /** Stable key for the tab (the pty id arrives later and changes on restart). */
  key: number;
  title: string;
  /** Shell id or path to start; empty for the default. */
  shell: string;
  /** undefined while running; the exit code (or null when killed) once it has exited. */
  exit?: number | null;
}

export const MIN_H = 120;
export const MAX_H_FRACTION = 0.7;

export const terminals = $state({
  /** The panel component is loaded (it stays mounted, hidden, once loaded). */
  loaded: false,
  visible: false,
  tabs: [] as TermTab[],
  active: 0,
  shells: [] as Shell[],
});

/** Implemented by the xterm runtime once it's loaded. */
export interface TerminalRuntime {
  focus(key: number): void;
  kill(key: number): void;
  hasFocus(): boolean;
}
let runtime: TerminalRuntime | null = null;
let runtimeWaiters: ((r: TerminalRuntime) => void)[] = [];

export function setRuntime(r: TerminalRuntime) {
  runtime = r;
  for (const w of runtimeWaiters) w(r);
  runtimeWaiters = [];
}

/** The runtime, once the panel is loading. Always asks for the panel: the runtime can exist
 * (xterm.ts imported elsewhere) before the panel that shows its terminals has mounted. */
function withRuntime(): Promise<TerminalRuntime> {
  terminals.loaded = true;
  if (runtime) return Promise.resolve(runtime);
  return new Promise((r) => runtimeWaiters.push(r));
}

let nextKey = 1;

export const clampHeight = (h: number) => Math.max(MIN_H, Math.min(Math.round(window.innerHeight * MAX_H_FRACTION), Math.round(h)));

/** Opens a new terminal tab (showing the panel) and focuses it. */
export async function newTerminal(shell = settings.terminalShell) {
  const name = (await shellsKnown()).find((s) => s.id === shell)?.name ?? terminals.shells[0]?.name ?? "Terminal";
  const tab: TermTab = { key: nextKey++, title: name, shell };
  terminals.tabs.push(tab);
  terminals.active = tab.key;
  terminals.visible = true;
  (await withRuntime()).focus(tab.key);
}

/** Ctrl+J: shows the panel (with a terminal in it) or hides it. */
export async function toggleTerminal() {
  if (terminals.visible) return hideTerminal();
  if (!terminals.tabs.length) return newTerminal();
  terminals.visible = true;
  (await withRuntime()).focus(terminals.active);
}

/** Ctrl+`: focuses the terminal, or hides the panel when the terminal already has focus. */
export async function focusOrToggleTerminal() {
  if (terminals.visible && runtime?.hasFocus()) return hideTerminal();
  if (!terminals.visible || !terminals.tabs.length) return toggleTerminal();
  (await withRuntime()).focus(terminals.active);
}

export function hideTerminal() {
  terminals.visible = false;
  void import("../app.svelte").then((m) => m.focusEditor());
}

export function activateTerminal(key: number) {
  terminals.active = key;
  runtime?.focus(key);
}

/** Kills a terminal's shell and closes its tab. */
export function closeTerminal(key = terminals.active) {
  runtime?.kill(key);
  removeTab(key);
}

/** Called by the runtime when a tab goes away (closed, or its shell exited cleanly). */
export function removeTab(key: number) {
  const i = terminals.tabs.findIndex((t) => t.key === key);
  if (i < 0) return;
  terminals.tabs.splice(i, 1);
  if (!terminals.tabs.length) return hideTerminal();
  if (terminals.active === key) activateTerminal(terminals.tabs[Math.min(i, terminals.tabs.length - 1)].key);
}

export async function shellsKnown(): Promise<Shell[]> {
  if (!terminals.shells.length) terminals.shells = await terminalShells().catch(() => []);
  return terminals.shells;
}

/** Quick pick of the shells on this machine; `then` gets the chosen id. */
async function pickShell(title: string, then: (id: string) => void) {
  const shells = await shellsKnown();
  const current = settings.terminalShell || shells[0]?.id;
  openQuickPick({
    title,
    placeholder: "Choose a shell",
    noun: "shells",
    empty: "No shells found",
    items: shells.map((s) => ({ id: s.id, label: s.name, detail: s.path, tag: s.id === current ? "default" : undefined })),
    initialIndex: Math.max(0, shells.findIndex((s) => s.id === current)),
    onPick: (item) => item && then(item.id),
  });
}

export const newTerminalWithShell = () => pickShell("New terminal", (id) => void newTerminal(id));
export const selectDefaultShell = () => pickShell("Default shell", (id) => updateSettings({ terminalShell: id }));

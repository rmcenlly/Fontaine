/** Typed wrappers for the terminal commands (src-tauri/src/terminal.rs). */
import { Channel, invoke } from "@tauri-apps/api/core";

export interface Shell {
  /** What `terminalShell` in settings stores ("pwsh", "cmd", … or a path). */
  id: string;
  name: string;
  path: string;
  args: string[];
}

export interface Spawned {
  id: number;
  shell: Shell;
}

export function terminalShells(): Promise<Shell[]> {
  return invoke("terminal_shells");
}

/**
 * Starts a shell on a pseudo-console. `onData` gets raw output bytes (xterm.js decodes UTF-8,
 * including sequences split across chunks); `onExit` runs once, after the last output.
 */
export function terminalSpawn(opts: {
  shell?: string;
  cwd?: string | null;
  cols: number;
  rows: number;
  onData: (bytes: Uint8Array) => void;
  onExit: (code: number | null) => void;
}): Promise<Spawned> {
  const onData = new Channel<ArrayBuffer | number[]>();
  onData.onmessage = (m) => opts.onData(m instanceof ArrayBuffer ? new Uint8Array(m) : Uint8Array.from(m));
  const onExit = new Channel<{ code: number | null }>();
  onExit.onmessage = (m) => opts.onExit(m.code);
  return invoke("terminal_spawn", { shell: opts.shell || null, cwd: opts.cwd ?? null, cols: opts.cols, rows: opts.rows, onData, onExit });
}

export function terminalWrite(id: number, data: string): Promise<void> {
  return invoke("terminal_write", { id, data });
}

export function terminalResize(id: number, cols: number, rows: number): Promise<void> {
  return invoke("terminal_resize", { id, cols, rows });
}

export function terminalKill(id: number): Promise<void> {
  return invoke("terminal_kill", { id });
}

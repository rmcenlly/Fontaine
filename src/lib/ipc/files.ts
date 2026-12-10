import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type Eol = "lf" | "crlf" | "cr";

export interface FileMeta {
  path: string;
  size: number;
  mtimeMs: number;
  encoding: string;
  bom: boolean;
  eol: Eol;
  mixedEol: boolean;
  binary: boolean;
  lossy: boolean;
  readonly: boolean;
  maxLineLen: number;
}

export interface Saved {
  mtimeMs: number;
  size: number;
}

export interface Stat {
  exists: boolean;
  size: number;
  mtimeMs: number;
  isDir: boolean;
}

const utf8 = new TextDecoder("utf-8");
const enc = new TextEncoder();

function unframe(buf: ArrayBuffer): { meta: unknown; payload: Uint8Array } {
  const view = new DataView(buf);
  const len = view.getUint32(0, true);
  const bytes = new Uint8Array(buf);
  const meta = JSON.parse(utf8.decode(bytes.subarray(4, 4 + len)));
  return { meta, payload: bytes.subarray(4 + len) };
}

function frame(meta: unknown, text: string): Uint8Array {
  const m = enc.encode(JSON.stringify(meta));
  const t = enc.encode(text);
  const out = new Uint8Array(4 + m.length + t.length);
  new DataView(out.buffer).setUint32(0, m.length, true);
  out.set(m, 4);
  out.set(t, 4 + m.length);
  return out;
}

/** Reads and decodes a file in Rust; the text arrives as raw UTF-8 bytes, not JSON. */
export async function openFile(path: string, opts: { encoding?: string; force?: boolean } = {}) {
  const buf = await invoke<ArrayBuffer>("open_file", { path, encoding: opts.encoding ?? null, force: opts.force ?? null });
  const { meta, payload } = unframe(buf);
  return { meta: meta as FileMeta, text: utf8.decode(payload) };
}

/**
 * `text` must already use the tab's line separator. Use `state.sliceDoc()`, which joins lines with
 * the state's lineSeparator; `doc.toString()` always joins with "\n".
 */
export function saveFile(path: string, text: string, encoding: string, bom: boolean, eol?: Eol): Promise<Saved> {
  return invoke<Saved>("save_file", frame({ path, encoding, bom, eol: eol ?? null }, text));
}

export const copyFile = (from: string, to: string) => invoke<Saved>("copy_file", { from, to });
export const statFile = (path: string) => invoke<Stat>("stat_file", { path });
export const watchFile = (path: string) => invoke<void>("watch_file", { path });
export const unwatchFile = (path: string) => invoke<void>("unwatch_file", { path });

export function onFileChanged(cb: (e: { path: string; removed: boolean }) => void): Promise<UnlistenFn> {
  return listen<{ path: string; removed: boolean }>("file-changed", (e) => cb(e.payload));
}

/** Paths Fontaine was asked to open: files as tabs, and at most one folder. */
export interface Launch {
  files: string[];
  folder: string | null;
}
export const launchPaths = () => invoke<Launch>("launch_paths");
/** Hand-offs queued while the window was starting; after this call they arrive via `onLaunch`. */
export const takePendingLaunches = () => invoke<Launch[]>("launch_take_pending");
/** A second launch (Explorer's "Open with Fontaine") handing its paths to this window. */
export function onLaunch(cb: (l: Launch) => void): Promise<UnlistenFn> {
  return listen<Launch>("fontaine://launch", (e) => cb(e.payload));
}
export const loadJson = <T>(name: string) => invoke<T | null>("load_json", { name });
export const saveJson = (name: string, value: unknown) => invoke<void>("save_json", { name, value });
export const dataFilePath = (name: string) => invoke<string>("data_file_path", { name });
/** Startup marks (epoch ms) reported to the bench harness; see scripts/bench/bench.ps1. */
export const startupMarks: Record<string, number> = {};
export const mark = (name: string) => (startupMarks[name] = performance.timeOrigin + performance.now());
export const appReady = () => {
  mark("ready");
  return invoke<void>("app_ready", { marks: { navigationStart: performance.timeOrigin, ...startupMarks } });
};
export const quit = () => invoke<void>("quit");

export interface BenchConfig {
  scenario: string;
  file?: string;
  workspace?: string;
}
export const benchConfig = () => invoke<BenchConfig | null>("bench_config");
export const benchReport = (report: unknown) => invoke<void>("bench_report", { report });

export function basename(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i >= 0 ? p.slice(i + 1) : p;
}

export function dirname(p: string): string {
  const i = Math.max(p.lastIndexOf("/"), p.lastIndexOf("\\"));
  return i > 0 ? p.slice(0, i) : "";
}

export function samePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const n = (p: string) => p.replace(/\//g, "\\").toLowerCase();
  return n(a) === n(b);
}

/**
 * Inquire state: the query, streamed results and replace. Results live in a plain array (not deep
 * $state) and `version` bumps per batch, so 20,000 matches don't become 20,000 proxies.
 */
import { cancelJob, inquireReplace, inquireSearch, type FileHits, type InquireQuery, type LineHit } from "../ipc/workspace";
import { absPath, relPath } from "../ipc/workspace";
import { confirmDialog, notify } from "../ui/overlays.svelte";
import { tabsState } from "../tabs/tabs.svelte";
import { onChange, onOpen, workspace } from "./workspace.svelte";

const JOB = 1;

export interface FileResult {
  path: string;
  hits: LineHit[];
  /** First match ordinal of each hit line (ordinals count matches in file order). */
  ordinals: number[];
  matches: number;
  collapsed: boolean;
  /** Match ordinals the user dismissed (excluded from replace). */
  skipped: Set<number>;
}

export const inquire = $state({
  pattern: "",
  replacement: "",
  regex: false,
  matchCase: false,
  wholeWord: false,
  include: "",
  exclude: "",
  showReplace: false,
  showGlobs: false,
  status: "idle" as "idle" | "searching" | "done" | "error",
  error: "",
  fileCount: 0,
  matchCount: 0,
  limitHit: false,
  elapsedMs: 0,
  firstMs: null as number | null,
  version: 0,
  focusTick: 0,
  /** "path" for a file header, "path\u0000i" for its i-th hit line. */
  selected: null as string | null,
});

export let results: FileResult[] = [];
let gen = 0;
let debounce: ReturnType<typeof setTimeout> | undefined;

export function query(): InquireQuery {
  return {
    pattern: inquire.pattern,
    regex: inquire.regex,
    matchCase: inquire.matchCase,
    wholeWord: inquire.wholeWord,
    include: inquire.include,
    exclude: inquire.exclude,
    priority: openPaths(),
  };
}

/** Open tabs inside the workspace, so their results arrive first. */
function openPaths(): string[] {
  const root = workspace.root;
  if (!root) return [];
  const out: string[] = [];
  for (const t of tabsState.tabs) {
    const rel = t.path ? relPath(root, t.path) : null;
    if (rel) out.push(rel);
  }
  return out;
}

function toResult(f: FileHits): FileResult {
  const ordinals: number[] = [];
  let n = 0;
  for (const h of f.hits) {
    ordinals.push(n);
    n += Math.max(1, h.ranges.length);
  }
  return { path: f.path, hits: f.hits, ordinals, matches: n, collapsed: false, skipped: new Set() };
}

/** Starts (or restarts) the search now. Resolves when the first batch or the end arrives. */
/** Bench detail: when Rust sent the first batch, measured from the command's arrival. */
export let firstRustMs: number | null = null;

export function runSearch(): Promise<void> {
  clearTimeout(debounce);
  const my = ++gen;
  results = [];
  inquire.fileCount = 0;
  inquire.matchCount = 0;
  inquire.limitHit = false;
  inquire.error = "";
  inquire.firstMs = null;
  firstRustMs = null;
  inquire.selected = null;
  inquire.version++;
  if (!inquire.pattern || !workspace.root) {
    inquire.status = "idle";
    cancelJob(JOB).catch(() => {});
    return Promise.resolve();
  }
  inquire.status = "searching";
  const t0 = performance.now();
  return new Promise<void>((resolve) => {
    inquireSearch(JOB, query(), (e) => {
      if (my !== gen) return;
      if (e.kind === "files") {
        for (const f of e.files) {
          const r = toResult(f);
          results.push(r);
          inquire.fileCount++;
          inquire.matchCount += r.matches;
        }
        if (inquire.firstMs === null) {
          inquire.firstMs = performance.now() - t0;
          firstRustMs = e.atMs;
        }
        inquire.version++;
        resolve();
      } else if (e.kind === "done") {
        inquire.status = "done";
        inquire.limitHit = e.limitHit;
        inquire.elapsedMs = e.elapsedMs;
        resolve();
      } else {
        inquire.status = "error";
        inquire.error = e.message;
        resolve();
      }
    }).catch((err) => {
      if (my !== gen) return;
      inquire.status = "error";
      inquire.error = String(err).replace(/^Error: /, "");
      resolve();
    });
  });
}

/** Search as you type, after a short pause. */
export function scheduleSearch(delay = 180) {
  clearTimeout(debounce);
  debounce = setTimeout(runSearch, delay);
}

export function dismissFile(path: string) {
  results = results.filter((r) => r.path !== path);
  recount();
}

export function dismissMatch(path: string, hitIndex: number) {
  const r = results.find((x) => x.path === path);
  if (!r) return;
  const h = r.hits[hitIndex];
  const start = r.ordinals[hitIndex];
  for (let k = 0; k < Math.max(1, h.ranges.length); k++) r.skipped.add(start + k);
  if (r.skipped.size >= r.matches) results = results.filter((x) => x !== r);
  recount();
}

export function isHitSkipped(r: FileResult, hitIndex: number) {
  return r.skipped.has(r.ordinals[hitIndex]);
}

function recount() {
  inquire.fileCount = results.length;
  inquire.matchCount = results.reduce((n, r) => n + r.matches - r.skipped.size, 0);
  inquire.version++;
}

export function toggleCollapsed(path: string) {
  const r = results.find((x) => x.path === path);
  if (r) r.collapsed = !r.collapsed;
  inquire.version++;
}

export function collapseAllResults() {
  const anyOpen = results.some((r) => !r.collapsed);
  for (const r of results) r.collapsed = anyOpen;
  inquire.version++;
}

export function focusInquire(prefill?: string) {
  if (prefill && !prefill.includes("\n")) {
    inquire.pattern = prefill;
    runSearch();
  }
  inquire.focusTick++;
}

/** Files with unsaved edits are left alone: replacing on disk under an open buffer would fork them. */
function dirtyRels(): Set<string> {
  const root = workspace.root!.toLowerCase();
  const set = new Set<string>();
  for (const t of tabsState.tabs) {
    if (t.dirty && t.path && t.path.toLowerCase().startsWith(root)) set.add(t.path.slice(root.length + 1).replace(/\\/g, "/").toLowerCase());
  }
  return set;
}

/** Replace in all listed files, or only `only` (a file, optionally one hit line). */
export async function replace(only?: { path: string; hitIndex?: number }) {
  if (!workspace.root || !inquire.pattern) return;
  const dirty = dirtyRels();
  let targets = results
    .filter((r) => !only || r.path === only.path)
    .map((r) => {
      let skip = [...r.skipped];
      if (only?.hitIndex !== undefined) {
        const start = r.ordinals[only.hitIndex];
        const count = Math.max(1, r.hits[only.hitIndex].ranges.length);
        skip = [];
        for (let k = 0; k < r.matches; k++) if (k < start || k >= start + count) skip.push(k);
      }
      return { path: r.path, skip, matches: r.matches - skip.length };
    })
    .filter((t) => t.matches > 0);
  const blocked = targets.filter((t) => dirty.has(t.path.toLowerCase()));
  targets = targets.filter((t) => !dirty.has(t.path.toLowerCase()));
  if (!targets.length) {
    if (blocked.length) notify(`Save or revert ${blocked.length === 1 ? blocked[0].path : `${blocked.length} files`} first: Inquire doesn't replace under unsaved edits.`, "error");
    return;
  }
  const n = targets.reduce((a, t) => a + t.matches, 0);
  if (!only) {
    const choice = await confirmDialog({
      title: `Replace ${n.toLocaleString()} ${n === 1 ? "match" : "matches"} in ${targets.length.toLocaleString()} ${targets.length === 1 ? "file" : "files"}?`,
      message: `Each "${inquire.pattern}" becomes "${inquire.replacement}". Files keep their encoding and line endings.`,
      detail: blocked.length ? `${blocked.length} ${blocked.length === 1 ? "file has" : "files have"} unsaved edits and will be skipped.` : undefined,
      buttons: [
        { label: "Replace", value: "ok", primary: true },
        { label: "Cancel", value: "cancel" },
      ],
    });
    if (choice !== "ok") return;
  }
  try {
    const report = await inquireReplace(query(), inquire.replacement, targets.map(({ path, skip }) => ({ path, skip })));
    const msg = `Replaced ${report.replacements.toLocaleString()} in ${report.filesChanged.toLocaleString()} ${report.filesChanged === 1 ? "file" : "files"}.`;
    if (report.errors.length) notify(`${msg} ${report.errors.length} skipped: ${report.errors[0]}`, "error");
    else notify(msg);
  } catch (e) {
    notify(String(e), "error");
  }
  runSearch();
}

export function absOf(rel: string) {
  return absPath(workspace.root!, rel);
}

/* Re-run when files change under a finished search (debounced), and reset on folder switch. */
let rerun: ReturnType<typeof setTimeout> | undefined;
onChange((paths) => {
  if (inquire.status !== "done" || !inquire.pattern) return;
  if (paths.every((p) => p.startsWith(".git/"))) return;
  clearTimeout(rerun);
  rerun = setTimeout(runSearch, 400);
});
onOpen(() => runSearch());

/**
 * Git state for the open folder: the repository, its status (refreshed on file changes, saves,
 * window focus and after every operation), and the operations the UI runs. Rust does the work;
 * this store maps repository-relative paths to the absolute paths tabs and the explorer use.
 */
import {
  gitBranches,
  gitCommit,
  gitDiscard,
  gitInit,
  gitLastMessage,
  gitRemote,
  gitRepo,
  gitSetIndex,
  gitShow,
  gitStage,
  gitStash,
  gitStashList,
  gitStashShow,
  gitStatus,
  gitSwitch,
  gitUnstage,
  type GitBlob,
  type GitEntry,
  type GitRepo,
  type GitStash,
  type GitStatus,
} from "../ipc/git";
import { cancelJob } from "../ipc/workspace";
import { notify } from "../ui/overlays.svelte";
import { onChange, onOpen, workspace } from "../workspace/workspace.svelte";
import { settings } from "../settings.svelte";

export const git = $state({
  repo: null as GitRepo | null,
  status: null as GitStatus | null,
  /** A push, pull or fetch in flight, with git's latest progress line. */
  remote: null as null | { op: "fetch" | "pull" | "push"; phase: string; percent: number | null; jobId: number },
  /** A local operation in flight (commit, stage…), for disabling buttons. */
  working: false,
  stashes: [] as GitStash[],
  /** Bumped after each status refresh; gutter bases reload when it changes. */
  version: 0,
});

/* ---------- Paths ---------- */

const norm = (p: string) => p.replace(/\//g, "\\").replace(/\\+$/, "").toLowerCase();

/** Absolute path (native separators) for a repository-relative path. */
export function absPath(rel: string): string {
  return `${git.repo!.toplevel}\\${rel.replace(/\//g, "\\")}`;
}

/** Repository-relative path for an absolute one, or null when it's outside the repository. */
export function relPath(abs: string): string | null {
  if (!git.repo) return null;
  const top = norm(git.repo.toplevel);
  const p = norm(abs);
  if (!p.startsWith(top + "\\")) return null;
  return abs.replace(/\//g, "\\").slice(top.length + 1).replace(/\\/g, "/");
}

let byPath = new Map<string, GitEntry>();
/** Folders (lower-cased absolute) holding at least one change, and the strongest kind inside. */
let dirs = new Map<string, Tone>();

export type Tone = "mod" | "add" | "del" | "untracked" | "conflict";

/** One letter for an entry: the working tree's state when it has one, else the staged state. */
export function letterOf(e: GitEntry): string {
  if (e.kind === "conflict") return "!";
  if (e.kind === "untracked") return "U";
  const c = e.worktree !== "." ? e.worktree : e.index;
  return c === "T" ? "M" : c;
}

export function toneOf(e: GitEntry): Tone {
  if (e.kind === "conflict") return "conflict";
  if (e.kind === "untracked") return "untracked";
  const c = e.worktree !== "." ? e.worktree : e.index;
  return c === "A" || c === "C" || c === "R" ? "add" : c === "D" ? "del" : "mod";
}

const RANK: Record<Tone, number> = { untracked: 1, add: 2, del: 3, mod: 4, conflict: 5 };

export function entryAt(abs: string): GitEntry | undefined {
  return byPath.get(norm(abs));
}

export function dirTone(abs: string): Tone | undefined {
  return dirs.get(norm(abs));
}

function index(st: GitStatus | null) {
  byPath = new Map();
  dirs = new Map();
  if (!st || !git.repo) return;
  const top = norm(git.repo.toplevel);
  for (const e of st.entries) {
    const key = `${top}\\${e.path.toLowerCase().replace(/\//g, "\\")}`;
    byPath.set(key, e);
    const tone = toneOf(e);
    let d = key.slice(0, key.lastIndexOf("\\"));
    while (d.length > top.length) {
      const cur = dirs.get(d);
      if (cur && RANK[cur] >= RANK[tone]) break;
      dirs.set(d, tone);
      d = d.slice(0, d.lastIndexOf("\\"));
    }
  }
}

/* ---------- Lists for the panel ---------- */

export const staged = () => (git.status?.entries ?? []).filter((e) => e.kind !== "conflict" && e.kind !== "untracked" && e.index !== ".");
export const unstaged = () => (git.status?.entries ?? []).filter((e) => e.kind === "untracked" || (e.kind !== "conflict" && e.worktree !== "."));
export const conflicts = () => (git.status?.entries ?? []).filter((e) => e.kind === "conflict");
/** The rail badge: every file with a change, staged or not. */
export const changeCount = () => git.status?.entries.length ?? 0;

/* ---------- Refresh ---------- */

let refreshTimer: ReturnType<typeof setTimeout> | undefined;
let refreshing: Promise<void> | null = null;
let again = false;

export function scheduleRefresh(delay = 300) {
  clearTimeout(refreshTimer);
  refreshTimer = setTimeout(() => void refresh(), delay);
}

export async function refresh(): Promise<void> {
  if (refreshing) {
    again = true;
    return refreshing;
  }
  refreshing = (async () => {
    do {
      again = false;
      const root = workspace.root;
      if (!root || !git.repo) {
        git.status = null;
        index(null);
        break;
      }
      try {
        const st = await gitStatus(root);
        if (workspace.root !== root) break;
        git.status = st;
        index(st);
        git.version++;
        if (st.stashes !== git.stashes.length) git.stashes = await gitStashList(root).catch(() => []);
      } catch {
        // A transient failure (index.lock held by another git): the next event retries.
      }
    } while (again);
  })();
  try {
    await refreshing;
  } finally {
    refreshing = null;
  }
}

async function attach(root: string | null) {
  git.repo = null;
  git.status = null;
  git.stashes = [];
  index(null);
  if (!root) return;
  const repo = await gitRepo(root).catch(() => null);
  if (workspace.root !== root) return;
  git.repo = repo;
  if (repo) await refresh();
}

let wired = false;
/** Called once at startup: follows the workspace and its file changes. */
export function initGit() {
  if (wired) return;
  wired = true;
  onOpen((root) => void attach(root));
  onChange((paths) => {
    if (!git.repo) return;
    // Lock files come and go during every git command; the index and refs settle after.
    if (paths.every((p) => p.endsWith(".lock"))) return;
    scheduleRefresh(paths.some((p) => p.startsWith(".git/")) ? 150 : 400);
  });
  window.addEventListener("focus", () => git.repo && scheduleRefresh(50));
  // Opt-in (gitAutoFetch): fetching can start a credential prompt, so it never runs unasked.
  setInterval(() => {
    if (settings.gitAutoFetch && git.repo && git.status?.branch.upstream && !git.remote) void remote("fetch", { background: true });
  }, 180_000);
  if (workspace.root) void attach(workspace.root);
}

/* ---------- Base texts (gutter and diff) ---------- */

const bases = new Map<string, { version: number; rev: string; blob: Promise<GitBlob | null> }>();

/** The file's text at `rev` ("index" or "HEAD"), cached until the next status refresh. */
export function baseText(abs: string, rev: "index" | "HEAD" = "index"): Promise<GitBlob | null> {
  const rel = relPath(abs);
  if (!rel || !workspace.root) return Promise.resolve(null);
  const key = `${rev}:${norm(abs)}`;
  const hit = bases.get(key);
  if (hit && hit.version === git.version) return hit.blob;
  const blob = gitShow(workspace.root, rel, rev).catch(() => null);
  bases.set(key, { version: git.version, rev, blob });
  if (bases.size > 200) bases.delete(bases.keys().next().value!);
  return blob;
}

/* ---------- Operations ---------- */

async function op<T>(fn: (root: string) => Promise<T>, opts: { quiet?: boolean } = {}): Promise<T | undefined> {
  const root = workspace.root;
  if (!root || !git.repo) return undefined;
  git.working = true;
  try {
    return await fn(root);
  } catch (e) {
    if (!opts.quiet) notify(String(e), "error");
    return undefined;
  } finally {
    git.working = false;
    await refresh();
  }
}

export const stage = (rels: string[]) => op((root) => gitStage(root, rels));
export const unstage = (rels: string[]) => op((root) => gitUnstage(root, rels));
export const setIndexText = (rel: string, text: string, bom: boolean) => op((root) => gitSetIndex(root, rel, text, bom));

/** Discards working-tree changes. The caller confirms first. */
export function discard(entries: GitEntry[]) {
  const untracked = entries.filter((e) => e.kind === "untracked").map((e) => e.path);
  const tracked = entries.filter((e) => e.kind !== "untracked").map((e) => e.path);
  return op((root) => gitDiscard(root, tracked, untracked));
}

export async function commit(message: string, amend: boolean): Promise<string | undefined> {
  const hash = await op((root) => gitCommit(root, message, amend));
  if (hash) notify(`${amend ? "Amended" : "Committed"} ${hash}.`);
  return hash;
}

export const lastMessage = () => op((root) => gitLastMessage(root), { quiet: true });
export const branches = () => op((root) => gitBranches(root));

export async function switchBranch(name: string, create = false, from: string | null = null) {
  const ok = await op(async (root) => (await gitSwitch(root, name, create, from), true));
  if (ok) notify(create ? `Created and switched to ${name}.` : `Switched to ${name}.`);
}

export async function stash(kind: "push" | "apply" | "pop" | "drop", opts: { index?: number; message?: string; untracked?: boolean } = {}) {
  const ok = await op(async (root) => (await gitStash(root, kind, opts), true));
  if (workspace.root) git.stashes = await gitStashList(workspace.root).catch(() => []);
  return !!ok;
}

export const stashPatch = (index: number) => op((root) => gitStashShow(root, index));

export async function initRepo() {
  const root = workspace.root;
  if (!root) return;
  try {
    await gitInit(root);
    git.repo = await gitRepo(root, true);
    await refresh();
    notify("Initialised a git repository.");
  } catch (e) {
    notify(String(e), "error");
  }
}

let jobSeq = 7_000_000;

/** Push, pull or fetch, with progress in `git.remote`. One at a time. */
export async function remote(kind: "fetch" | "pull" | "push", opts: { quiet?: boolean; background?: boolean } = {}) {
  const root = workspace.root;
  if (!root || !git.repo || git.remote) return false;
  const jobId = ++jobSeq;
  git.remote = { op: kind, phase: "", percent: null, jobId };
  try {
    const summary = await gitRemote(root, kind, jobId, (p) => {
      if (git.remote?.jobId === jobId) git.remote = { ...git.remote, phase: p.phase, percent: p.percent };
    });
    if (!opts.quiet && !opts.background) notify(`${summary}.`);
    return true;
  } catch (e) {
    if (String(e) !== "Cancelled." && !opts.background) notify(String(e), "error", { label: "Retry", run: () => void remote(kind) });
    return false;
  } finally {
    git.remote = null;
    await refresh();
  }
}

export function cancelRemote() {
  if (git.remote) void cancelJob(git.remote.jobId);
}

/** Pull then push, as the status bar's sync cell does. */
export async function sync() {
  const b = git.status?.branch;
  if (!b?.upstream) return remote("push");
  if (b.behind > 0 && !(await remote("pull", { quiet: b.ahead > 0 }))) return false;
  if ((git.status?.branch.ahead ?? 0) > 0) return remote("push");
  return true;
}

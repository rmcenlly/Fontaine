/**
 * Git actions behind the source control panel, status bar, menus and command palette: opening
 * diffs and stashes, the branch picker, stash prompts, discard confirmation and the commit flow.
 */
import type { GitEntry } from "../ipc/git";
import { openVirtual } from "../tabs/tabs.svelte";
import { confirmDialog, notify, openQuickPick, type PickItem } from "../ui/overlays.svelte";
import { absPath, branches, commit, discard, git, remote, stage, staged, stash, stashPatch, switchBranch, unstaged } from "./git.svelte";

const base = (p: string) => p.split("/").pop() ?? p;

/** Opens a diff tab for an entry: the working tree's changes, or what's staged. */
export function openDiff(e: GitEntry, mode: "worktree" | "staged") {
  const path = absPath(e.path);
  const label = mode === "staged" ? "Staged" : e.kind === "untracked" ? "Untracked" : "Working tree";
  openVirtual({ kind: "diff", key: `diff:${mode}:${path.toLowerCase()}`, path, mode }, `${base(e.path)} (${label})`);
}

export async function viewStash(index: number, message: string) {
  const patch = await stashPatch(index);
  if (patch === undefined) return;
  openVirtual({ kind: "text", key: `stash:${index}:${message}` }, `stash@{${index}}`, { text: patch || "(This stash has no changes.)", languageId: "diff" });
}

/* ---------- Discard ---------- */

export async function confirmDiscard(entries: GitEntry[]) {
  if (!entries.length) return;
  const untracked = entries.filter((e) => e.kind === "untracked").length;
  const one = entries.length === 1 ? base(entries[0].path) : null;
  const message = one ? `Discard changes to ${one}?` : `Discard changes to ${entries.length} files?`;
  const detail =
    untracked === entries.length
      ? `${one ? "This untracked file" : "These untracked files"} will go to the Recycle Bin.`
      : untracked
        ? `Tracked files go back to their staged version; ${untracked} untracked ${untracked === 1 ? "file goes" : "files go"} to the Recycle Bin. Unsaved edits in open tabs stay in the editor.`
        : "The files go back to their staged version. This can't be undone with Undo.";
  const choice = await confirmDialog({
    title: "Discard changes",
    message,
    detail,
    buttons: [
      { label: "Cancel", value: "cancel" },
      { label: one ? "Discard" : `Discard ${entries.length} files`, value: "discard", danger: true },
    ],
  });
  if (choice === "discard") await discard(entries);
}

/* ---------- Commit ---------- */

/** Commits the staged changes, offering to stage everything when nothing is staged. */
export async function commitWith(message: string, amend: boolean): Promise<boolean> {
  if (!message.trim()) {
    notify("Type a commit message first.", "error");
    return false;
  }
  if (!staged().length && !amend) {
    const all = unstaged();
    if (!all.length) {
      notify("There's nothing to commit.");
      return false;
    }
    const choice = await confirmDialog({
      title: "Commit",
      message: "Nothing is staged. Stage all changes and commit them?",
      detail: `${all.length} ${all.length === 1 ? "file" : "files"}, untracked files included.`,
      buttons: [
        { label: "Cancel", value: "cancel" },
        { label: "Stage all and commit", value: "all", primary: true },
      ],
    });
    if (choice !== "all") return false;
    await stage(all.map((e) => e.path));
    if (!staged().length) return false;
  }
  return !!(await commit(message, amend));
}

/* ---------- Branches ---------- */

function promptName(title: string, placeholder: string, onName: (name: string) => void) {
  openQuickPick({
    title,
    placeholder,
    acceptQuery: true,
    items: (q): PickItem[] => {
      const name = q.trim();
      if (!name) return [{ id: "::none", label: "Type a branch name", dim: true }];
      // git check-ref-format's main rules, so most mistakes show before git says no.
      if (/[\s~^:?*[\\]|\.\.|@\{|\/\/|^[-/.]|[/.]$|\.lock$/.test(name)) return [{ id: "::none", label: `"${name}" isn't a valid branch name`, dim: true }];
      return [{ id: "::ok", label: name, tag: "NEW", detail: "Enter to create and switch" }];
    },
    onPick: (item, q) => item?.id === "::ok" && onName(q.trim()),
  });
}

export async function pickBranch() {
  if (!git.repo) return notify("This folder isn't in a git repository.");
  const list = (await branches()) ?? [];
  const head = git.status?.branch.head;
  const items: PickItem[] = [
    { id: "::new", label: "Create new branch…", detail: head ? `from ${head}` : "from HEAD" },
    { id: "::from", label: "Create new branch from…", detail: "pick the starting point" },
  ];
  for (const b of list) {
    items.push({
      id: (b.remote ? "r:" : "l:") + b.name,
      label: b.name,
      tag: b.current ? "CURRENT" : b.remote ? "REMOTE" : undefined,
      detail: [b.subject, b.when].filter(Boolean).join(" · "),
      dim: b.current,
    });
  }
  openQuickPick({
    title: "Branches",
    placeholder: "Switch to a branch",
    noun: "branches",
    items,
    onPick: (item) => {
      if (!item || item.dim) return;
      if (item.id === "::new") return promptName("New branch", "Name the new branch", (n) => void switchBranch(n, true));
      if (item.id === "::from") return pickStart(list.map((b) => b.name));
      const name = item.id.slice(2);
      // A remote branch: switch to a local branch of the same name tracking it.
      void switchBranch(item.id.startsWith("r:") ? name.slice(name.indexOf("/") + 1) : name);
    },
  });
}

function pickStart(names: string[]) {
  openQuickPick({
    title: "New branch from",
    placeholder: "Pick the branch or ref to start from",
    noun: "branches",
    items: names.map((n) => ({ id: n, label: n })),
    acceptQuery: true,
    onPick: (item, q) => {
      const from = item?.id ?? q.trim();
      if (from) promptName(`New branch from ${from}`, "Name the new branch", (n) => void switchBranch(n, true, from));
    },
  });
}

/* ---------- Stash ---------- */

export function promptStash(untracked = false) {
  if (!git.repo) return;
  openQuickPick({
    title: untracked ? "Stash (with untracked files)" : "Stash",
    placeholder: "Message (optional)",
    acceptQuery: true,
    items: (q): PickItem[] => [
      { id: "::ok", label: q.trim() || "Stash without a message", tag: "STASH", detail: untracked ? "tracked and untracked changes" : "tracked changes" },
      { id: "::toggle", label: untracked ? "Leave untracked files out" : "Include untracked files", dim: false },
    ],
    onPick: (item, q) => {
      if (item?.id === "::toggle") return promptStash(!untracked);
      if (item?.id === "::ok" || !item) void stash("push", { message: q.trim(), untracked });
    },
  });
}

export function pickStash(op: "apply" | "pop" | "drop" | "view") {
  if (!git.stashes.length) return notify("There are no stashes.");
  const verb = { apply: "Apply", pop: "Pop", drop: "Drop", view: "View" }[op];
  openQuickPick({
    title: `${verb} stash`,
    placeholder: "Pick a stash",
    noun: "stashes",
    items: git.stashes.map((s) => ({ id: String(s.index), label: s.message, tag: `@{${s.index}}`, detail: s.when })),
    onPick: (item) => {
      if (!item) return;
      const s = git.stashes.find((x) => String(x.index) === item.id);
      if (!s) return;
      if (op === "view") void viewStash(s.index, s.message);
      else if (op === "drop") void confirmDrop(s.index, s.message);
      else void stash(op, { index: s.index });
    },
  });
}

export async function confirmDrop(index: number, message: string) {
  const choice = await confirmDialog({
    title: "Drop stash",
    message: `Drop stash@{${index}}?`,
    detail: `"${message}" will be deleted.`,
    buttons: [
      { label: "Cancel", value: "cancel" },
      { label: "Drop", value: "drop", danger: true },
    ],
  });
  if (choice === "drop") await stash("drop", { index });
}

/* ---------- Remote ---------- */

export const fetchRemote = () => remote("fetch");
export const pullRemote = () => remote("pull");
export const pushRemote = () => remote("push");

export function createBranch(from: string | null = null) {
  promptName(from ? `New branch from ${from}` : "New branch", "Name the new branch", (n) => void switchBranch(n, true, from));
}

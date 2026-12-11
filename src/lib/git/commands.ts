/** Git commands for the registry: the Git menu, the command palette and key bindings. */
import type { Command } from "../commands/registry.svelte";
import { activeTab } from "../tabs/tabs.svelte";
import { workspace } from "../workspace/workspace.svelte";
import { entryAt, git, initRepo, refresh, relPath, stage, sync, unstage } from "./git.svelte";
import { confirmDiscard, createBranch, fetchRemote, openDiff, pickBranch, pickStash, promptStash, pullRemote, pushRemote } from "./actions";

const inRepo = () => !!git.repo;
const free = () => !!git.repo && !git.remote;
/** The active file's status entry, when it has changes. */
const activeEntry = () => {
  const p = activeTab()?.virtual?.kind === "diff" ? (activeTab()!.virtual as { path: string }).path : activeTab()?.path;
  return p && relPath(p) ? entryAt(p) : undefined;
};

export function gitCommands(showScm: () => void): Command[] {
  return [
    { id: "git.commit", title: "Commit…", category: "Git", when: inRepo, run: showScm },
    { id: "git.refresh", title: "Refresh Status", category: "Git", when: inRepo, run: () => void refresh() },
    { id: "git.pull", title: "Pull", category: "Git", when: free, run: () => void pullRemote() },
    { id: "git.push", title: "Push", category: "Git", when: free, run: () => void pushRemote() },
    { id: "git.fetch", title: "Fetch", category: "Git", when: free, run: () => void fetchRemote() },
    { id: "git.sync", title: "Sync (Pull, then Push)", category: "Git", when: free, run: () => void sync() },
    { id: "git.checkout", title: "Switch Branch…", category: "Git", when: inRepo, run: () => void pickBranch() },
    { id: "git.branch", title: "Create Branch…", category: "Git", when: inRepo, run: () => createBranch() },
    { id: "git.stash", title: "Stash…", category: "Git", when: inRepo, run: () => promptStash(false) },
    { id: "git.stashUntracked", title: "Stash (Include Untracked)…", category: "Git", when: inRepo, run: () => promptStash(true) },
    { id: "git.stashApply", title: "Apply Stash…", category: "Git", when: () => inRepo() && git.stashes.length > 0, run: () => pickStash("apply") },
    { id: "git.stashPop", title: "Pop Stash…", category: "Git", when: () => inRepo() && git.stashes.length > 0, run: () => pickStash("pop") },
    { id: "git.stashDrop", title: "Drop Stash…", category: "Git", when: () => inRepo() && git.stashes.length > 0, run: () => pickStash("drop") },
    { id: "git.stashView", title: "View Stash…", category: "Git", when: () => inRepo() && git.stashes.length > 0, run: () => pickStash("view") },
    {
      id: "git.openChanges",
      title: "Open Changes (Diff)",
      category: "Git",
      when: () => !!activeEntry() && activeEntry()!.kind !== "conflict",
      run: () => {
        const e = activeEntry()!;
        openDiff(e, e.kind !== "untracked" && e.worktree === "." ? "staged" : "worktree");
      },
    },
    { id: "git.stageFile", title: "Stage Current File", category: "Git", when: () => !!activeEntry(), run: () => void stage([activeEntry()!.path]) },
    {
      id: "git.unstageFile",
      title: "Unstage Current File",
      category: "Git",
      when: () => !!activeEntry() && activeEntry()!.index !== "." && activeEntry()!.kind !== "untracked",
      run: () => void unstage([activeEntry()!.path]),
    },
    {
      id: "git.discardFile",
      title: "Discard Changes in Current File",
      category: "Git",
      when: () => !!activeEntry() && activeEntry()!.worktree !== ".",
      run: () => void confirmDiscard([activeEntry()!]),
    },
    { id: "git.init", title: "Initialise Repository", category: "Git", when: () => !!workspace.root && !git.repo, run: () => void initRepo() },
  ];
}

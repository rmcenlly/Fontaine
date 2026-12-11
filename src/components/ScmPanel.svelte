<script lang="ts">
  /**
   * Source control (lazy): commit box, then Merge conflicts, Staged changes, Changes and Stashes.
   * Clicking a file opens its diff; row buttons stage, unstage, discard or open the file.
   */
  import Icon from "../lib/ui/Icon.svelte";
  import type { GitEntry } from "../lib/ipc/git";
  import { absPath, cancelRemote, conflicts, git, initRepo, lastMessage, letterOf, stage, staged, stash, toneOf, unstage, unstaged } from "../lib/git/git.svelte";
  import { commitWith, confirmDiscard, confirmDrop, openDiff, pickBranch, promptStash, viewStash } from "../lib/git/actions";
  import { openPath } from "../lib/tabs/tabs.svelte";
  import { workspace, openFolderDialog } from "../lib/workspace/workspace.svelte";

  let message = $state("");
  let amend = $state(false);
  let box = $state<HTMLTextAreaElement>();
  const open = $state({ conflicts: true, staged: true, changes: true, stashes: true });

  const stagedList = $derived(git.status ? staged() : []);
  const changeList = $derived(git.status ? unstaged() : []);
  const conflictList = $derived(git.status ? conflicts() : []);
  const branch = $derived(git.status?.branch);
  const branchName = $derived(branch?.head ?? (branch?.oid ? `${branch.oid.slice(0, 7)} (detached)` : "no commits yet"));

  async function toggleAmend() {
    amend = !amend;
    if (amend && !message.trim()) message = (await lastMessage()) ?? "";
    box?.focus();
  }

  async function doCommit() {
    if (await commitWith(message, amend)) {
      message = "";
      amend = false;
    } else box?.focus();
  }

  const name = (p: string) => p.split("/").pop() ?? p;
  const dir = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "");
  const WORDS: Record<string, string> = { M: "modified", A: "added", D: "deleted", R: "renamed", C: "copied", U: "untracked", "!": "conflicted" };
</script>

{#snippet fileRow(e: GitEntry, mode: "staged" | "worktree" | "conflict")}
  {@const letter = mode === "staged" ? (e.index === "T" ? "M" : e.index) : letterOf(e)}
  {@const tone = mode === "staged" ? (e.index === "A" || e.index === "R" || e.index === "C" ? "add" : e.index === "D" ? "del" : "mod") : toneOf(e)}
  <li>
    <button
      class="row"
      title="{e.origPath ? `${e.origPath} → ` : ''}{e.path} · {WORDS[letter] ?? 'changed'}"
      onclick={() => (mode === "conflict" ? openPath(absPath(e.path)) : openDiff(e, mode))}
    >
      <span class="name git-{tone}" class:gone={letter === "D"}>{name(e.path)}</span>
      <span class="dir">{dir(e.path)}</span>
      <span class="letter git-{tone}" aria-label={WORDS[letter] ?? "changed"}>{letter}</span>
    </button>
    <span class="acts">
      {#if letter !== "D"}
        <button class="act" title="Open file" aria-label="Open {name(e.path)}" onclick={() => openPath(absPath(e.path))}><Icon name="openFile" size={14} /></button>
      {/if}
      {#if mode === "worktree"}
        <button class="act" title="Discard changes" aria-label="Discard changes to {name(e.path)}" onclick={() => confirmDiscard([e])}><Icon name="discard" size={14} /></button>
        <button class="act" title="Stage" aria-label="Stage {name(e.path)}" onclick={() => stage([e.path])}><Icon name="plus" size={14} /></button>
      {:else if mode === "staged"}
        <button class="act" title="Unstage" aria-label="Unstage {name(e.path)}" onclick={() => unstage([e.path])}><Icon name="minus" size={14} /></button>
      {:else}
        <button class="act" title="Mark resolved (stage)" aria-label="Mark {name(e.path)} resolved" onclick={() => stage([e.path])}><Icon name="check" size={14} /></button>
      {/if}
    </span>
  </li>
{/snippet}

{#snippet section(key: keyof typeof open, label: string, count: number)}
  <button class="sec" aria-expanded={open[key]} onclick={() => (open[key] = !open[key])}>
    <Icon name={open[key] ? "chevronDown" : "chevronRight"} size={14} />
    <span class="sec-label">{label}</span>
    <span class="sec-count tabular">{count}</span>
  </button>
{/snippet}

{#if !workspace.root}
  <div class="hint">
    <p>No folder open.</p>
    <p>Open a folder that's in a git repository to see its changes, commit, push and pull.</p>
    <button class="btn" onclick={openFolderDialog}>Open folder…</button>
  </div>
{:else if !git.repo}
  <div class="hint">
    <p>No repository.</p>
    <p>{workspace.name} isn't in a git repository.</p>
    <button class="btn" onclick={initRepo}>Initialise repository</button>
  </div>
{:else}
  <div class="scm">
    <div class="commit">
      <button class="branch" onclick={pickBranch} title="Switch branch">
        <Icon name="branch" size={14} stroke={1.8} />
        <span class="branch-name">{branchName}</span>
        {#if branch?.upstream && (branch.ahead || branch.behind)}
          <span class="ab tabular">{#if branch.behind}↓{branch.behind}{/if}{#if branch.ahead}&nbsp;↑{branch.ahead}{/if}</span>
        {/if}
      </button>
      <textarea
        bind:this={box}
        bind:value={message}
        class="msg"
        rows="3"
        spellcheck="true"
        placeholder={amend ? "Amended message" : "Message (Ctrl+Enter to commit)"}
        aria-label="Commit message"
        onkeydown={(e) => {
          if (e.key === "Enter" && e.ctrlKey) {
            e.preventDefault();
            doCommit();
          }
        }}
      ></textarea>
      <div class="commit-row">
        <button class="btn primary" onclick={doCommit} disabled={git.working}>
          <Icon name="check" size={15} stroke={2} />{amend ? "Amend last commit" : stagedList.length ? `Commit ${stagedList.length} staged` : "Commit"}
        </button>
        <label class="amend" title="Change the last commit instead of making a new one">
          <input type="checkbox" checked={amend} onchange={toggleAmend} disabled={!branch?.oid} />Amend
        </label>
      </div>
      {#if git.remote}
        <div class="progress" aria-live="polite">
          <span class="prog-text">{{ fetch: "Fetching", pull: "Pulling", push: "Pushing" }[git.remote.op]}{git.remote.phase ? ` · ${git.remote.phase}` : "…"}{git.remote.percent !== null ? ` ${git.remote.percent}%` : ""}</span>
          <button class="act" title="Cancel" aria-label="Cancel" onclick={cancelRemote}><Icon name="close" size={13} /></button>
          <span class="bar" class:indeterminate={git.remote.percent === null} style:width="{git.remote.percent ?? 30}%"></span>
        </div>
      {/if}
    </div>

    <div class="lists">
      {#if conflictList.length}
        <div class="sec-wrap">{@render section("conflicts", "Merge conflicts", conflictList.length)}</div>
        {#if open.conflicts}
          <ul class="list" aria-label="Merge conflicts">
            {#each conflictList as e (e.path)}{@render fileRow(e, "conflict")}{/each}
          </ul>
        {/if}
      {/if}

      {#if stagedList.length}
        <div class="sec-wrap">
          {@render section("staged", "Staged changes", stagedList.length)}
          <span class="sec-acts">
            <button class="act" title="Unstage all" aria-label="Unstage all" onclick={() => unstage(stagedList.map((e) => e.path))}><Icon name="minus" size={14} /></button>
          </span>
        </div>
        {#if open.staged}
          <ul class="list" aria-label="Staged changes">
            {#each stagedList as e (e.path)}{@render fileRow(e, "staged")}{/each}
          </ul>
        {/if}
      {/if}

      <div class="sec-wrap">
        {@render section("changes", "Changes", changeList.length)}
        {#if changeList.length}
          <span class="sec-acts">
            <button class="act" title="Discard all changes" aria-label="Discard all changes" onclick={() => confirmDiscard(changeList)}><Icon name="discard" size={14} /></button>
            <button class="act" title="Stage all" aria-label="Stage all" onclick={() => stage(changeList.map((e) => e.path))}><Icon name="plus" size={14} /></button>
          </span>
        {/if}
      </div>
      {#if open.changes}
        {#if changeList.length}
          <ul class="list" aria-label="Changes">
            {#each changeList as e (e.path)}{@render fileRow(e, "worktree")}{/each}
          </ul>
        {:else}
          <p class="empty">{stagedList.length ? "Everything else is committed." : "No changes. The working tree matches HEAD."}</p>
        {/if}
      {/if}
      {#if git.status?.truncated}
        <p class="empty">Showing the first 5,000 changes.</p>
      {/if}

      <div class="sec-wrap">
        {@render section("stashes", "Stashes", git.stashes.length)}
        <span class="sec-acts">
          <button class="act" title="Stash changes" aria-label="Stash changes" onclick={() => promptStash(false)}><Icon name="stash" size={14} /></button>
        </span>
      </div>
      {#if open.stashes}
        {#if git.stashes.length}
          <ul class="list" aria-label="Stashes">
            {#each git.stashes as s (s.index)}
              <li>
                <button class="row" title="View stash@{'{'}{s.index}{'}'}" onclick={() => viewStash(s.index, s.message)}>
                  <span class="name">{s.message}</span>
                  <span class="dir">{s.when}</span>
                </button>
                <span class="acts">
                  <button class="act" title="Apply (keep the stash)" aria-label="Apply {s.message}" onclick={() => stash("apply", { index: s.index })}><Icon name="check" size={14} /></button>
                  <button class="act" title="Pop (apply and drop)" aria-label="Pop {s.message}" onclick={() => stash("pop", { index: s.index })}><Icon name="discard" size={14} /></button>
                  <button class="act" title="Drop" aria-label="Drop {s.message}" onclick={() => confirmDrop(s.index, s.message)}><Icon name="trash" size={14} /></button>
                </span>
              </li>
            {/each}
          </ul>
        {:else}
          <p class="empty">No stashes.</p>
        {/if}
      {/if}
    </div>
  </div>
{/if}

<style>
  .scm {
    display: flex;
    flex-direction: column;
    min-height: 0;
    flex: 1;
  }
  .commit {
    display: flex;
    flex-direction: column;
    gap: 6px;
    padding: 0 12px 10px 14px;
  }
  .branch {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 22px;
    margin-left: -4px;
    padding: 0 4px;
    border-radius: 3px;
    color: var(--f-side-fg);
    text-align: left;
    min-width: 0;
  }
  .branch:hover {
    background: var(--f-hover-bg);
  }
  .branch-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .ab {
    color: var(--f-chrome-dim);
    font: 11px var(--f-mono-font);
  }
  .msg {
    resize: vertical;
    min-height: 56px;
    max-height: 240px;
    padding: 6px 8px;
    border-radius: 3px;
    border: 1px solid var(--f-chrome-edge);
    background: var(--f-paper);
    color: var(--f-text);
    font: inherit;
    line-height: 1.45;
  }
  .msg::placeholder {
    color: var(--f-placeholder);
  }
  .msg:focus {
    outline: none;
    border-color: var(--f-focus);
  }
  .commit-row {
    display: flex;
    align-items: center;
    gap: 10px;
  }
  .btn {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    gap: 6px;
    height: 26px;
    padding: 0 12px;
    border-radius: 3px;
    font-weight: 600;
  }
  .btn.primary,
  .hint .btn {
    background: var(--f-status-bg);
    color: var(--f-status-fg);
  }
  .btn.primary {
    flex: 1;
  }
  .btn:disabled {
    opacity: 0.6;
  }
  .amend {
    display: inline-flex;
    align-items: center;
    gap: 5px;
    color: var(--f-chrome-dim);
    white-space: nowrap;
  }
  .amend input {
    accent-color: var(--f-signal);
    margin: 0;
  }
  .progress {
    position: relative;
    display: flex;
    align-items: center;
    gap: 6px;
    padding-bottom: 4px;
    color: var(--f-side-fg);
    font-style: italic;
  }
  .prog-text {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .bar {
    position: absolute;
    left: 0;
    bottom: 0;
    height: 2px;
    background: var(--f-signal);
    transition: width 0.2s;
  }
  .bar.indeterminate {
    animation: slide 1.2s ease-in-out infinite alternate;
  }
  @keyframes slide {
    from {
      margin-left: 0;
    }
    to {
      margin-left: 70%;
    }
  }
  @media (prefers-reduced-motion: reduce) {
    .bar.indeterminate {
      animation: none;
    }
  }
  .lists {
    flex: 1;
    min-height: 0;
    overflow: auto;
    padding-bottom: 12px;
  }
  .sec-wrap {
    position: relative;
  }
  /* Each section after the first starts on a hairline, so Staged, Changes and Stashes read as
     separate drawers rather than one list. */
  .sec-wrap:not(:first-child) {
    margin-top: 4px;
    padding-top: 4px;
    border-top: 1px solid var(--f-chrome-edge);
  }
  .sec-wrap:not(:first-child) .sec-acts {
    top: calc(50% + 2.5px); /* centred on the heading, below the added rule and padding */
  }
  .sec {
    display: flex;
    align-items: center;
    gap: 4px;
    width: 100%;
    height: 24px;
    padding: 0 8px;
    color: var(--f-label);
    text-align: left;
  }
  .sec-label {
    flex: 1;
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.12em;
    font-weight: 600;
  }
  .sec-count {
    min-width: 2ch;
    padding-right: 6px;
    text-align: right;
    font: 11px var(--f-mono-font);
    color: var(--f-chrome-dim);
  }
  .sec-acts,
  .acts {
    position: absolute;
    right: 34px;
    top: 50%;
    transform: translateY(-50%);
    display: flex;
    gap: 1px;
    opacity: 0;
  }
  .sec-wrap:hover .sec-acts,
  .sec-acts:focus-within,
  li:hover .acts,
  .acts:focus-within {
    opacity: 1;
  }
  .list {
    list-style: none;
    margin: 0 0 6px;
    padding: 0;
  }
  li {
    position: relative;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 8px;
    width: 100%;
    height: var(--f-row);
    padding: 0 14px 0 28px;
    text-align: left;
  }
  .row:hover {
    background: var(--f-hover-bg);
  }
  li:hover .dir,
  li:focus-within .dir {
    visibility: hidden;
  }
  .name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    flex: none;
    max-width: 70%;
  }
  .name.gone {
    text-decoration: line-through;
  }
  .dir {
    flex: 1;
    min-width: 0;
    color: var(--f-chrome-dim);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 11px;
  }
  .letter {
    font: 11px var(--f-mono-font);
    min-width: 1ch;
    text-align: right;
  }
  .act {
    width: 22px;
    height: 22px;
    display: grid;
    place-items: center;
    border-radius: 3px;
    color: var(--f-chrome-dim);
    background: var(--f-chrome-2);
  }
  .act:hover {
    color: var(--f-side-fg);
    background: var(--f-hover-bg);
  }
  .git-mod {
    color: var(--f-git-mod);
  }
  .git-add {
    color: var(--f-git-add);
  }
  .git-del {
    color: var(--f-git-del);
  }
  .git-untracked {
    color: var(--f-git-untracked);
  }
  .git-conflict {
    color: var(--f-git-conflict);
  }
  .empty {
    margin: 2px 14px 8px 28px;
    color: var(--f-chrome-dim);
  }
  .hint {
    padding: 4px 14px;
    line-height: 1.5;
    color: var(--f-chrome-dim);
  }
  .hint p {
    margin: 0 0 6px;
  }
  .hint p:first-child {
    color: var(--f-side-fg);
  }
  .tabular {
    font-variant-numeric: tabular-nums;
  }
</style>

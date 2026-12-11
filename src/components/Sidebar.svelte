<script lang="ts">
  import Icon from "../lib/ui/Icon.svelte";
  import { layout, schedulePersist } from "../lib/app.svelte";
  import { activate, closeTab, tabsState } from "../lib/tabs/tabs.svelte";
  import { dirname } from "../lib/ipc/files";
  import { settings, updateSettings } from "../lib/settings.svelte";
  import Explorer from "./Explorer.svelte";
  import Inquire from "./Inquire.svelte";
  import Sessions from "./Sessions.svelte";
  import { activeSessionName, promptNewSession, promptSaveSessionAs } from "../lib/sessions/sessions.svelte";
  import { workspace, openFolder, openFolderDialog } from "../lib/workspace/workspace.svelte";
  import ContextMenu, { type MenuItem } from "./ContextMenu.svelte";
  import { getCommand, run } from "../lib/commands/registry.svelte";
  import { git, refresh as refreshGit } from "../lib/git/git.svelte";

  const SCM_MORE = ["git.pull", "git.push", "git.fetch", "git.sync", "-", "git.checkout", "git.branch", "-", "git.stash", "git.stashUntracked", "git.stashApply", "git.stashPop", "git.stashDrop", "git.stashView"];
  let more = $state<{ x: number; y: number } | null>(null);
  const moreItems = (): MenuItem[] =>
    SCM_MORE.map((id) => {
      if (id === "-") return { separator: true };
      const c = getCommand(id);
      return { label: c?.title ?? id, disabled: !c || (c.when ? !c.when() : false), run: () => run(id) };
    });

  const heading = $derived(
    {
      explorer: workspace.root ? `Drawer · ${workspace.name}` : "Drawer · Open editors",
      inquire: "Inquire",
      scm: "Source control",
      sessions: `Sessions · ${activeSessionName()}`,
    }[layout.view],
  );

  let explorer = $state<Explorer>();
  const shortPath = (p: string) => p.replace(/^[A-Za-z]:[\\/]Users[\\/][^\\/]+/i, "~");

  let dragging = false;
  const MIN_W = 180;
  const MAX_W = 480;
  const clampW = (w: number) => Math.max(MIN_W, Math.min(MAX_W, Math.round(w)));

  function resizeKey(e: KeyboardEvent) {
    const step = e.shiftKey ? 48 : 16;
    const w = settings.sidebarWidth;
    const next = { ArrowLeft: w - step, ArrowRight: w + step, Home: MIN_W, End: MAX_W }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    updateSettings({ sidebarWidth: clampW(next) });
  }

  function startResize(e: PointerEvent) {
    dragging = true;
    const startX = e.clientX;
    const startW = settings.sidebarWidth;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => dragging && updateSettings({ sidebarWidth: clampW(startW + ev.clientX - startX) });
    const up = () => {
      dragging = false;
      target.removeEventListener("pointermove", move);
      schedulePersist();
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up, { once: true });
  }
</script>

<aside class="side" style:width="{settings.sidebarWidth}px" aria-label={heading}>
  <div class="head">
    <h2 class="label" title={workspace.root ?? undefined}>{heading}</h2>
    {#if layout.view === "explorer" && workspace.root}
      <div class="head-acts">
        <button class="act" title="New file" aria-label="New file" onclick={() => explorer?.newFile()}><Icon name="newFile" size={15} /></button>
        <button class="act" title="New folder" aria-label="New folder" onclick={() => explorer?.newFolder()}><Icon name="newFolder" size={15} /></button>
        <button class="act" title="Collapse folders" aria-label="Collapse folders" onclick={() => explorer?.collapseTree()}><Icon name="collapseAll" size={15} /></button>
      </div>
    {:else if layout.view === "scm" && git.repo}
      <div class="head-acts" class:held={!!more}>
        <button class="act" title="Refresh" aria-label="Refresh" onclick={() => refreshGit()}><Icon name="refresh" size={15} /></button>
        <button
          class="act"
          title="More actions"
          aria-label="More source control actions"
          aria-haspopup="menu"
          onclick={(e) => {
            const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
            more = more ? null : { x: r.left, y: r.bottom + 2 };
          }}><Icon name="more" size={15} /></button>
      </div>
    {:else if layout.view === "sessions"}
      <div class="head-acts">
        <button class="act" title="New session" aria-label="New session" onclick={promptNewSession}><Icon name="plus" size={15} /></button>
        <button class="act" title="Save session as" aria-label="Save session as" onclick={promptSaveSessionAs}><Icon name="copy" size={15} /></button>
      </div>
    {/if}
  </div>

  {#if layout.view === "explorer" && workspace.root}
    <Explorer bind:this={explorer} />
  {:else if layout.view === "explorer"}
    {#if tabsState.tabs.length}
      <ul class="list" aria-label="Open editors">
        {#each tabsState.tabs as t (t.id)}
          <li>
            <button class="row" class:on={t.id === tabsState.activeId} aria-current={t.id === tabsState.activeId ? "true" : undefined} onclick={() => activate(t.id)} title={t.path ?? t.title}>
              <span class="name" class:untitled={!t.path}>{t.title}</span>
              <span class="dir">{t.path ? dirname(t.path).split(/[\\/]/).pop() : ""}</span>
              <span class="data">
                {#if t.dirty}<span class="dirty-dot"></span><span class="sr-only">, unsaved</span>{:else if t.pinned}<Icon name="pin" size={12} /><span class="sr-only">, pinned</span>{/if}
              </span>
            </button>
            <button class="x" aria-label="Close {t.title}" onclick={() => closeTab(t.id)}><Icon name="close" size={13} /></button>
          </li>
        {/each}
      </ul>
    {/if}
    <div class="hint">
      <p>No folder open.</p>
      <p>Open folder (<kbd>Ctrl+K Ctrl+O</kbd>) to browse its files, Acquire across it with <kbd>Ctrl+P</kbd> and search it with Inquire.</p>
      <button class="btn" onclick={openFolderDialog}>Open folder…</button>
    </div>
    {#if workspace.recent.length}
      <h3 class="label sub">Recent</h3>
      <ul class="list" aria-label="Recent folders">
        {#each workspace.recent as r (r)}
          <li>
            <button class="row" onclick={() => openFolder(r)} title={r}>
              <span class="name">{r.split(/[\\/]/).pop()}</span>
              <span class="dir">{shortPath(r)}</span>
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  {:else if layout.view === "inquire"}
    <Inquire />
  {:else if layout.view === "scm"}
    {#await import("./ScmPanel.svelte") then m}<m.default />{/await}
  {:else}
    <Sessions />
  {/if}

  {#if more}
    <ContextMenu items={moreItems()} x={more.x} y={more.y} label="Source control" onClose={() => (more = null)} />
  {/if}

  <!-- A window splitter: drag it, or focus it and use the arrow keys (Shift for bigger steps).
       A focusable separator is interactive in ARIA; the lint treats every separator as static. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    class="resize"
    role="separator"
    aria-orientation="vertical"
    aria-label="Resize sidebar"
    aria-valuemin={MIN_W}
    aria-valuemax={MAX_W}
    aria-valuenow={settings.sidebarWidth}
    tabindex="0"
    title="Drag to resize"
    onpointerdown={startResize}
    onkeydown={resizeKey}
  ></div>
</aside>

<style>
  .side {
    position: relative;
    display: flex;
    flex-direction: column;
    flex: none;
    background: var(--f-chrome-2);
    color: var(--f-side-fg);
    padding-top: 10px;
    min-width: 0;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 22px;
    padding: 0 8px 6px 14px;
  }
  h2 {
    flex: 1;
    min-width: 0;
    margin: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .sub {
    margin: 10px 0 4px;
    padding: 0 14px;
  }
  .head-acts {
    display: flex;
    gap: 1px;
    opacity: 0;
  }
  .side:hover .head-acts,
  .head-acts:focus-within,
  .head-acts.held {
    opacity: 1;
  }
  .act {
    width: 22px;
    height: 22px;
    display: grid;
    place-items: center;
    border-radius: 3px;
    color: var(--f-chrome-dim);
  }
  .act:hover {
    color: var(--f-side-fg);
    background: var(--f-hover-bg);
  }
  .list {
    list-style: none;
    margin: 0 0 10px;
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
    padding: 0 14px;
    text-align: left;
  }
  .row:hover {
    background: var(--f-hover-bg);
  }
  .row.on {
    background: var(--f-select-bg);
    color: var(--f-select-fg);
  }
  .name {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .name.untitled {
    font-style: italic;
  }
  .dir {
    flex: 1;
    color: var(--f-chrome-dim);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 11px;
  }
  .data {
    display: inline-flex;
    align-items: center;
    justify-content: flex-end;
    color: var(--f-chrome-dim);
    min-width: 12px;
  }
  /* Same mark as the tab strip; git letters (M2) keep their own column and colours. */
  .dirty-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--f-signal);
  }
  .row.on .dir {
    color: inherit;
  }
  .row.on .data {
    color: var(--f-select-signal);
  }
  .x {
    position: absolute;
    right: 30px;
    top: 50%;
    transform: translateY(-50%);
    width: 18px;
    height: 18px;
    display: grid;
    opacity: 0;
    place-items: center;
    border-radius: 3px;
  }
  li:hover .x,
  li:focus-within .x {
    opacity: 1;
  }
  .row.on + .x {
    color: var(--f-select-fg);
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
  kbd {
    font: 11px var(--f-mono-font);
    color: var(--f-side-fg);
  }
  .btn {
    margin-top: 6px;
    height: 26px;
    padding: 0 12px;
    border-radius: 3px;
    background: var(--f-status-bg);
    color: var(--f-status-fg);
    font-weight: 600;
  }
  .resize {
    position: absolute;
    top: 0;
    right: -3px;
    width: 6px;
    height: 100%;
    cursor: col-resize;
    z-index: 2;
  }
  /* Keyboard focus shows as a line along the edge rather than a box around the 6px strip. */
  .resize:focus-visible {
    outline: none;
    background: linear-gradient(to right, transparent 2px, var(--f-focus) 2px 4px, transparent 4px);
  }
</style>

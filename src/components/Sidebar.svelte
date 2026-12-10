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
  function startResize(e: PointerEvent) {
    dragging = true;
    const startX = e.clientX;
    const startW = settings.sidebarWidth;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => dragging && updateSettings({ sidebarWidth: Math.max(180, Math.min(480, startW + ev.clientX - startX)) });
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
    <div class="hint"><p>No repository.</p><p>Source control (status, staging, commit, push, stash, branches) arrives in M6.</p></div>
  {:else}
    <Sessions />
  {/if}

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="resize" onpointerdown={startResize} title="Drag to resize"></div>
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
  .head-acts:focus-within {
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
    color: var(--f-signal);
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
</style>

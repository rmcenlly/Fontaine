<script lang="ts">
  import Icon from "../lib/ui/Icon.svelte";
  import ContextMenu, { type MenuItem } from "./ContextMenu.svelte";
  import {
    confirmDeleteSession,
    promptRenameSession,
    sessionDetail,
    sessions,
    switchSession,
    type SessionSummary,
  } from "../lib/sessions/sessions.svelte";
  import { tabsState } from "../lib/tabs/tabs.svelte";
  import { workspace } from "../lib/workspace/workspace.svelte";

  // The active row describes what is open now, not what was last written.
  function detail(s: SessionSummary): string {
    if (s.id !== sessions.activeId) return sessionDetail(s);
    return sessionDetail({
      ...s,
      root: workspace.root,
      files: tabsState.tabs.filter((t) => t.path).length,
      notes: tabsState.tabs.filter((t) => !t.path).length,
    });
  }

  let menu = $state<{ x: number; y: number; s: SessionSummary } | null>(null);

  function menuItems(s: SessionSummary): MenuItem[] {
    return [
      { label: "Switch to session", run: () => switchSession(s.id), disabled: s.id === sessions.activeId },
      { separator: true },
      { label: "Rename…", run: () => promptRenameSession(s.id) },
      { label: "Delete…", run: () => confirmDeleteSession(s.id), disabled: sessions.list.length < 2 },
    ];
  }

  function onKey(e: KeyboardEvent, s: SessionSummary) {
    if (e.key === "F2") {
      e.preventDefault();
      promptRenameSession(s.id);
    } else if (e.key === "Delete") {
      e.preventDefault();
      confirmDeleteSession(s.id);
    } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
      menu = { x: box.left + 24, y: box.bottom, s };
    }
  }
</script>

<ul class="list" aria-label="Sessions">
  {#each sessions.list as s (s.id)}
    {@const on = s.id === sessions.activeId}
    <li>
      <button
        class="row"
        class:on
        aria-current={on ? "true" : undefined}
        disabled={sessions.switching}
        onclick={() => switchSession(s.id)}
        onkeydown={(e) => onKey(e, s)}
        oncontextmenu={(e) => {
          e.preventDefault();
          menu = { x: e.clientX, y: e.clientY, s };
        }}
      >
        <span class="name">{s.name}</span>
        <span class="dir">{detail(s)}</span>
      </button>
      <span class="acts">
        <button class="x" title="Rename" aria-label="Rename {s.name}" onclick={() => promptRenameSession(s.id)}><Icon name="rename" size={13} /></button>
        {#if sessions.list.length > 1}
          <button class="x" title="Delete" aria-label="Delete {s.name}" onclick={() => confirmDeleteSession(s.id)}><Icon name="trash" size={13} /></button>
        {/if}
      </span>
    </li>
  {/each}
</ul>
<div class="hint">
  <p>Sessions keep their own tabs, notes and folder.</p>
  <p>Everything is saved as you work, unsaved changes included. Switch with <kbd>Ctrl+Alt+S</kbd>.</p>
</div>

{#if menu}
  <ContextMenu items={menuItems(menu.s)} x={menu.x} y={menu.y} label="Session" onClose={() => (menu = null)} />
{/if}

<style>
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
    flex-direction: column;
    align-items: stretch;
    justify-content: center;
    gap: 1px;
    width: 100%;
    min-height: calc(var(--f-row) * 1.75);
    padding: 4px 64px 4px 14px;
    text-align: left;
  }
  .row:hover {
    background: var(--f-hover-bg);
  }
  .row.on {
    background: var(--f-select-bg);
    color: var(--f-select-fg);
  }
  .name,
  .dir {
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .name {
    font-weight: 600;
  }
  .dir {
    color: var(--f-chrome-dim);
    font-size: 11px;
  }
  .row.on .dir {
    color: inherit;
    opacity: 0.8;
  }
  .acts {
    position: absolute;
    right: 10px;
    top: 50%;
    transform: translateY(-50%);
    display: flex;
    gap: 2px;
    opacity: 0;
  }
  li:hover .acts,
  li:focus-within .acts {
    opacity: 1;
  }
  .x {
    width: 22px;
    height: 22px;
    display: grid;
    place-items: center;
    border-radius: 3px;
    color: var(--f-chrome-dim);
  }
  .x:hover {
    color: var(--f-side-fg);
    background: var(--f-hover-bg);
  }
  .row.on + .acts .x {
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
  kbd {
    font: 11px var(--f-mono-font);
    color: var(--f-side-fg);
  }
</style>

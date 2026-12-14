<script lang="ts">
  import { workspace } from "../lib/workspace/workspace.svelte";
  import ContextMenu, { type MenuItem } from "./ContextMenu.svelte";
  import Icon from "../lib/ui/Icon.svelte";
  import { getCommand, run } from "../lib/commands/registry.svelte";
  import { openAcquire, windowControls } from "../lib/app.svelte";
  import { activeTab } from "../lib/tabs/tabs.svelte";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { onMount } from "svelte";
  // The 16–32 px drawing from the icon set: heavier strokes that hold up at title-bar size.
  import markUrl from "../assets/mark.svg";

  const MENUS: Record<string, (string | "-")[]> = {
    File: ["file.new", "file.open", "file.openFolder", "file.revealRecent", "-", "session.switch", "session.new", "session.saveAs", "-", "file.save", "file.saveAs", "file.saveAll", "-", "file.close", "file.closeAll", "-", "pref.settings", "pref.settingsJson", "-", "app.quit"],
    Edit: ["edit.undo", "edit.redo", "-", "edit.find", "edit.gotoLine", "-", "status.encoding", "status.eol", "status.indent"],
    View: ["view.palette", "-", "view.explorer", "view.inquire", "view.scm", "view.sessions", "view.sidebar", "-", "view.wordWrap", "markdown.cycle", "markdown.fullWidth", "view.theme", "view.density", "-", "view.zoomIn", "view.zoomOut", "view.zoomReset"],
    Go: ["view.acquire", "edit.gotoLine", "-", "go.nextEditor", "go.prevEditor", "go.switchEditor"],
    Git: ["git.commit", "-", "git.pull", "git.push", "git.fetch", "git.sync", "-", "git.checkout", "git.branch", "-", "git.stash", "git.stashUntracked", "git.stashApply", "git.stashPop", "git.stashDrop", "git.stashView", "-", "git.openChanges", "git.stageFile", "git.unstageFile", "git.discardFile", "-", "git.refresh", "git.init"],
  };
  const KEYS: Record<string, string> = { "edit.undo": "Ctrl+Z", "edit.redo": "Ctrl+Y", "edit.find": "Ctrl+F" };

  let open = $state<{ name: string; x: number; y: number } | null>(null);
  let maximized = $state(false);

  function itemsFor(name: string): MenuItem[] {
    return MENUS[name].map((id) => {
      if (id === "-") return { separator: true };
      const c = getCommand(id);
      return {
        label: c?.title ?? id,
        key: KEYS[id] ?? c?.key,
        disabled: !c || (c.when ? !c.when() : false),
        run: () => run(id),
      };
    });
  }

  function openMenu(name: string, e: MouseEvent) {
    const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
    open = open?.name === name ? null : { name, x: r.left, y: r.bottom + 2 };
  }

  function hoverMenu(name: string, e: MouseEvent) {
    if (open && open.name !== name) openMenu(name, e);
  }

  /** The open folder; with none, the label names the active file instead. */
  const project = $derived(workspace.root ? workspace.name : null);
  const fileName = $derived(activeTab()?.title ?? null);
  const fileDirty = $derived(activeTab()?.dirty ?? false);

  onMount(() => {
    const w = getCurrentWindow();
    w.isMaximized().then((m) => (maximized = m)).catch(() => {});
    const un = w.onResized(() => w.isMaximized().then((m) => (maximized = m)).catch(() => {}));
    return () => {
      un.then((f) => f());
    };
  });
</script>

<header class="title" data-tauri-drag-region>
  <div class="left" data-tauri-drag-region>
    <span class="mark" data-tauri-drag-region>
      <img src={markUrl} width="20" height="20" alt="" draggable="false" data-tauri-drag-region />FONTAINE
    </span>
    <nav class="menus" aria-label="Main menu">
      {#each Object.keys(MENUS) as name}
        <button class:open={open?.name === name} onclick={(e) => openMenu(name, e)} onpointerenter={(e) => hoverMenu(name, e)} aria-haspopup="menu" aria-expanded={open?.name === name}>
          {name}
        </button>
      {/each}
    </nav>
  </div>

  <button class="project" onclick={() => openAcquire()} title={workspace.root ? `${workspace.root}: Acquire a file (Ctrl+P)` : "Acquire a file (Ctrl+P)"}>
    <span class="dot" class:hollow={!project} aria-hidden="true"></span>
    <span class="name">{project ?? "No folder open"}</span>
    {#if project}
      {#if workspace.branch}<span class="branch">· {workspace.branch}</span>{/if}
    {:else if fileName}<span class="branch">· {#if fileDirty}<span class="dirty"></span><span class="sr-only">unsaved, </span>{/if}{fileName}</span>{/if}
    <kbd>Ctrl+P</kbd>
  </button>

  <div class="right" data-tauri-drag-region>
    <div class="controls">
      <button aria-label="Minimize" onclick={() => windowControls("min")}><Icon name="minimize" size={16} stroke={1.3} /></button>
      <button aria-label={maximized ? "Restore" : "Maximize"} onclick={() => windowControls("max")}>
        <Icon name={maximized ? "restore" : "maximize"} size={maximized ? 15 : 13} stroke={1.3} />
      </button>
      <button class="close" aria-label="Close" onclick={() => windowControls("close")}><Icon name="close" size={16} stroke={1.3} /></button>
    </div>
  </div>
</header>

{#if open}
  <ContextMenu items={itemsFor(open.name)} x={open.x} y={open.y} label={open.name} onClose={() => (open = null)} />
{/if}

<style>
  .title {
    display: grid;
    grid-template-columns: 1fr auto 1fr;
    align-items: center;
    height: var(--f-title-h);
    background: var(--f-chrome);
    color: var(--f-chrome-dim);
  }
  .left {
    display: flex;
    align-items: center;
    gap: 10px;
    padding-left: 14px;
    min-width: 0;
  }
  .mark {
    display: flex;
    align-items: center;
    gap: 7px;
    color: var(--f-chrome-fg);
    font-size: 11.5px;
    font-weight: 700;
    letter-spacing: 0.12em;
    margin-right: 6px;
  }
  .mark img {
    flex: none;
    user-select: none;
  }
  .menus {
    display: flex;
  }
  .menus button {
    height: 24px;
    padding: 0 8px;
    border-radius: 3px;
    color: var(--f-chrome-dim);
  }
  .menus button:hover,
  .menus button.open {
    background: var(--f-chrome-2);
    color: var(--f-chrome-fg);
  }
  .project {
    position: relative;
    display: flex;
    align-items: center;
    justify-content: center;
    gap: 8px;
    width: min(520px, 42vw);
    height: 22px;
    min-width: 0;
    padding: 0 64px;
    border-radius: 5px;
    background: var(--f-chrome-2);
    border: 1px solid var(--f-chrome-edge);
    color: var(--f-chrome-fg);
  }
  .project:hover {
    border-color: var(--f-chrome-dim);
  }
  .dot {
    width: 6px;
    height: 6px;
    border-radius: 50%;
    background: var(--f-label);
    flex: none;
  }
  .dot.hollow {
    background: transparent;
    box-shadow: inset 0 0 0 1.3px var(--f-label);
  }
  /* Long names truncate; the branch gives way first. */
  .project .name,
  .branch {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .project .name {
    flex: 0 1 auto;
  }
  .branch {
    flex: 0 100 auto;
    color: var(--f-chrome-dim);
  }
  .branch .dirty {
    display: inline-block;
    width: 6px;
    height: 6px;
    margin: 0 5px 1px 0;
    border-radius: 50%;
    background: var(--f-signal);
    vertical-align: middle;
  }
  .project kbd {
    position: absolute;
    right: 10px;
    font: 11px var(--f-mono-font);
    color: var(--f-chrome-dim);
  }
  .right {
    display: flex;
    justify-content: flex-end;
    height: 100%;
  }
  .controls {
    display: flex;
    height: 100%;
  }
  .controls button {
    width: 46px;
    height: 100%;
    display: grid;
    place-items: center;
    color: var(--f-chrome-fg);
  }
  .controls button:hover {
    background: var(--f-chrome-2);
  }
  .controls .close:hover {
    background: var(--f-close-hover-bg, #c42b1c);
    color: var(--f-close-hover-fg, #fff);
  }
</style>

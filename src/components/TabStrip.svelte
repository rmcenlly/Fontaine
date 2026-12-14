<script lang="ts">
  import Icon from "../lib/ui/Icon.svelte";
  import ContextMenu, { type MenuItem } from "./ContextMenu.svelte";
  import ViewSwitch from "./ViewSwitch.svelte";
  import { activate, closeOthers, closeTab, closeToRight, moveTab, tabsState, togglePin, type Tab } from "../lib/tabs/tabs.svelte";
  import { schedulePersist } from "../lib/app.svelte";

  let strip: HTMLDivElement;
  let menu = $state<{ x: number; y: number; tab: Tab } | null>(null);
  let drag = $state<{ id: string; over: number } | null>(null);

  function onPointerDown(e: PointerEvent, tab: Tab) {
    if (e.button === 1) {
      e.preventDefault();
      closeTab(tab.id);
      return;
    }
    if (e.button !== 0) return;
    activate(tab.id);
    const startX = e.clientX;
    const el = e.currentTarget as HTMLElement;
    let started = false;
    const move = (ev: PointerEvent) => {
      if (!started && Math.abs(ev.clientX - startX) < 5) return;
      if (!started) {
        started = true;
        el.setPointerCapture(ev.pointerId);
      }
      drag = { id: tab.id, over: indexAt(ev.clientX) };
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      if (started && drag) {
        const from = tabsState.tabs.findIndex((t) => t.id === drag!.id);
        const to = drag.over > from ? drag.over - 1 : drag.over;
        moveTab(drag.id, to);
        schedulePersist();
      }
      drag = null;
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up, { once: true });
  }

  /** Insertion index for a pointer x position. */
  function indexAt(x: number): number {
    const els = [...strip.querySelectorAll<HTMLElement>("[data-tab]")];
    for (let i = 0; i < els.length; i++) {
      const r = els[i].getBoundingClientRect();
      if (x < r.left + r.width / 2) return i;
    }
    return els.length;
  }

  function contextItems(tab: Tab): MenuItem[] {
    return [
      { label: "Close", key: "Ctrl+W", run: () => closeTab(tab.id) },
      { label: "Close others", run: () => closeOthers(tab.id) },
      { label: "Close to the right", run: () => closeToRight(tab.id) },
      { separator: true },
      { label: tab.pinned ? "Unpin" : "Pin", key: "Ctrl+K Shift+Enter", run: () => (togglePin(tab.id), schedulePersist()) },
      { separator: true },
      { label: "Copy path", disabled: !tab.path, run: () => tab.path && navigator.clipboard.writeText(tab.path) },
    ];
  }

  function onWheel(e: WheelEvent) {
    if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
      strip.scrollLeft += e.deltaY;
      e.preventDefault();
    }
  }

  $effect(() => {
    // Keep the active tab in view.
    const id = tabsState.activeId;
    if (!id || !strip) return;
    strip.querySelector<HTMLElement>(`[data-id="${id}"]`)?.scrollIntoView({ block: "nearest", inline: "nearest" });
  });
</script>

<div class="row">
<div class="tabs" role="tablist" aria-label="Open editors" bind:this={strip} onwheel={onWheel}>
  {#each tabsState.tabs as tab, i (tab.id)}
    {#if drag && drag.over === i}<span class="drop" aria-hidden="true"></span>{/if}
    <div
      data-tab
      data-id={tab.id}
      class="tab"
      class:on={tab.id === tabsState.activeId}
      class:pinned={tab.pinned}
      class:slot={tab.id === tabsState.activeId || tab.dirty}
      class:dragging={drag?.id === tab.id}
      role="tab"
      tabindex={tab.id === tabsState.activeId ? 0 : -1}
      aria-selected={tab.id === tabsState.activeId}
      title={tab.path ?? tab.title}
      onpointerdown={(e) => onPointerDown(e, tab)}
      oncontextmenu={(e) => {
        e.preventDefault();
        menu = { x: e.clientX, y: e.clientY, tab };
      }}
      onkeydown={(e) => {
        if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          const n = tabsState.tabs.length;
          const next = tabsState.tabs[(i + (e.key === "ArrowRight" ? 1 : -1) + n) % n];
          activate(next.id);
          strip.querySelector<HTMLElement>(`[data-id="${next.id}"]`)?.focus();
        }
      }}
    >
      {#if tab.pinned}<span class="pin" aria-label="Pinned"><Icon name="pin" size={12} /></span>{/if}
      <span class="title" class:untitled={!tab.path}>{tab.title}</span>
      {#if !tab.pinned}
        <button
          class="end"
          class:dirty={tab.dirty}
          aria-label={tab.dirty ? `${tab.title} has unsaved changes. Close` : `Close ${tab.title}`}
          onpointerdown={(e) => e.stopPropagation()}
          onclick={() => closeTab(tab.id)}
        >
          <span class="dot" aria-hidden="true"></span>
          <span class="x" aria-hidden="true"><Icon name="close" size={13} /></span>
        </button>
      {:else if tab.dirty}
        <span class="end dirty static" aria-label="Unsaved changes"><span class="dot"></span></span>
      {/if}
    </div>
  {/each}
  {#if drag && drag.over === tabsState.tabs.length}<span class="drop" aria-hidden="true"></span>{/if}
</div>
<ViewSwitch />
</div>

{#if menu}
  <ContextMenu items={contextItems(menu.tab)} x={menu.x} y={menu.y} label="Tab" onClose={() => (menu = null)} />
{/if}

<style>
  /* Tabs on the left (scrolling), the active file's view buttons pinned at the right. */
  .row {
    display: flex;
    height: var(--f-tabs-h);
    background: var(--f-tabs-ground, var(--f-chrome));
    flex: none;
  }
  .tabs {
    display: flex;
    align-items: flex-end;
    gap: 2px;
    height: 100%;
    padding-left: 6px;
    overflow-x: auto;
    overflow-y: hidden;
    scrollbar-width: none;
    flex: 1 1 auto;
    min-width: 0;
  }
  .tabs::-webkit-scrollbar {
    display: none;
  }
  .tab {
    position: relative;
    display: flex;
    align-items: center;
    gap: 8px;
    height: var(--f-tab-h);
    /* Symmetric like the comp's card tabs; only the active and dirty tabs reserve a close slot. */
    padding: 0 16px;
    border-radius: 3px 3px 0 0;
    background: var(--f-tab-bg);
    color: var(--f-tab-fg);
    white-space: nowrap;
    flex: none;
    max-width: 240px;
  }
  .tab.on {
    height: var(--f-tab-h-active);
    background: var(--f-tab-active-bg);
    color: var(--f-tab-active-fg);
    font-weight: 600;
  }
  .tab.slot {
    padding-right: 8px;
  }
  .tab.pinned {
    padding-left: 10px;
  }
  /* Clean background tabs: the close button floats over the right padding on hover. */
  .tab:not(.slot) .end {
    position: absolute;
    right: 3px;
    width: 14px;
    height: 14px;
  }
  .tab.dragging {
    opacity: 0.55;
  }
  .tab:focus-visible {
    outline-offset: -2px;
  }
  .title {
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .title.untitled {
    font-style: italic;
  }
  .pin {
    display: grid;
    place-items: center;
    opacity: 0.75;
  }
  .end {
    position: relative;
    width: 18px;
    height: 18px;
    display: grid;
    place-items: center;
    border-radius: 3px;
    flex: none;
  }
  .end .dot {
    display: none;
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--f-signal);
  }
  .end .x {
    display: grid;
    place-items: center;
    visibility: hidden;
  }
  .tab:hover .end .x,
  .tab.on .end .x,
  .end:focus-visible .x {
    visibility: visible;
  }
  .end.dirty .dot {
    display: block;
  }
  .end.dirty .x {
    display: none;
  }
  .tab:hover .end.dirty:not(.static) .dot,
  .end.dirty:not(.static):focus-visible .dot {
    display: none;
  }
  .tab:hover .end.dirty:not(.static) .x,
  .end.dirty:not(.static):focus-visible .x {
    display: grid;
    visibility: visible;
  }
  .end:hover {
    background: color-mix(in srgb, currentColor 14%, transparent);
  }
  .drop {
    align-self: stretch;
    width: 2px;
    margin: 6px -2px 0;
    background: var(--f-signal);
    flex: none;
  }
</style>

<script lang="ts" module>
  export interface MenuItem {
    label?: string;
    key?: string;
    run?: () => void;
    disabled?: boolean;
    separator?: boolean;
  }
</script>

<script lang="ts">
  import { onMount } from "svelte";

  let { items, x, y, onClose, label = "Menu" }: { items: MenuItem[]; x: number; y: number; onClose: () => void; label?: string } = $props();

  let el: HTMLDivElement;
  let index = $state(-1);
  let pos = $state({ left: 0, top: 0 });

  const actionable = $derived(items.map((it, i) => ({ it, i })).filter(({ it }) => !it.separator && !it.disabled));

  onMount(() => {
    const r = el.getBoundingClientRect();
    pos = { left: Math.min(x, window.innerWidth - r.width - 4), top: Math.min(y, window.innerHeight - r.height - 4) };
    el.focus();
    const away = (e: PointerEvent) => !el.contains(e.target as Node) && onClose();
    window.addEventListener("pointerdown", away, true);
    window.addEventListener("blur", onClose);
    return () => {
      window.removeEventListener("pointerdown", away, true);
      window.removeEventListener("blur", onClose);
    };
  });

  function choose(it: MenuItem) {
    if (it.disabled || it.separator) return;
    onClose();
    it.run?.();
  }

  function onKey(e: KeyboardEvent) {
    const ids = actionable.map((a) => a.i);
    const at = ids.indexOf(index);
    if (e.key === "Escape") onClose();
    else if (e.key === "ArrowDown") index = ids[(at + 1) % ids.length];
    else if (e.key === "ArrowUp") index = ids[(at - 1 + ids.length) % ids.length];
    else if (e.key === "Enter" && index >= 0) choose(items[index]);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }
</script>

<div
  class="menu"
  role="menu"
  aria-label={label}
  tabindex="-1"
  bind:this={el}
  style:left="{pos.left}px"
  style:top="{pos.top}px"
  onkeydown={onKey}
  data-overlay-open
>
  {#each items as it, i}
    {#if it.separator}
      <div class="sep" role="separator"></div>
    {:else}
      <button
        role="menuitem"
        class:active={i === index}
        disabled={it.disabled}
        onpointerenter={() => (index = i)}
        onclick={() => choose(it)}
      >
        <span>{it.label}</span>
        {#if it.key}<kbd>{it.key}</kbd>{/if}
      </button>
    {/if}
  {/each}
</div>

<style>
  .menu {
    position: fixed;
    z-index: 50;
    min-width: 240px;
    padding: 5px;
    background: var(--f-menu-bg);
    color: var(--f-menu-fg);
    border: 1px solid var(--f-menu-border);
    border-radius: 5px;
    box-shadow: 0 12px 28px var(--f-shadow);
  }
  button {
    display: flex;
    width: 100%;
    align-items: center;
    justify-content: space-between;
    gap: 24px;
    height: 26px;
    padding: 0 10px;
    border-radius: 3px;
    text-align: left;
  }
  button.active {
    background: var(--f-menu-select-bg);
    color: var(--f-menu-select-fg);
  }
  button:disabled {
    opacity: 0.45;
  }
  kbd {
    font: 11px var(--f-mono-font);
    opacity: 0.75;
  }
  .sep {
    height: 1px;
    margin: 4px 6px;
    background: var(--f-menu-border);
  }
</style>

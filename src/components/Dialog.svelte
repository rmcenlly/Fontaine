<script lang="ts">
  import { onMount } from "svelte";
  import { dialog } from "../lib/ui/overlays.svelte";

  const d = $derived(dialog.current!);
  let box: HTMLDivElement;

  onMount(() => {
    box.querySelector<HTMLButtonElement>("button.primary, button")?.focus();
  });

  function onKey(e: KeyboardEvent) {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      d.resolve(d.cancelValue);
    }
    if (e.key === "Tab") {
      const btns = [...box.querySelectorAll<HTMLButtonElement>("button")];
      const i = btns.indexOf(document.activeElement as HTMLButtonElement);
      const next = btns[(i + (e.shiftKey ? -1 : 1) + btns.length) % btns.length];
      next.focus();
      e.preventDefault();
    }
  }
</script>

<div class="scrim" data-overlay-open>
  <!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
  <div class="box" role="alertdialog" aria-modal="true" aria-labelledby="dlg-title" aria-describedby="dlg-msg" bind:this={box} onkeydown={onKey} tabindex="-1">
    <h2 id="dlg-title">{d.title}</h2>
    <p id="dlg-msg">{d.message}</p>
    {#if d.detail}<p class="detail">{d.detail}</p>{/if}
    <div class="buttons">
      {#each d.buttons as b}
        <button class:primary={b.primary} class:danger={b.danger} onclick={() => d.resolve(b.value)}>{b.label}</button>
      {/each}
    </div>
  </div>
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 60;
    display: grid;
    place-items: start center;
    padding-top: 120px;
    background: color-mix(in srgb, var(--f-chrome) 35%, transparent);
  }
  .box {
    width: min(460px, calc(100vw - 40px));
    padding: 18px 18px 14px;
    background: var(--f-overlay-bg);
    color: var(--f-overlay-fg);
    border-top: 3px solid var(--f-label);
    border-radius: 6px;
    box-shadow: 0 18px 40px var(--f-shadow);
  }
  h2 {
    margin: 0 0 8px;
    font-size: 14px;
    font-weight: 600;
  }
  p {
    margin: 0 0 6px;
    line-height: 1.5;
    color: var(--f-side-fg);
    overflow-wrap: anywhere;
  }
  .detail {
    color: var(--f-chrome-dim);
  }
  .buttons {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    margin-top: 16px;
  }
  button {
    height: 26px;
    padding: 0 14px;
    border-radius: 3px;
    border: 1px solid var(--f-chrome-edge);
  }
  button:hover {
    background: var(--f-hover-bg);
  }
  button.primary {
    background: var(--f-status-bg);
    color: var(--f-status-fg);
    border-color: transparent;
    font-weight: 600;
  }
  button.danger {
    color: var(--f-chrome-fg);
    border-color: var(--f-signal);
  }
</style>

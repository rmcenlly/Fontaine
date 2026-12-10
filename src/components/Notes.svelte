<script lang="ts">
  import { dismiss, notes } from "../lib/ui/overlays.svelte";
  import Icon from "../lib/ui/Icon.svelte";
</script>

<div class="notes" role="status" aria-live="polite">
  {#each notes.list as n (n.id)}
    <div class="note" class:error={n.kind === "error"}>
      <span class="msg">{n.message}</span>
      {#if n.action}<button class="act" onclick={() => (n.action!.run(), dismiss(n.id))}>{n.action.label}</button>{/if}
      <button class="x" aria-label="Dismiss" onclick={() => dismiss(n.id)}><Icon name="close" size={13} /></button>
    </div>
  {/each}
</div>

<style>
  .notes {
    position: fixed;
    right: 12px;
    bottom: calc(var(--f-status-h) + 10px);
    z-index: 45;
    display: flex;
    flex-direction: column;
    gap: 6px;
    width: min(380px, calc(100vw - 24px));
  }
  .note {
    display: flex;
    align-items: flex-start;
    gap: 10px;
    padding: 10px 10px 10px 12px;
    background: var(--f-overlay-bg);
    color: var(--f-overlay-fg);
    border-top: 3px solid var(--f-label);
    border-radius: 4px;
    box-shadow: 0 10px 24px var(--f-shadow);
    line-height: 1.45;
  }
  .note.error {
    border-top-color: var(--f-signal);
  }
  .msg {
    flex: 1;
    overflow-wrap: anywhere;
  }
  .act {
    font-weight: 600;
    color: var(--f-label);
  }
  .x {
    display: grid;
    place-items: center;
    width: 18px;
    height: 18px;
    color: var(--f-chrome-dim);
  }
</style>

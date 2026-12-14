<script lang="ts">
  /**
   * The active file's views as always-visible buttons at the right of the tab row: Text, Live,
   * Split and Preview for Markdown; Text, Split and Preview for HTML, plus the browser window that
   * runs the page's scripts. Shown only for files that have a preview.
   */
  import { activeTab } from "../lib/tabs/tabs.svelte";
  import { MD_VIEWS, isHtml, setView, viewOf, viewsFor } from "../lib/markdown/views.svelte";
  import { openLiveHtml } from "../lib/app.svelte";

  const tab = $derived(activeTab());
  const views = $derived(MD_VIEWS.filter((v) => viewsFor(tab).includes(v.id)));
  const current = $derived(viewOf(tab));
</script>

{#if tab && views.length}
  <div class="views">
    <div class="seg" role="radiogroup" aria-label="View">
      {#each views as v (v.id)}
        <button
          role="radio"
          aria-checked={current === v.id}
          class:on={current === v.id}
          title="{v.command}: {v.detail} (Ctrl+Shift+V cycles)"
          onclick={() => setView(tab, v.id)}>{v.label}</button
        >
      {/each}
    </div>
    {#if isHtml(tab)}
      <button class="solo" disabled={!tab.path} title={tab.path ? "Open the saved page in a browser window that runs its scripts" : "Save the file first"} onclick={openLiveHtml}
        >Browser</button
      >
    {/if}
  </div>
{/if}

<style>
  .views {
    display: flex;
    align-items: center;
    gap: 6px;
    padding: 0 8px 0 10px;
    flex: none;
  }
  .seg {
    display: flex;
    padding: 2px;
    gap: 2px;
    border: 1px solid var(--f-chrome-edge);
    border-radius: 5px;
    background: var(--f-chrome-2);
  }
  button {
    height: 22px;
    padding: 0 10px;
    border-radius: 3px;
    color: var(--f-chrome-dim);
    font-size: 12px;
    white-space: nowrap;
  }
  button:hover:not(:disabled) {
    color: var(--f-chrome-fg);
    background: var(--f-hover-bg);
  }
  .seg button.on {
    background: var(--f-tab-active-bg);
    color: var(--f-tab-active-fg);
    font-weight: 600;
  }
  .solo {
    height: 28px;
    border: 1px solid var(--f-chrome-edge);
    border-radius: 5px;
    background: var(--f-chrome-2);
  }
  .solo:disabled {
    opacity: 0.5;
  }
</style>

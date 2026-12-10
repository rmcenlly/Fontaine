<script lang="ts">
  import { activeTab } from "../lib/tabs/tabs.svelte";
  import { encodingLabel, pickEncoding, pickEol, pickIndent, pickLanguage, pickMdView, openAcquire } from "../lib/app.svelte";
  import { isMarkdown, viewLabel, viewOf } from "../lib/markdown/views.svelte";
  import { chordState } from "../lib/commands/registry.svelte";
  import { settings } from "../lib/settings.svelte";
  import { workspace, openFolderDialog } from "../lib/workspace/workspace.svelte";
  import { inquire } from "../lib/workspace/inquire.svelte";
  import Icon from "../lib/ui/Icon.svelte";

  const tab = $derived(activeTab());
  const text = $derived(tab && tab.loaded && !tab.binary && !tab.error ? tab : null);
</script>

<footer class="status" aria-label="Status bar">
  <div class="left">
    {#if workspace.root}
      {#if workspace.branch}
        <span class="cell branch" title="Current branch (read from .git/HEAD)"><Icon name="branch" size={14} stroke={1.8} />{workspace.branch}</span>
      {/if}
      {#if workspace.indexing}
        <span class="cell provisional tabular" aria-live="polite">Indexing {workspace.indexed.toLocaleString()} files…</span>
      {/if}
      {#if inquire.status === "searching"}
        <span class="cell provisional">Inquiring…</span>
      {/if}
    {:else}
      <button class="cell" onclick={openFolderDialog} title="Open a folder (Ctrl+K Ctrl+O)">No folder open</button>
    {/if}
    {#if chordState.pending}
      <span class="cell provisional">{chordState.pending.replace(/\b\w/g, (c) => c.toUpperCase())} was pressed. Waiting for the second key…</span>
    {/if}
    {#if tab?.loading}
      <span class="cell provisional">Opening {tab.title}…</span>
    {/if}
  </div>

  <div class="right">
    {#if text}
      {#if text.large}
        <span class="seg" title="Highlighting and bracket matching are off for files this large">Large file: highlighting off</span>
      {/if}
      {#if text.readonly}
        <span class="seg">Read-only</span>
      {/if}
      <button class="seg tabular" onclick={() => openAcquire(":")} aria-label="Go to line. Line {text.cursorLine}, column {text.cursorCol}">
        Ln {text.cursorLine}, Col {text.cursorCol}{#if text.selectedChars}&nbsp;({text.selectedChars} selected){/if}{#if text.selections > 1}&nbsp;· {text.selections} cursors{/if}
      </button>
      <button class="seg" onclick={pickIndent} aria-label="Indentation: {text.insertSpaces ? 'spaces' : 'tabs'} {text.tabSize}. Change indentation">
        {text.insertSpaces ? "Spaces" : "Tab size"}: {text.tabSize}
      </button>
      <button class="seg" onclick={pickEncoding} aria-label="Encoding: {encodingLabel(text)}. Change encoding" class:warn={text.lossy}>
        {encodingLabel(text)}{#if text.lossy}&nbsp;(lossy){/if}
      </button>
      <button class="seg" onclick={pickEol} aria-label="Line endings: {text.eol.toUpperCase()}{text.mixedEol ? ', mixed' : ''}. Change line endings">
        {text.eol.toUpperCase()}{#if text.mixedEol}&nbsp;(mixed){/if}
      </button>
      <button class="seg" onclick={pickLanguage} aria-label="Language: {text.language}. Change language mode">{text.language}</button>
      {#if isMarkdown(text)}
        <button class="seg" onclick={pickMdView} title="Markdown view (Ctrl+Shift+V cycles)" aria-label="Markdown view: {viewLabel(viewOf(text))}. Change view">{viewLabel(viewOf(text))}</button>
      {/if}
    {/if}
    {#if settings.wordWrap}<span class="seg">Wrap</span>{/if}
  </div>
</footer>

<style>
  .status {
    display: flex;
    justify-content: space-between;
    align-items: stretch;
    height: var(--f-status-h);
    background: var(--f-status-bg);
    color: var(--f-status-fg);
    font-weight: 600;
    flex: none;
    white-space: nowrap;
  }
  .left,
  .right {
    display: flex;
    align-items: stretch;
    min-width: 0;
  }
  .left {
    overflow: hidden;
  }
  .cell,
  .seg {
    display: flex;
    align-items: center;
    padding: 0 12px;
  }
  .seg {
    border-left: 1px solid var(--f-status-divider);
  }
  .branch {
    gap: 5px;
  }
  button.cell:hover,
  button.seg:hover {
    background: color-mix(in srgb, var(--f-status-fg) 10%, transparent);
  }
  button.cell:focus-visible,
  button.seg:focus-visible {
    outline-offset: -2px;
  }
  .provisional {
    font-weight: 400;
    font-style: italic;
    opacity: 0.8;
  }
  .warn {
    text-decoration: underline wavy;
    text-underline-offset: 3px;
  }
</style>

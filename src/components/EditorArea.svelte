<script lang="ts">
  import Editor from "./Editor.svelte";
  import { activeTab, loadTab, saveTab, closeTab } from "../lib/tabs/tabs.svelte";
  import { openFile } from "../lib/ipc/files";
  import { viewOf } from "../lib/markdown/views.svelte";
  import type { Component } from "svelte";
  // The full icon drawing (the title bar uses the heavier small one).
  import markUrl from "../assets/mark-full.svg";

  let { onPainted }: { onPainted?: (tabId: string) => void } = $props();

  const tab = $derived(activeTab());
  const isDiff = $derived(tab?.virtual?.kind === "diff");
  const isSettings = $derived(tab?.virtual?.kind === "settings");
  const showEditor = $derived(!!tab && tab.loaded && !tab.binary && !tab.error && !tab.pdf && !isDiff && !isSettings);
  const view = $derived(viewOf(tab));
  const withPreview = $derived(showEditor && (view === "split" || view === "preview"));

  // The preview (and the code it pulls in) loads the first time a Markdown preview is shown.
  let Preview = $state<Component<{ tab: NonNullable<typeof tab>; split: boolean }> | null>(null);
  let PdfView = $state<Component<{ tab: NonNullable<typeof tab> }> | null>(null);
  let DiffView = $state<Component<{ tab: NonNullable<typeof tab> }> | null>(null);
  let SettingsView = $state<Component | null>(null);
  $effect(() => {
    if (isSettings && !SettingsView) import("./SettingsView.svelte").then((m) => (SettingsView = m.default));
  });
  $effect(() => {
    if (tab?.pdf && !PdfView) import("./PdfView.svelte").then((m) => (PdfView = m.default));
  });
  $effect(() => {
    if (isDiff && !DiffView) import("./DiffView.svelte").then((m) => (DiffView = m.default));
  });
  $effect(() => {
    if (withPreview && !Preview) import("./Preview.svelte").then((m) => (Preview = m.default));
  });

  async function openBinaryAsText() {
    if (!tab?.path) return;
    // Read-only peek: decode as Windows-1252 so every byte maps to a character.
    await openFile(tab.path, { encoding: "windows-1252" });
    await loadTab(tab.id, { encoding: "windows-1252" });
    tab.readonly = true;
  }
</script>

<section class="area" aria-label="Editor">
  {#if tab && tab.conflict !== "none" && showEditor}
    <div class="banner" role="status">
      {#if tab.conflict === "changed"}
        <span><strong>{tab.title}</strong> changed on disk while you had unsaved edits.</span>
        <button class="btn" onclick={() => loadTab(tab.id, { keepView: true })}>Reload theirs</button>
        <button class="btn primary" onclick={() => saveTab(tab.id)}>Keep mine and save</button>
      {:else}
        <span><strong>{tab.title}</strong> was deleted or moved on disk. Save to write it back.</span>
        <button class="btn primary" onclick={() => saveTab(tab.id)}>Save</button>
        <button class="btn" onclick={() => closeTab(tab.id)}>Close</button>
      {/if}
    </div>
  {/if}

  <div class="surface" class:hidden={!showEditor} class:split={withPreview && view === "split"} class:preview-only={withPreview && view === "preview"}>
    <div class="pane edit"><Editor {onPainted} /></div>
    {#if withPreview && tab && Preview}
      <div class="pane view"><Preview {tab} split={view === "split"} /></div>
    {/if}
  </div>

  {#if tab?.pdf && PdfView}
    {#key tab.id}<PdfView {tab} />{/key}
  {/if}

  {#if tab && isDiff && DiffView}
    {#key tab.id + (tab.virtual?.kind === "diff" ? tab.virtual.mode : "")}<DiffView {tab} />{/key}
  {/if}

  {#if isSettings && SettingsView}<SettingsView />{/if}

  {#if !tab}
    <div class="empty home">
      <img class="mark" src={markUrl} width="144" height="144" alt="" draggable="false" />
      <p class="lead">Nothing open.</p>
      <dl>
        <div><dt>New text file</dt><dd>Ctrl+N</dd></div>
        <div><dt>Open file</dt><dd>Ctrl+O</dd></div>
        <div><dt>Acquire a recent file</dt><dd>Ctrl+P</dd></div>
        <div><dt>All commands</dt><dd>Ctrl+Shift+P</dd></div>
      </dl>
    </div>
  {:else if tab.loading && !tab.loaded}
    <div class="empty"><p class="provisional">Opening {tab.title}…</p></div>
  {:else if tab.binary}
    <div class="empty">
      <p class="lead">{tab.title} is a binary file.</p>
      <p>Fontaine edits text. Opening this as text would show raw bytes and could corrupt it if saved.</p>
      <div class="row"><button class="btn" onclick={openBinaryAsText}>Open anyway, read-only</button><button class="btn" onclick={() => closeTab(tab.id)}>Close</button></div>
    </div>
  {:else if tab.error}
    <div class="empty">
      <p class="lead">Couldn't open {tab.title}.</p>
      <p>{tab.error}</p>
      <div class="row"><button class="btn" onclick={() => loadTab(tab.id)}>Try again</button><button class="btn" onclick={() => closeTab(tab.id)}>Close</button></div>
    </div>
  {/if}
</section>

<style>
  .area {
    position: relative;
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    background: var(--f-paper);
    color: var(--f-text);
  }
  .surface {
    position: relative;
    flex: 1;
    min-height: 0;
  }
  .surface {
    display: flex;
  }
  .pane {
    position: relative;
    flex: 1 1 0;
    min-width: 0;
  }
  .split .view {
    border-left: 1px solid var(--f-chrome-edge);
  }
  .preview-only .edit {
    display: none;
  }
  .surface.hidden {
    visibility: hidden;
    position: absolute;
    inset: 0;
  }
  .banner {
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 6px 12px;
    background: var(--f-chrome-2);
    color: var(--f-chrome-fg);
    border-bottom: 1px solid var(--f-chrome-edge);
  }
  .banner span {
    flex: 1;
  }
  .empty {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    justify-content: center;
    padding: 0 12%;
    gap: 8px;
    color: var(--f-secondary);
    font-size: 13px;
  }
  .lead {
    color: var(--f-text);
    font-size: 15px;
    margin: 0 0 8px;
  }
  .empty p {
    margin: 0;
    max-width: 60ch;
  }
  /* Nothing open: one centred column, the mark leading, sat a little above true centre. */
  .home {
    align-items: center;
    padding: 0 24px 6vh;
    gap: 0;
  }
  .home .mark {
    display: block;
    width: 144px;
    height: 144px;
    margin-bottom: 18px;
    user-select: none;
  }
  .home .lead {
    margin: 0 0 22px;
    font-size: 16px;
    letter-spacing: 0.01em;
  }
  .home dl {
    width: 280px;
    max-width: 100%;
    gap: 8px;
  }
  .home dl div {
    align-items: baseline;
  }
  .home dd {
    color: var(--f-secondary);
  }
  .provisional {
    font-style: italic;
  }
  dl {
    display: grid;
    gap: 6px;
    margin: 0;
    max-width: 320px;
  }
  dl div {
    display: flex;
    justify-content: space-between;
    gap: 24px;
  }
  dt {
    color: var(--f-text);
  }
  dd {
    margin: 0;
    font-family: var(--f-mono-font);
    font-size: 11.5px;
  }
  .row {
    display: flex;
    gap: 8px;
    margin-top: 10px;
  }
  .btn {
    height: 26px;
    padding: 0 12px;
    border-radius: 3px;
    border: 1px solid var(--f-chrome-edge);
    color: inherit;
  }
  .empty .btn {
    border-color: var(--f-card-edge);
    color: var(--f-text);
  }
  .btn:hover {
    background: var(--f-hover-bg);
  }
  .empty .btn:hover {
    background: var(--f-current-line);
  }
  .btn.primary {
    background: var(--f-status-bg);
    color: var(--f-status-fg);
    border-color: transparent;
    font-weight: 600;
  }
</style>

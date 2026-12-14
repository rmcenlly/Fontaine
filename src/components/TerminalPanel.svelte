<script lang="ts">
  /**
   * The terminal panel under the editor (Ctrl+J). Loaded the first time it opens, then kept
   * mounted while hidden so shells keep running. A steel header with a brass label and card tabs
   * that join the terminal's paper, as editor tabs join the page.
   */
  import Icon from "../lib/ui/Icon.svelte";
  import { settings, updateSettings } from "../lib/settings.svelte";
  import { themeState } from "../lib/theme/runtime.svelte";
  import { schedulePersist } from "../lib/app.svelte";
  import { attach, restyle } from "../lib/terminal/xterm";
  import {
    MIN_H,
    activateTerminal,
    clampHeight,
    closeTerminal,
    hideTerminal,
    newTerminal,
    newTerminalWithShell,
    terminals,
  } from "../lib/terminal/terminals.svelte";

  const height = $derived(clampHeight(settings.terminalHeight));

  $effect(() => {
    void themeState.version;
    void settings.editorFontFamily;
    void settings.terminalFontFamily;
    void settings.density;
    void settings.editorFontSize;
    void settings.terminalFontSize;
    void settings.terminalScrollback;
    // After App.svelte's effect has written --f-code-size, which codeSize() reads.
    queueMicrotask(restyle);
  });

  function tabKey(e: KeyboardEvent) {
    const i = terminals.tabs.findIndex((t) => t.key === terminals.active);
    const n = terminals.tabs.length;
    const to = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: n - 1 }[e.key];
    if (to === undefined || !n) return;
    e.preventDefault();
    const t = terminals.tabs[(to + n) % n];
    activateTerminal(t.key);
    document.getElementById(`term-tab-${t.key}`)?.focus();
  }

  function resizeKey(e: KeyboardEvent) {
    const step = e.shiftKey ? 48 : 16;
    const h = height;
    const next = { ArrowUp: h + step, ArrowDown: h - step, Home: clampHeight(Infinity), End: MIN_H }[e.key];
    if (next === undefined) return;
    e.preventDefault();
    updateSettings({ terminalHeight: clampHeight(next) });
  }

  function startResize(e: PointerEvent) {
    const startY = e.clientY;
    const startH = height;
    const target = e.currentTarget as HTMLElement;
    target.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => updateSettings({ terminalHeight: clampHeight(startH - (ev.clientY - startY)) });
    target.addEventListener("pointermove", move);
    target.addEventListener(
      "pointerup",
      () => {
        target.removeEventListener("pointermove", move);
        schedulePersist();
      },
      { once: true },
    );
  }
</script>

<section class="terminal-panel" class:hidden={!terminals.visible} style:height="{height}px" aria-label="Terminal">
  <!-- A window splitter: drag it, or focus it and use the arrow keys (Shift for bigger steps).
       A focusable separator is interactive in ARIA; the lint treats every separator as static. -->
  <!-- svelte-ignore a11y_no_noninteractive_tabindex, a11y_no_noninteractive_element_interactions -->
  <div
    class="resize"
    role="separator"
    aria-orientation="horizontal"
    aria-label="Resize terminal"
    aria-valuemin={MIN_H}
    aria-valuemax={clampHeight(Infinity)}
    aria-valuenow={height}
    tabindex="0"
    title="Drag to resize"
    onpointerdown={startResize}
    onkeydown={resizeKey}
  ></div>

  <div class="bar">
    <h2 class="label">Terminal</h2>
    <div class="tabs" role="tablist" aria-label="Terminals" tabindex="-1" onkeydown={tabKey}>
      {#each terminals.tabs as t (t.key)}
        <button
          id="term-tab-{t.key}"
          class="tab"
          class:on={t.key === terminals.active}
          class:ended={t.exit !== undefined}
          role="tab"
          aria-selected={t.key === terminals.active}
          aria-controls="term-host-{t.key}"
          tabindex={t.key === terminals.active ? 0 : -1}
          title={t.exit === undefined ? t.title : `${t.title} (ended)`}
          onclick={() => activateTerminal(t.key)}
          onauxclick={(e) => e.button === 1 && closeTerminal(t.key)}
        >
          <Icon name="terminal" size={13} />
          <span class="name">{t.title}</span>
        </button>
      {/each}
    </div>
    <div class="acts">
      <button class="act" title="New terminal (Ctrl+Shift+`)" aria-label="New terminal" onclick={() => newTerminal()}><Icon name="plus" size={15} /></button>
      <button class="act" title="New terminal with shell…" aria-label="New terminal with shell" onclick={newTerminalWithShell}><Icon name="chevronDown" size={15} /></button>
      <button class="act" title="Close terminal" aria-label="Close terminal" disabled={!terminals.tabs.length} onclick={() => closeTerminal()}><Icon name="trash" size={15} /></button>
      <button class="act" title="Hide panel (Ctrl+J)" aria-label="Hide panel" onclick={hideTerminal}><Icon name="close" size={15} /></button>
    </div>
  </div>

  <div class="body">
    {#each terminals.tabs as t (t.key)}
      <div id="term-host-{t.key}" class="host" class:on={t.key === terminals.active} role="tabpanel" aria-labelledby="term-tab-{t.key}" use:attach={t.key}></div>
    {/each}
  </div>
</section>

<style>
  .terminal-panel {
    position: relative;
    display: flex;
    flex-direction: column;
    flex: none;
    min-height: 0;
    background: var(--f-paper);
    border-top: 1px solid var(--f-chrome-edge);
  }
  .hidden {
    display: none;
  }
  .resize {
    position: absolute;
    top: -4px;
    left: 0;
    width: 100%;
    height: 6px;
    cursor: row-resize;
    z-index: 2;
  }
  .resize:focus-visible {
    outline: none;
    background: linear-gradient(to bottom, transparent 2px, var(--f-focus) 2px 4px, transparent 4px);
  }

  .bar {
    display: flex;
    align-items: flex-end;
    gap: 10px;
    height: 30px;
    padding: 0 8px 0 14px;
    background: var(--f-tabs-ground);
    flex: none;
    --f-focus: var(--f-focus-chrome);
  }
  .bar .label {
    margin: 0;
    align-self: center;
    color: var(--f-label);
  }
  .tabs {
    display: flex;
    gap: 2px;
    flex: 1;
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
    align-self: stretch;
    align-items: flex-end;
    outline: none;
  }
  .tab {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    max-width: 200px;
    padding: 0 12px;
    border-radius: 3px 3px 0 0;
    background: var(--f-tab-bg);
    color: var(--f-tab-fg);
    font-size: 12px;
    white-space: nowrap;
  }
  .tab:hover {
    color: var(--f-tab-active-fg);
  }
  .tab.on {
    height: 27px;
    background: var(--f-paper);
    color: var(--f-text);
    font-weight: 600;
  }
  .tab.ended .name {
    font-style: italic;
    opacity: 0.75;
  }
  .tab:focus-visible {
    outline: 2px solid var(--f-focus);
    outline-offset: -2px;
  }
  .tab.on:focus-visible {
    outline-color: var(--f-focus-select, var(--f-focus));
  }
  .name {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .acts {
    display: flex;
    gap: 1px;
    align-self: center;
    opacity: 0;
  }
  .terminal-panel:hover .acts,
  .acts:focus-within {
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
  .act:hover:not(:disabled) {
    color: var(--f-chrome-fg);
    background: var(--f-hover-bg);
  }
  .act:disabled {
    opacity: 0.4;
  }
  .act:focus-visible {
    outline: 2px solid var(--f-focus);
    outline-offset: -2px;
  }

  .body {
    position: relative;
    flex: 1;
    min-height: 0;
    /* Never draw past the panel, even for a frame while the grid refits. */
    overflow: hidden;
  }
  .host {
    display: none;
    position: absolute;
    inset: 0;
    padding: 6px 4px 2px 14px;
  }
  .host.on {
    display: block;
  }
  .host :global(.term-box) {
    height: 100%;
  }
  /* xterm's own surfaces, from the palette. */
  .host :global(.xterm) {
    height: 100%;
  }
  /* xterm's stylesheet paints the viewport black; the space under the last whole row must show the
     terminal's background (set on the host) instead. */
  .host :global(.xterm-viewport) {
    background-color: transparent !important;
  }
  .host :global(.xterm:focus),
  .host :global(.xterm-helper-textarea:focus) {
    outline: none;
  }
</style>

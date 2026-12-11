<script lang="ts">
  import { onMount, tick } from "svelte";
  import Icon from "../lib/ui/Icon.svelte";
  import { workspace, openFolderDialog } from "../lib/workspace/workspace.svelte";
  import {
    absOf,
    collapseAllResults,
    dismissFile,
    dismissMatch,
    inquire,
    isHitSkipped,
    replace,
    results,
    runSearch,
    scheduleSearch,
    toggleCollapsed,
    type FileResult,
  } from "../lib/workspace/inquire.svelte";
  import { openPath } from "../lib/tabs/tabs.svelte";
  import { selectInLine } from "../lib/app.svelte";

  let searchInput = $state<HTMLInputElement>();

  $effect(() => {
    if (inquire.focusTick) tick().then(() => searchInput?.select());
  });

  /* ---- Flattened rows for virtualisation ---- */
  type Row = { kind: "file"; key: string; r: FileResult } | { kind: "hit"; key: string; r: FileResult; i: number };
  const rows = $derived.by((): Row[] => {
    void inquire.version;
    const out: Row[] = [];
    for (const r of results) {
      out.push({ kind: "file", key: r.path, r });
      if (r.collapsed) continue;
      r.hits.forEach((_, i) => {
        if (!isHitSkipped(r, i)) out.push({ kind: "hit", key: `${r.path}\u0000${i}`, r, i });
      });
    }
    return out;
  });

  let scroller = $state<HTMLDivElement>();
  let rowH = $state(22);
  let viewH = $state(300);
  let scrollTop = $state(0);
  const first = $derived(Math.max(0, Math.floor(scrollTop / rowH) - 10));
  const last = $derived(Math.min(rows.length, Math.ceil((scrollTop + viewH) / rowH) + 10));
  const selIndex = $derived(rows.findIndex((x) => x.key === inquire.selected));

  onMount(() => {
    const measure = () => {
      if (!scroller) return;
      rowH = parseFloat(getComputedStyle(scroller).getPropertyValue("--f-row")) || 22;
      viewH = scroller.clientHeight;
    };
    measure();
    const ro = new ResizeObserver(measure);
    if (scroller) ro.observe(scroller);
    return () => ro.disconnect();
  });

  /* ---- Replace preview (display only; Rust does the real replacement) ---- */
  function replacementFor(matched: string): string {
    if (!inquire.regex) return inquire.replacement;
    try {
      const re = new RegExp(inquire.pattern, inquire.matchCase ? "u" : "iu");
      return matched.replace(re, inquire.replacement.replace(/\$\{(\w+)\}/g, "$<$1>"));
    } catch {
      return inquire.replacement;
    }
  }

  /** Long lines start a little before the first match (with an ellipsis), as VS Code does. */
  function segments(full: string, fullRanges: [number, number][]) {
    const LEAD = 14;
    const cut = fullRanges.length && fullRanges[0][0] > LEAD + 12 ? fullRanges[0][0] - LEAD : 0;
    const preview = cut ? "…" + full.slice(cut).trimStart() : full;
    const shift = cut ? full.slice(cut).length - full.slice(cut).trimStart().length + cut - 1 : 0;
    const ranges = fullRanges.map(([s, e]) => [s - shift, e - shift] as [number, number]).filter(([s]) => s >= 0);
    const out: { t: string; m: boolean }[] = [];
    let at = 0;
    for (const [s, e] of ranges) {
      if (s > at) out.push({ t: preview.slice(at, s), m: false });
      if (e > s) out.push({ t: preview.slice(s, e), m: true });
      at = Math.max(at, e);
    }
    if (at < preview.length) out.push({ t: preview.slice(at), m: false });
    return out;
  }

  const fileName = (p: string) => p.slice(p.lastIndexOf("/") + 1);
  const fileDir = (p: string) => (p.includes("/") ? p.slice(0, p.lastIndexOf("/")).replace(/\//g, "\\") : "");

  async function openHit(r: FileResult, i: number, focus: boolean) {
    inquire.selected = `${r.path}\u0000${i}`;
    const h = r.hits[i];
    const [s, e] = h.ranges[0] ?? [0, 0];
    await openPath(absOf(r.path));
    selectInLine(h.line, h.col, h.col + (e - s), focus);
  }

  function scrollToSelected() {
    const i = rows.findIndex((x) => x.key === inquire.selected);
    if (i < 0 || !scroller) return;
    const top = i * rowH;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (top + rowH > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + rowH - scroller.clientHeight;
  }

  function onListKey(e: KeyboardEvent) {
    const row = rows[selIndex];
    const go = (i: number) => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (!next) return;
      inquire.selected = next.key;
      scrollToSelected();
      if (next.kind === "hit") openHit(next.r, next.i, false);
    };
    if (e.key === "ArrowDown") go(selIndex + 1);
    else if (e.key === "ArrowUp") go(selIndex - 1);
    else if (e.key === "Enter" && row?.kind === "hit") openHit(row.r, row.i, true);
    else if ((e.key === "Enter" || e.key === " ") && row?.kind === "file") toggleCollapsed(row.r.path);
    else if (e.key === "ArrowLeft" && row) {
      if (row.kind === "file" && !row.r.collapsed) toggleCollapsed(row.r.path);
      else {
        inquire.selected = row.r.path;
        scrollToSelected();
      }
    } else if (e.key === "ArrowRight" && row?.kind === "file" && row.r.collapsed) toggleCollapsed(row.r.path);
    else if (e.key === "Delete" && row) row.kind === "file" ? dismissFile(row.r.path) : dismissMatch(row.r.path, row.i);
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  function onSearchKey(e: KeyboardEvent) {
    const alt = e.altKey && !e.ctrlKey ? ({ c: "matchCase", w: "wholeWord", r: "regex" } as const)[e.key.toLowerCase() as "c" | "w" | "r"] : undefined;
    if (alt) {
      e.preventDefault();
      toggle(alt);
    } else if (e.key === "Enter") {
      e.preventDefault();
      runSearch();
    } else if (e.key === "ArrowDown" && rows.length) {
      e.preventDefault();
      inquire.selected = rows[0].key;
      scroller?.focus();
    }
  }

  function toggle(key: "regex" | "matchCase" | "wholeWord") {
    inquire[key] = !inquire[key];
    runSearch();
  }

  const summary = $derived.by(() => {
    void inquire.version;
    if (inquire.status === "error") return "";
    if (inquire.status === "idle") return "";
    const m = inquire.matchCount.toLocaleString();
    const f = inquire.fileCount.toLocaleString();
    const base = `${m} ${inquire.matchCount === 1 ? "result" : "results"} in ${f} ${inquire.fileCount === 1 ? "file" : "files"}`;
    if (inquire.status === "searching") return inquire.matchCount ? `${base} so far…` : "Searching…";
    if (!inquire.matchCount) return "No results. Check the toggles and the include and exclude globs.";
    return `${base}${inquire.limitHit ? " (stopped at the limit; narrow the search)" : ""}`;
  });
</script>

<div class="inquire">
  {#if !workspace.root}
    <div class="hint">
      <p>Open folder (<kbd>Ctrl+K Ctrl+O</kbd>) to search it.</p>
      <p>In the current file, use <kbd>Ctrl+F</kbd> and <kbd>Ctrl+H</kbd>.</p>
      <button class="btn" onclick={openFolderDialog}>Open folder…</button>
    </div>
  {:else}
    <div class="form">
      <div class="line">
        <button
          class="ghost twist"
          aria-label={inquire.showReplace ? "Hide replace" : "Show replace"}
          aria-expanded={inquire.showReplace}
          onclick={() => (inquire.showReplace = !inquire.showReplace)}
        >
          <Icon name={inquire.showReplace ? "chevronDown" : "chevronRight"} size={14} />
        </button>
        <div class="field">
          <input
            bind:this={searchInput}
            bind:value={inquire.pattern}
            oninput={() => scheduleSearch()}
            onkeydown={onSearchKey}
            placeholder="Inquire"
            aria-label="Search the workspace"
            aria-invalid={inquire.status === "error"}
            spellcheck="false"
          />
          <div class="opts">
            <button class="opt" class:on={inquire.matchCase} aria-pressed={inquire.matchCase} title="Match case (Alt+C)" onclick={() => toggle("matchCase")}><Icon name="matchCase" size={15} /></button>
            <button class="opt" class:on={inquire.wholeWord} aria-pressed={inquire.wholeWord} title="Whole word (Alt+W)" onclick={() => toggle("wholeWord")}><Icon name="wholeWord" size={15} /></button>
            <button class="opt" class:on={inquire.regex} aria-pressed={inquire.regex} title="Regular expression (Alt+R)" onclick={() => toggle("regex")}><Icon name="regex" size={15} /></button>
          </div>
        </div>
      </div>
      {#if inquire.showReplace}
        <div class="line">
          <span class="twist" aria-hidden="true"></span>
          <div class="field">
            <input
              bind:value={inquire.replacement}
              onkeydown={(e) => e.key === "Enter" && (e.ctrlKey || e.altKey) && replace()}
              placeholder={inquire.regex ? "Replace ($1 for groups)" : "Replace"}
              aria-label="Replace with"
              spellcheck="false"
            />
            <div class="opts">
              <button class="opt" title="Replace all (Ctrl+Alt+Enter)" aria-label="Replace all" disabled={!inquire.matchCount} onclick={() => replace()}><Icon name="replaceAll" size={15} /></button>
            </div>
          </div>
        </div>
      {/if}
      <div class="line">
        <span class="twist" aria-hidden="true"></span>
        <button class="ghost more" aria-expanded={inquire.showGlobs} onclick={() => (inquire.showGlobs = !inquire.showGlobs)}>
          <Icon name="more" size={14} />
          <span>{inquire.showGlobs ? "Hide filters" : inquire.include || inquire.exclude ? "Filters on" : "Filters"}</span>
        </button>
      </div>
      {#if inquire.showGlobs}
        <label class="glob">
          <span>Files to include</span>
          <input bind:value={inquire.include} oninput={() => scheduleSearch(300)} placeholder="e.g. src, *.ts" spellcheck="false" />
        </label>
        <label class="glob">
          <span>Files to exclude</span>
          <input bind:value={inquire.exclude} oninput={() => scheduleSearch(300)} placeholder="e.g. dist, *.min.js" spellcheck="false" />
        </label>
      {/if}
    </div>

    <div class="summary" aria-live="polite">
      {#if inquire.status === "error"}
        <span class="err">{inquire.error}</span>
      {:else}
        <span>{summary}</span>
        {#if results.length}
          <button class="ghost icon" title="Collapse or expand all" aria-label="Collapse or expand all results" onclick={collapseAllResults}><Icon name="collapseAll" size={14} /></button>
        {/if}
      {/if}
    </div>

    <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
    <div
      class="results"
      bind:this={scroller}
      role="tree"
      aria-label="Inquire results"
      tabindex="0"
      aria-activedescendant={selIndex >= first && selIndex < last ? `ir-${selIndex}` : undefined}
      onscroll={() => scroller && (scrollTop = scroller.scrollTop)}
      onkeydown={onListKey}
    >
      <div class="spacer" style:height="{rows.length * rowH}px">
        {#each rows.slice(first, last) as row, k (row.key)}
          {@const i = first + k}
          {#if row.kind === "file"}
            <!-- svelte-ignore a11y_click_events_have_key_events (the tree container handles keys) -->
            <div
              class="row file"
              class:on={inquire.selected === row.key}
              id="ir-{i}"
              role="treeitem"
              aria-level={1}
              aria-selected={inquire.selected === row.key}
              aria-expanded={!row.r.collapsed}
              tabindex="-1"
              style:top="{i * rowH}px"
              title={row.r.path.replace(/\//g, "\\")}
              onclick={() => {
                inquire.selected = row.key;
                toggleCollapsed(row.r.path);
              }}
            >
              <span class="chev" aria-hidden="true"><Icon name={row.r.collapsed ? "chevronRight" : "chevronDown"} size={14} /></span>
              <span class="fname">{fileName(row.r.path)}</span>
              <span class="fdir">{fileDir(row.r.path)}</span>
              <span class="count tabular">{(row.r.matches - row.r.skipped.size).toLocaleString()}</span>
              <span class="acts">
                {#if inquire.showReplace}
                  <button class="act" title="Replace in this file" aria-label="Replace in {fileName(row.r.path)}" onclick={(e) => { e.stopPropagation(); replace({ path: row.r.path }); }}><Icon name="replaceAll" size={13} /></button>
                {/if}
                <button class="act" title="Dismiss" aria-label="Dismiss {fileName(row.r.path)}" onclick={(e) => { e.stopPropagation(); dismissFile(row.r.path); }}><Icon name="close" size={13} /></button>
              </span>
            </div>
          {:else}
            {@const h = row.r.hits[row.i]}
            <!-- svelte-ignore a11y_click_events_have_key_events (the tree container handles keys) -->
            <div
              class="row hit"
              class:on={inquire.selected === row.key}
              id="ir-{i}"
              role="treeitem"
              aria-level={2}
              aria-selected={inquire.selected === row.key}
              tabindex="-1"
              style:top="{i * rowH}px"
              onclick={() => openHit(row.r, row.i, false)}
              ondblclick={() => openHit(row.r, row.i, true)}
            >
              <span class="ln mono tabular">{h.line}</span>
              <span class="text">
                {#each segments(h.preview, h.ranges) as s}{#if s.m}{#if inquire.showReplace}<del>{s.t}</del><ins>{replacementFor(s.t)}</ins>{:else}<mark>{s.t}</mark>{/if}{:else}{s.t}{/if}{/each}
              </span>
              <span class="acts">
                {#if inquire.showReplace}
                  <button class="act" title="Replace this line's matches" aria-label="Replace on line {h.line}" onclick={(e) => { e.stopPropagation(); replace({ path: row.r.path, hitIndex: row.i }); }}><Icon name="replaceAll" size={13} /></button>
                {/if}
                <button class="act" title="Dismiss" aria-label="Dismiss line {h.line}" onclick={(e) => { e.stopPropagation(); dismissMatch(row.r.path, row.i); }}><Icon name="close" size={13} /></button>
              </span>
            </div>
          {/if}
        {/each}
      </div>
    </div>
  {/if}
</div>

<style>
  .inquire {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
  }
  .form {
    display: flex;
    flex-direction: column;
    gap: 4px;
    padding: 0 12px 6px 6px;
  }
  .line {
    display: flex;
    align-items: center;
    gap: 2px;
  }
  .twist {
    width: 20px;
    height: 26px;
    flex: none;
    display: grid;
    place-items: center;
  }
  .field {
    position: relative;
    flex: 1;
    min-width: 0;
    display: flex;
    align-items: center;
    height: 26px;
    background: var(--f-input-bg, var(--f-paper));
    color: var(--f-input-fg, var(--f-text));
    border: 1px solid var(--f-input-border, transparent);
    border-radius: 3px;
  }
  .field:focus-within {
    border-color: var(--f-focus);
  }
  .field input {
    flex: 1;
    min-width: 0;
    height: 100%;
    padding: 0 6px;
    border: 0;
    background: transparent;
    color: inherit;
    outline: none;
  }
  .field input[aria-invalid="true"] {
    color: var(--f-signal-text);
  }
  input::placeholder {
    color: var(--f-placeholder, var(--f-secondary));
  }
  .opts {
    display: flex;
    gap: 1px;
    padding-right: 2px;
  }
  .opt {
    width: 22px;
    height: 20px;
    display: grid;
    place-items: center;
    border-radius: 3px;
    border: 1px solid transparent;
    color: inherit;
    opacity: 0.75;
  }
  .opt:hover:not(:disabled) {
    opacity: 1;
    background: color-mix(in srgb, currentColor 12%, transparent);
  }
  /* On is a card lifted out of the chrome; blue stays reserved for focus. */
  .opt.on {
    opacity: 1;
    border-color: transparent;
    background: var(--f-tab-bg);
    color: var(--f-text);
  }
  .opt:disabled {
    opacity: 0.35;
  }
  .ghost {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    border-radius: 3px;
    color: var(--f-chrome-dim);
  }
  .ghost:hover {
    color: var(--f-side-fg);
    background: var(--f-hover-bg);
  }
  .more {
    height: 20px;
    padding: 0 6px 0 2px;
    font-size: 12px;
  }
  .glob {
    display: flex;
    flex-direction: column;
    gap: 2px;
    padding-left: 22px;
    font-size: 12px;
    color: var(--f-chrome-dim);
  }
  .glob input {
    height: 24px;
    padding: 0 6px;
    background: var(--f-input-bg, var(--f-paper));
    color: var(--f-input-fg, var(--f-text));
    border: 1px solid var(--f-input-border, transparent);
    border-radius: 3px;
    outline: none;
    font-size: 13px;
  }
  .glob input:focus {
    border-color: var(--f-focus);
  }
  .summary {
    display: flex;
    align-items: center;
    gap: 6px;
    min-height: 22px;
    padding: 0 12px 4px 28px;
    color: var(--f-chrome-dim);
    font-size: 12px;
  }
  .summary span {
    flex: 1;
  }
  .err {
    color: var(--f-side-fg);
  }
  .err::before {
    content: "";
    display: inline-block;
    width: 6px;
    height: 6px;
    margin-right: 6px;
    border-radius: 50%;
    background: var(--f-signal);
    vertical-align: middle;
  }
  .icon {
    width: 20px;
    height: 20px;
    justify-content: center;
  }
  .results {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: auto;
    outline: none;
  }
  .results:focus-visible {
    box-shadow: inset 0 0 0 1px var(--f-focus);
  }
  .spacer {
    position: relative;
  }
  .row {
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    gap: 6px;
    height: var(--f-row);
    padding: 0 8px 0 10px;
    white-space: nowrap;
    cursor: default;
  }
  .row:hover {
    background: var(--f-hover-bg);
  }
  .row.on {
    background: var(--f-select-bg);
    color: var(--f-select-fg);
  }
  .row.on .fdir,
  .row.on .ln {
    color: color-mix(in srgb, var(--f-select-fg) 70%, var(--f-select-bg));
  }
  .results:focus-within .row.on {
    box-shadow: inset 0 0 0 1px var(--f-focus-select);
  }
  .chev {
    display: grid;
    place-items: center;
    width: 16px;
    flex: none;
  }
  .fname {
    font-weight: 600;
    flex: none;
    max-width: 60%;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .fdir {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    font-size: 11px;
    color: var(--f-chrome-dim);
  }
  /* Match count: a mono data column, like the tree's. */
  .count {
    min-width: 18px;
    padding-right: 4px;
    color: var(--f-chrome-dim);
    font-family: var(--f-mono-font);
    font-size: 11px;
    font-variant-numeric: tabular-nums;
    text-align: right;
  }
  .hit {
    padding-left: 32px;
  }
  .ln {
    flex: none;
    min-width: 28px;
    text-align: right;
    font-size: 11px;
    color: var(--f-chrome-dim);
  }
  .text {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  mark {
    background: var(--f-find-match-other);
    color: inherit;
    border-radius: 2px;
  }
  del {
    background: color-mix(in srgb, var(--f-signal) 30%, transparent);
    color: inherit;
  }
  ins {
    text-decoration: none;
    background: color-mix(in srgb, var(--f-label) 38%, transparent);
    border-radius: 2px;
  }
  .acts {
    display: none;
    gap: 2px;
  }
  .row:hover .acts,
  .row.on .acts {
    display: flex;
  }
  .row:hover .count,
  .row.on .count {
    display: none;
  }
  .act {
    width: 20px;
    height: 18px;
    display: grid;
    place-items: center;
    border-radius: 3px;
    color: inherit;
  }
  .act:hover {
    background: color-mix(in srgb, currentColor 14%, transparent);
  }
  .hint {
    padding: 4px 14px;
    line-height: 1.5;
    color: var(--f-chrome-dim);
  }
  .hint p {
    margin: 0 0 6px;
  }
  .hint p:first-child {
    color: var(--f-side-fg);
  }
  kbd {
    font: 11px var(--f-mono-font);
    color: var(--f-side-fg);
  }
  .btn {
    margin-top: 6px;
    height: 26px;
    padding: 0 12px;
    border-radius: 3px;
    background: var(--f-status-bg);
    color: var(--f-status-fg);
    font-weight: 600;
  }
</style>

<script lang="ts">
  import { onMount, tick } from "svelte";
  import { closeQuickPick, fuzzy, type PickItem, type QuickPickOptions } from "../lib/ui/overlays.svelte";

  let { opts }: { opts: QuickPickOptions } = $props();

  // svelte-ignore state_referenced_locally
  let query = $state(opts.initialQuery ?? "");
  // svelte-ignore state_referenced_locally
  let index = $state(opts.initialIndex ?? 0);
  let input: HTMLInputElement;
  let list: HTMLDivElement;
  const MAX = 200;

  interface Row {
    item: PickItem;
    hits: number[];
  }

  // Remote results for the latest query (stale ones are dropped by sequence number).
  let remote = $state.raw<{ query: string; items: PickItem[]; total: number; matched: number; partial?: boolean } | null>(null);
  let seq = 0;
  $effect(() => {
    const q = query;
    if (!opts.search) return;
    const my = ++seq;
    opts.search(q).then((r) => {
      if (my !== seq) return;
      remote = r ? { query: q, ...r } : null;
      tick().then(() => window.dispatchEvent(new CustomEvent("fontaine:quickpick-rendered", { detail: q })));
    });
  });

  function localRows(): Row[] {
    const source = typeof opts.items === "function" ? opts.items(query) : opts.items;
    const q = query.startsWith(":") ? "" : query.trim();
    if (!q) return source.slice(0, MAX).map((item) => ({ item, hits: [] }));
    const scored: (Row & { score: number })[] = [];
    for (const item of source) {
      const m = fuzzy(q, item.label);
      if (m) scored.push({ item, hits: m.hits, score: m.score + 10 });
      else if (item.keywords || item.detail) {
        const k = fuzzy(q, `${item.keywords ?? ""} ${item.detail ?? ""}`);
        if (k) scored.push({ item, hits: [], score: k.score });
      }
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, MAX);
  }

  const rows: Row[] = $derived.by(() => {
    // Keep showing the previous remote results until the new ones land, so typing doesn't flicker.
    if (opts.search && remote && query.trim() && !query.startsWith(":")) return remote.items.map((item) => ({ item, hits: item.labelHits ?? [] }));
    return localRows();
  });

  // Commands carry no file-type tag; drop the tag column rather than leave a blank strip.
  const tagged = $derived(rows.some((r) => r.item.tag));
  // Tag column fits the longest tag (mono, so ch is exact): "RS" for files, "PREFERENCES" for commands.
  const tagCh = $derived(Math.max(4, ...rows.map((r) => r.item.tag?.length ?? 0)));

  const total = $derived(
    opts.search && remote && query.trim() && !query.startsWith(":") ? remote.total : typeof opts.items === "function" ? rows.length : opts.items.length,
  );

  $effect(() => {
    void query;
    if (query && !opts.holdKey) index = 0;
  });

  // The first reveal centres the starting row (the current theme or language), so its neighbours
  // show on both sides; after that, moving the selection only scrolls as far as needed.
  let revealed = false;
  $effect(() => {
    if (index >= rows.length) index = Math.max(0, rows.length - 1);
    const el = list?.querySelector<HTMLElement>(`[data-i="${index}"]`);
    if (!el) return;
    el.scrollIntoView({ block: revealed ? "nearest" : "center" });
    revealed = true;
  });

  function accept(i = index) {
    const row = rows[i];
    if (!row && !opts.acceptQuery) return;
    closeQuickPick();
    opts.onPick(row?.item ?? null, query);
  }

  function onKey(e: KeyboardEvent) {
    const n = rows.length;
    if (e.key === "ArrowDown" || (opts.holdKey && e.key === "Tab" && !e.shiftKey)) index = n ? (index + 1) % n : 0;
    else if (e.key === "ArrowUp" || (opts.holdKey && e.key === "Tab" && e.shiftKey)) index = n ? (index - 1 + n) % n : 0;
    else if (e.key === "PageDown") index = Math.min(n - 1, index + 10);
    else if (e.key === "PageUp") index = Math.max(0, index - 10);
    else if (e.key === "Enter") accept();
    // The drawer is modal: Tab moves through the cards instead of escaping behind it.
    else if (e.key === "Tab") index = n ? (index + (e.shiftKey ? n - 1 : 1)) % n : 0;
    else if (e.key === "Escape") closeQuickPick();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }

  function onKeyUp(e: KeyboardEvent) {
    if (opts.holdKey && e.key === opts.holdKey) accept();
  }

  onMount(() => {
    tick().then(() => {
      input?.focus();
      input?.select();
    });
    window.addEventListener("keyup", onKeyUp, true);
    return () => window.removeEventListener("keyup", onKeyUp, true);
  });

  function segments(label: string, hits: number[]) {
    if (!hits.length) return [{ t: label, m: false }];
    const set = new Set(hits);
    const out: { t: string; m: boolean }[] = [];
    for (let i = 0; i < label.length; i++) {
      const m = set.has(i);
      if (out.length && out[out.length - 1].m === m) out[out.length - 1].t += label[i];
      else out.push({ t: label[i], m });
    }
    return out;
  }

  // One brass label, as in the comp: "ACQUIRE · 7 OF 50,000 CARDS" (the label class sets caps).
  const metaCount = $derived.by(() => {
    const noun = opts.noun ?? "items";
    const partial = opts.search && remote?.partial && query.trim() ? " so far" : "";
    const shown = opts.search && remote && query.trim() && !query.startsWith(":") ? remote.matched : rows.length;
    return query && !query.startsWith(":") ? `${shown.toLocaleString()} of ${total.toLocaleString()} ${noun}${partial}` : `${total.toLocaleString()} ${noun}`;
  });
</script>

<!-- svelte-ignore a11y_no_static_element_interactions, a11y_click_events_have_key_events -->
<div class="scrim" onpointerdown={(e) => e.target === e.currentTarget && closeQuickPick()} data-overlay-open>
  <div class="drawer" style:--qp-tag-w="max(52px, {tagCh}ch)" role="dialog" aria-label={opts.title} aria-modal="true">
    <div class="q">
      <input
        bind:this={input}
        bind:value={query}
        placeholder={opts.placeholder}
        aria-label={opts.title}
        aria-autocomplete="list"
        spellcheck="false"
        autocomplete="off"
        role="combobox"
        aria-expanded="true"
        aria-controls="qp-list"
        aria-activedescendant={rows[index] ? `qp-${index}` : undefined}
        onkeydown={onKey}
      />
      {#if opts.hint}<span class="hint">{opts.hint}</span>{/if}
    </div>
    <div class="meta label tabular">{opts.title} · {metaCount}</div>
    <div class="cards" id="qp-list" role="listbox" bind:this={list}>
      {#each rows as row, i (row.item.id)}
        <div
          id="qp-{i}"
          data-i={i}
          class="card"
          class:untagged={!tagged}
          class:on={i === index}
          class:dim={row.item.dim}
          role="option"
          tabindex="-1"
          aria-selected={i === index}
          onpointermove={() => (index = i)}
          onclick={() => accept(i)}
        >
          {#if tagged}<span class="tag mono">{row.item.tag ?? ""}</span>{/if}
          <span class="name">{#each segments(row.item.label, row.hits) as s}{#if s.m}<em>{s.t}</em>{:else}{s.t}{/if}{/each}</span>
          <span class="detail">{row.item.detail ?? ""}</span>
          {#if row.item.keys}<span class="keys mono">{row.item.keys}</span>{/if}
        </div>
      {:else}
        <p class="none">{opts.empty ?? "Nothing matches."}</p>
      {/each}
    </div>
  </div>
</div>

<style>
  .scrim {
    position: fixed;
    inset: 0;
    z-index: 40;
  }
  .drawer {
    position: absolute;
    /* Centred on the editor pane (--f-editor-left is set on :root by App.svelte). */
    left: calc(var(--f-editor-left, 0px) + (100vw - var(--f-editor-left, 0px)) / 2);
    top: var(--f-overlay-top, 78px);
    transform: translateX(-50%);
    width: min(640px, calc(100vw - var(--f-editor-left, 0px) - 40px));
    max-height: min(560px, calc(100vh - 140px));
    display: flex;
    flex-direction: column;
    padding: 10px;
    background: var(--f-overlay-bg);
    color: var(--f-overlay-fg);
    border-radius: 6px;
    box-shadow: 0 18px 40px var(--f-shadow);
    animation: drop 110ms var(--f-ease-out);
  }
  @keyframes drop {
    from {
      transform: translate(-50%, -6px);
      opacity: 0.6;
    }
  }
  .q {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 34px;
    padding: 0 12px;
    background: var(--f-paper);
    color: var(--f-text);
    border: 1px solid var(--f-focus);
    border-radius: 3px;
    flex: none;
  }
  input {
    flex: 1;
    min-width: 0;
    height: 100%;
    border: 0;
    background: transparent;
    outline: none;
    font-size: 14px;
  }
  input::placeholder {
    color: var(--f-placeholder, var(--f-secondary));
  }
  .hint {
    font-size: 11.5px;
    color: var(--f-secondary);
    white-space: nowrap;
  }
  .meta {
    padding: 10px 4px 6px;
    flex: none;
  }
  .cards {
    overflow-y: auto;
    min-height: 0;
  }
  .card {
    display: grid;
    grid-template-columns: var(--qp-tag-w) minmax(0, max-content) minmax(0, 1fr) auto;
    align-items: center;
    gap: 12px;
    height: var(--f-card-h);
    margin-top: 3px;
    padding: 0 12px;
    background: var(--f-paper);
    color: var(--f-text);
    border-top: 3px solid var(--f-card-edge);
    border-radius: 2px;
  }
  .card.untagged {
    grid-template-columns: minmax(0, max-content) minmax(0, 1fr) auto;
  }
  .card:first-child {
    margin-top: 0;
  }
  .card.on {
    border-top-color: var(--f-signal);
  }
  .card.dim {
    opacity: 0.55;
  }
  .tag {
    color: var(--f-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .name {
    font-weight: 600;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .name em {
    font-style: normal;
    color: var(--f-signal-text);
  }
  .detail {
    color: var(--f-secondary);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .keys {
    color: var(--f-secondary);
    white-space: nowrap;
  }
  .none {
    margin: 0;
    padding: 12px 4px 4px;
    color: var(--f-chrome-dim);
  }
  @media (prefers-reduced-motion: reduce) {
    .drawer {
      animation: none;
    }
  }
</style>

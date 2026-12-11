<script lang="ts">
  /**
   * Read-only PDF viewer tab on pdf.js (chosen over WebView2's built-in viewer in the M5b spike,
   * see PLAN.md). pdf.js loads on first use and renders into canvases in the app's own renderer.
   * Only pages near the viewport keep a canvas; the rest are empty boxes of the right size, so
   * memory stays flat however long the document is. A text layer makes text selectable.
   */
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
  import type { Tab } from "../lib/tabs/tabs.svelte";

  let { tab }: { tab: Tab } = $props();

  let scroller = $state<HTMLDivElement>();
  let error = $state<string | null>(null);
  let count = $state(0);
  let pageNo = $state(1);
  let scale = $state(1);
  let fit = $state(true);
  /** Page sizes at scale 1, in CSS pixels. */
  let sizes = $state<{ w: number; h: number }[]>([]);
  let doc: PDFDocumentProxy | null = null;
  let loading: { destroy(): Promise<void> } | null = null;
  let pdfjs: typeof import("pdfjs-dist") | null = null;

  const GAP = 14;
  const KEEP = 1; // pages either side of the visible ones that keep their canvas (~16 MB each at 150%)

  interface Live {
    canvas: HTMLCanvasElement;
    text: HTMLDivElement;
    task: RenderTask | null;
    scale: number;
    page: PDFPageProxy | null;
  }
  const live = new Map<number, Live>();
  const pageEls: HTMLDivElement[] = [];
  let visible = new Set<number>();
  let started = 0;

  onMount(() => {
    started = performance.now();
    let observer: IntersectionObserver | null = null;
    let ro: ResizeObserver | null = null;
    (async () => {
      try {
        pdfjs = await import("pdfjs-dist");
        const workerUrl = (await import("pdfjs-dist/build/pdf.worker.min.mjs?url")).default;
        pdfjs.GlobalWorkerOptions.workerSrc = workerUrl;
        const bytes = await invoke<ArrayBuffer>("pdf_read", { path: tab.path });
        const task = pdfjs.getDocument({ data: new Uint8Array(bytes), enableXfa: false });
        loading = task;
        doc = await task.promise;
        count = doc.numPages;
        // Sizes for the layout. The first page comes first so something shows at once.
        const first = await doc.getPage(1);
        const v1 = first.getViewport({ scale: 1 });
        sizes = Array.from({ length: count }, () => ({ w: v1.width, h: v1.height }));
        fitWidth();
        observer = new IntersectionObserver(onIntersect, { root: scroller, rootMargin: "50% 0px" });
        requestAnimationFrame(() => pageEls.forEach((el) => el && observer!.observe(el)));
        for (let i = 2; i <= count; i++) {
          const p = await doc.getPage(i);
          const v = p.getViewport({ scale: 1 });
          if (v.width !== v1.width || v.height !== v1.height) sizes[i - 1] = { w: v.width, h: v.height };
        }
        ro = new ResizeObserver(() => fit && fitWidth());
        ro.observe(scroller!);
      } catch (e) {
        error = String(e);
      }
    })();
    return () => {
      clearTimeout(idleTimer);
      observer?.disconnect();
      ro?.disconnect();
      for (const l of live.values()) l.task?.cancel();
      live.clear();
      loading?.destroy();
    };
  });

  function fitWidth() {
    if (!scroller || !sizes.length) return;
    const widest = Math.max(...sizes.map((s) => s.w));
    const next = Math.max(0.25, Math.min(4, (scroller.clientWidth - 48) / widest));
    if (Math.abs(next - scale) > 0.005) setScale(next, true);
  }

  function setScale(next: number, keepFit = false) {
    if (!scroller) return;
    const ratio = next / scale;
    const mid = scroller.scrollTop + scroller.clientHeight / 2;
    scale = next;
    fit = keepFit;
    // Re-render what's on screen at the new size; drop the rest.
    for (const i of [...live.keys()]) if (!visible.has(i)) release(i);
    const atTop = scroller.scrollTop === 0;
    requestAnimationFrame(() => {
      // Keep the middle of the view still, except at the top, where the top stays put.
      if (scroller) scroller.scrollTop = atTop ? 0 : mid * ratio - scroller.clientHeight / 2;
      for (const i of visible) renderPage(i);
    });
  }

  const zoom = (f: number) => setScale(Math.max(0.25, Math.min(4, Math.round(scale * f * 100) / 100)));

  function onIntersect(entries: IntersectionObserverEntry[]) {
    for (const e of entries) {
      const i = Number((e.target as HTMLElement).dataset.index);
      if (e.isIntersecting) visible.add(i);
      else visible.delete(i);
    }
    const lo = Math.min(...visible) - KEEP;
    const hi = Math.max(...visible) + KEEP;
    for (const i of [...live.keys()]) if (i < lo || i > hi) release(i);
    for (const i of visible) renderPage(i);
    scheduleIdleCleanup();
  }

  /** Once paging stops, pdf.js drops its document-wide caches (fonts, shared images) too. */
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  function scheduleIdleCleanup() {
    clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      if ([...live.values()].some((l) => l.task)) return scheduleIdleCleanup();
      doc?.cleanup(true).catch(() => {});
    }, 1500);
  }

  function release(i: number) {
    const l = live.get(i);
    if (!l) return;
    l.task?.cancel();
    l.canvas.width = l.canvas.height = 0; // frees the backing store now, not at GC
    l.canvas.remove();
    l.text.remove();
    // Drops the page's operator list and decoded images, here and in the worker. Without this
    // pdf.js keeps every page it ever drew (276 MB after scrolling the 100-page bench file).
    l.page?.cleanup();
    live.delete(i);
  }

  async function renderPage(i: number) {
    if (!doc || !pdfjs) return;
    const existing = live.get(i);
    if (existing && existing.scale === scale) return;
    if (existing) release(i);
    const el = pageEls[i];
    if (!el) return;
    const canvas = document.createElement("canvas");
    const text = document.createElement("div");
    text.className = "textLayer";
    const entry: Live = { canvas, text, task: null, scale, page: null };
    live.set(i, entry);
    let page: PDFPageProxy;
    try {
      page = await doc.getPage(i + 1);
    } catch {
      return;
    }
    entry.page = page;
    if (live.get(i) !== entry) return;
    const dpr = window.devicePixelRatio || 1;
    const css = page.getViewport({ scale });
    const px = page.getViewport({ scale: scale * dpr });
    canvas.width = Math.floor(px.width);
    canvas.height = Math.floor(px.height);
    canvas.style.width = `${Math.floor(css.width)}px`;
    canvas.style.height = `${Math.floor(css.height)}px`;
    el.append(canvas, text);
    entry.task = page.render({ canvas, viewport: px });
    try {
      await entry.task.promise;
    } catch {
      return; // cancelled
    }
    if (live.get(i) !== entry) return;
    entry.task = null;
    text.style.setProperty("--total-scale-factor", String(scale));
    new pdfjs.TextLayer({ textContentSource: page.streamTextContent(), container: text, viewport: css }).render().catch(() => {});
    if (i === 0 && !el.dataset.painted) {
      el.dataset.painted = String(Math.round(performance.now() - started));
      window.dispatchEvent(new CustomEvent("fontaine:pdf-painted", { detail: { ms: performance.now() - started, pages: count } }));
    }
  }

  function onScroll() {
    if (!scroller || !sizes.length) return;
    const mid = scroller.scrollTop + scroller.clientHeight / 3;
    let y = GAP;
    for (let i = 0; i < sizes.length; i++) {
      y += sizes[i].h * scale + GAP;
      if (y > mid) {
        pageNo = i + 1;
        return;
      }
    }
  }

  function onWheel(e: WheelEvent) {
    if (!e.ctrlKey) return;
    e.preventDefault();
    e.stopPropagation();
    zoom(e.deltaY < 0 ? 1.1 : 1 / 1.1);
  }

  function goTo(n: number) {
    const el = pageEls[Math.max(0, Math.min(count - 1, n - 1))];
    if (el && scroller) scroller.scrollTop = el.offsetTop - GAP;
  }
</script>

<section class="pdf" aria-label="PDF: {tab.title}">
  <div class="bar" role="toolbar" aria-label="PDF controls">
    <span class="pages tabular">
      {#if count}Page
        <input
          class="page-in"
          aria-label="Page number"
          value={pageNo}
          onchange={(e) => goTo(parseInt((e.currentTarget as HTMLInputElement).value, 10) || 1)}
        /> of {count}{:else}Opening…{/if}
    </span>
    <span class="spacer"></span>
    <button class="b" onclick={() => zoom(1 / 1.15)} aria-label="Zoom out" title="Zoom out (Ctrl+wheel)">−</button>
    <span class="zoom tabular">{Math.round(scale * 100)}%</span>
    <button class="b" onclick={() => zoom(1.15)} aria-label="Zoom in" title="Zoom in (Ctrl+wheel)">+</button>
    <button class="b fit" class:on={fit} onclick={() => ((fit = true), fitWidth())}>Fit width</button>
  </div>
  <div class="scroll" bind:this={scroller} onscroll={onScroll} onwheel={onWheel}>
    {#if error}
      <p class="err">Couldn't open this PDF. {error}</p>
    {/if}
    {#each sizes as s, i (i)}
      <div class="page" data-index={i} bind:this={pageEls[i]} style:width="{Math.floor(s.w * scale)}px" style:height="{Math.floor(s.h * scale)}px"></div>
    {/each}
  </div>
</section>

<style>
  .pdf {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    background: var(--f-paper);
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 32px;
    padding: 0 10px 0 14px;
    background: var(--f-chrome-2);
    color: var(--f-side-fg);
    border-bottom: 1px solid var(--f-chrome-edge);
    flex: none;
  }
  .spacer {
    flex: 1;
  }
  .page-in {
    width: 3.2em;
    height: 22px;
    margin: 0 2px;
    text-align: center;
    background: var(--f-paper);
    color: var(--f-text);
    border: 1px solid var(--f-chrome-edge);
    border-radius: 3px;
    font: inherit;
  }
  .page-in:focus {
    outline: none;
    border-color: var(--f-focus);
  }
  .b {
    min-width: 24px;
    height: 24px;
    padding: 0 6px;
    border-radius: 3px;
    color: var(--f-side-fg);
  }
  .b:hover {
    background: var(--f-hover-bg);
  }
  .fit.on {
    background: var(--f-tab-bg);
    color: var(--f-text);
  }
  .zoom {
    min-width: 3.4em;
    text-align: center;
    color: var(--f-chrome-dim);
  }
  .tabular {
    font-variant-numeric: tabular-nums;
  }
  .scroll {
    flex: 1;
    overflow: auto;
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: 14px;
    padding: 14px 24px;
  }
  .page {
    position: relative;
    flex: none;
    background: #fff;
    box-shadow: 0 1px 3px var(--f-shadow);
  }
  .page :global(canvas) {
    display: block;
  }
  .err {
    color: var(--f-error);
  }
  /* pdf.js text layer: invisible text over the canvas, there to be selected and copied. */
  .page :global(.textLayer) {
    position: absolute;
    inset: 0;
    overflow: clip;
    line-height: 1;
    text-align: initial;
    transform-origin: 0 0;
    forced-color-adjust: none;
    --min-font-size: 1;
    --text-scale-factor: calc(var(--total-scale-factor) * var(--min-font-size));
    --min-font-size-inv: calc(1 / var(--min-font-size));
  }
  .page :global(.textLayer :is(span, br)) {
    color: transparent;
    position: absolute;
    white-space: pre;
    cursor: text;
    transform-origin: 0% 0%;
  }
  .page :global(.textLayer > :not(.markedContent)),
  .page :global(.textLayer .markedContent span:not(.markedContent)) {
    --font-height: 0;
    font-size: calc(var(--text-scale-factor) * var(--font-height));
    --scale-x: 1;
    --rotate: 0deg;
    transform: rotate(var(--rotate)) scaleX(var(--scale-x)) scale(var(--min-font-size-inv));
  }
  .page :global(.textLayer .markedContent) {
    display: contents;
  }
  .page :global(.textLayer ::selection) {
    background: rgb(0 100 255 / 0.25);
  }
</style>

<script lang="ts">
  /**
   * The rendered page of a Markdown or HTML file, beside the editor (split) or on its own
   * (preview). Rust renders and sanitises the HTML; it goes into a shadow root so its styles
   * can't leak into the app and the app's can't leak in (no iframe, so no extra renderer
   * process). Nothing runs: HTML pages lose their scripts (the live preview window runs them).
   *
   * Markdown: code blocks are highlighted with the editor's own packs and theme, and in split view
   * the panes scroll together, anchored on the `data-sourcepos` lines comrak puts on every block.
   * HTML has no source positions, so split view scrolls proportionally.
   */
  import { onMount } from "svelte";
  import { StyleModule } from "style-mod";
  import { highlightCode } from "@lezer/highlight";
  import { editorRef } from "../lib/app.svelte";
  import { getDocState, onDocEdited, type Tab } from "../lib/tabs/tabs.svelte";
  import { dirname } from "../lib/ipc/files";
  import { allowPreviewDir, htmlRender, imageUrl, markdownRender } from "../lib/ipc/markdown";
  import { isMarkdown } from "../lib/markdown/views.svelte";
  import { codeLanguageId, loadLanguageSupport } from "../lib/editor/languagePacks";
  import { editorHighlight, themeState } from "../lib/theme/runtime.svelte";
  import { taskToggle } from "../lib/editor/markdownLive";
  import { followLink } from "../lib/markdown/links";
  import { HTML_PREVIEW_CSS, PREVIEW_CSS } from "../lib/markdown/previewCss";

  let { tab, split }: { tab: Tab; split: boolean } = $props();

  let host: HTMLDivElement;
  let shadow: ShadowRoot;
  let article: HTMLElement;
  let styleEl: HTMLStyleElement;
  /** Markdown, or an HTML page (no source positions: proportional scroll sync). */
  const md = $derived(isMarkdown(tab));
  let seq = 0;
  let renderedId = "";
  /** Block elements and the source line each starts on, in document order. */
  let anchors: { line: number; el: HTMLElement }[] = [];
  let tops: number[] | null = null;

  /* ---------- Rendering ---------- */

  async function render() {
    const id = tab.id;
    const state = getDocState(id);
    if (!state || !shadow) return;
    const mine = ++seq;
    const baseDir = tab.path ? dirname(tab.path) : null;
    if (baseDir) await allowPreviewDir(baseDir);
    const asMd = md;
    const source = state.sliceDoc();
    const html = await (asMd ? markdownRender(source) : htmlRender(source, tab.path)).catch((e) => `<p class="error">Couldn't render: ${String(e)}</p>`);
    if (mine !== seq || id !== tab.id) return;
    const keep = renderedId === id ? host.scrollTop : null;
    styleEl.textContent = asMd ? PREVIEW_CSS : HTML_PREVIEW_CSS;
    article.className = asMd ? "md" : "html-root";
    article.innerHTML = asMd ? html : `<div class="html-body">${html}</div>`;
    renderedId = id;
    fixUp(baseDir);
    collectAnchors();
    if (keep !== null) host.scrollTop = keep;
    else if (split) syncFromEditor();
    highlightBlocks(mine);
  }

  /** Images through the asset protocol (remote ones are never fetched), live checkboxes. */
  function fixUp(baseDir: string | null) {
    for (const img of article.querySelectorAll("img")) {
      const src = img.getAttribute("src") ?? "";
      const url = imageUrl(src, baseDir);
      if (url) {
        img.src = url;
        img.loading = "lazy";
        img.addEventListener("error", () => img.replaceWith(missing(`${img.alt || src} (not found)`)), { once: true });
      } else {
        img.replaceWith(missing(/^https?:/i.test(src) ? `${img.alt || "Image"}: remote images aren't loaded` : img.alt || src));
      }
    }
    if (!md) return;
    for (const box of article.querySelectorAll<HTMLInputElement>("input[type=checkbox]")) {
      box.disabled = false;
      box.tabIndex = -1;
    }
    for (const a of article.querySelectorAll("a.anchor")) a.remove();
  }

  function missing(text: string) {
    const s = document.createElement("span");
    s.className = "missing-image";
    s.textContent = text;
    return s;
  }

  async function highlightBlocks(mine: number) {
    if (!md) return;
    const style = editorHighlight();
    if (style.module) StyleModule.mount(shadow, style.module);
    for (const code of article.querySelectorAll<HTMLElement>("pre > code[class*='language-']")) {
      const id = codeLanguageId(/language-(\S+)/.exec(code.className)?.[1] ?? "");
      if (!id) continue;
      const lang = await loadLanguageSupport(id);
      if (mine !== seq) return;
      if (!lang) continue;
      const text = code.textContent ?? "";
      const tree = lang.language.parser.parse(text);
      const frag = document.createDocumentFragment();
      highlightCode(
        text,
        tree,
        style,
        (t, cls) => frag.append(cls ? Object.assign(document.createElement("span"), { className: cls, textContent: t }) : document.createTextNode(t)),
        () => frag.append("\n"),
      );
      code.replaceChildren(frag);
    }
    tops = null;
  }

  /* ---------- Scroll sync ---------- */

  const BLOCK = new Set(["P", "H1", "H2", "H3", "H4", "H5", "H6", "LI", "PRE", "BLOCKQUOTE", "TABLE", "TR", "HR", "DETAILS", "DL", "DIV", "SECTION"]);

  function collectAnchors() {
    anchors = [];
    for (const el of article.querySelectorAll<HTMLElement>("[data-sourcepos]")) {
      if (!BLOCK.has(el.tagName)) continue;
      const line = parseInt(el.dataset.sourcepos!, 10);
      if (!isNaN(line)) anchors.push({ line, el });
    }
    tops = null;
  }

  /** Offsets of each anchor within the scroller, measured once per layout. The first block is
   * pinned to 0 so the top of the file shows the top of the page, padding included. */
  function anchorTops(): number[] {
    if (tops) return tops;
    const base = host.getBoundingClientRect().top - host.scrollTop;
    tops = anchors.map((a) => a.el.getBoundingClientRect().top - base);
    if (tops.length) tops[0] = 0;
    return tops;
  }

  /** Editor's top visible line, fractional (1-based). */
  function editorTopLine(): number | null {
    const view = editorRef.view;
    if (!view || view.state !== getDocState(tab.id)) return null;
    const top = view.scrollDOM.scrollTop;
    const blk = view.lineBlockAtHeight(top);
    const n = view.state.doc.lineAt(blk.from).number;
    return n + Math.max(0, Math.min(1, (top - blk.top) / Math.max(1, blk.height)));
  }

  /** Preview offset for a fractional source line, interpolated between anchors. */
  function offsetForLine(line: number): number {
    const t = anchorTops();
    if (!anchors.length) return 0;
    let i = 0;
    while (i + 1 < anchors.length && anchors[i + 1].line <= line) i++;
    const a = anchors[i];
    if (line < a.line) return (t[i] * (line - 1)) / Math.max(1, a.line - 1);
    const next = anchors[i + 1];
    const endTop = next ? t[i + 1] : host.scrollHeight;
    const endLine = next ? next.line : (getDocState(tab.id)?.doc.lines ?? a.line) + 1;
    return t[i] + ((line - a.line) / Math.max(1, endLine - a.line)) * (endTop - t[i]);
  }

  function lineForOffset(y: number): number {
    const t = anchorTops();
    if (!anchors.length) return 1;
    let i = 0;
    while (i + 1 < anchors.length && t[i + 1] <= y) i++;
    const a = anchors[i];
    if (y < t[i]) return 1 + (y / Math.max(1, t[i])) * (a.line - 1);
    const next = anchors[i + 1];
    const endTop = next ? t[i + 1] : host.scrollHeight;
    const endLine = next ? next.line : (getDocState(tab.id)?.doc.lines ?? a.line) + 1;
    return a.line + ((y - t[i]) / Math.max(1, endTop - t[i])) * (endLine - a.line);
  }

  /** Who moved last; the other pane follows and its own scroll event is ignored. */
  let driver: "editor" | "preview" | null = null;
  let driverUntil = 0;
  const claim = (who: "editor" | "preview") => {
    if (driver && driver !== who && performance.now() < driverUntil) return false;
    driver = who;
    driverUntil = performance.now() + 120;
    return true;
  };

  function syncFromEditor() {
    if (!md) {
      const s = editorRef.view?.scrollDOM;
      if (!s || editorRef.view!.state !== getDocState(tab.id)) return;
      host.scrollTop = (s.scrollTop / Math.max(1, s.scrollHeight - s.clientHeight)) * (host.scrollHeight - host.clientHeight);
      return;
    }
    const line = editorTopLine();
    if (line === null) return;
    host.scrollTop = offsetForLine(line);
  }

  function onEditorScroll() {
    if (!split || !claim("editor")) return;
    syncFromEditor();
  }

  function onPreviewScroll() {
    if (!split || !claim("preview")) return;
    const view = editorRef.view;
    if (!view || view.state !== getDocState(tab.id)) return;
    if (!md) {
      const s = view.scrollDOM;
      s.scrollTop = (host.scrollTop / Math.max(1, host.scrollHeight - host.clientHeight)) * (s.scrollHeight - s.clientHeight);
      return;
    }
    const line = lineForOffset(host.scrollTop);
    const n = Math.max(1, Math.min(view.state.doc.lines, Math.floor(line)));
    const blk = view.lineBlockAt(view.state.doc.line(n).from);
    view.scrollDOM.scrollTop = blk.top + (line - n) * blk.height;
  }

  /* ---------- Clicks ---------- */

  function sourceLine(el: Element | null): number | null {
    const at = el?.closest("[data-sourcepos]") as HTMLElement | null;
    const n = at ? parseInt(at.dataset.sourcepos!, 10) : NaN;
    return isNaN(n) ? null : n;
  }

  function onClick(e: MouseEvent) {
    const target = e.composedPath()[0] as HTMLElement;
    const box = md ? target.closest?.("input[type=checkbox]") : null;
    if (box) {
      e.preventDefault();
      toggleTask(sourceLine(box));
      return;
    }
    const a = target.closest?.("a[href]") as HTMLAnchorElement | null;
    if (a) {
      e.preventDefault();
      followLink(a.getAttribute("href")!, tab, scrollToAnchor);
    }
  }

  /** Double-click: put the editor's cursor on that source line (split view). */
  function onDblClick(e: MouseEvent) {
    const view = editorRef.view;
    const line = sourceLine(e.composedPath()[0] as Element);
    if (!split || !view || line === null || view.state !== getDocState(tab.id)) return;
    const pos = view.state.doc.line(Math.min(line, view.state.doc.lines)).from;
    view.dispatch({ selection: { anchor: pos }, scrollIntoView: true });
    view.focus();
  }

  function toggleTask(line: number | null) {
    const view = editorRef.view;
    if (line === null || !view || view.state !== getDocState(tab.id)) return;
    const l = view.state.doc.line(Math.min(line, view.state.doc.lines));
    const m = /^\s*(?:[-*+]|\d+[.)])\s+\[[ xX]\]/.exec(l.text);
    if (!m) return;
    const tr = taskToggle(view.state, l.from + m[0].length - 3);
    if (tr) view.dispatch(tr);
  }

  function scrollToAnchor(id: string) {
    const el = shadow.getElementById(id) ?? shadow.getElementById(id.toLowerCase());
    if (el) host.scrollTop = el.getBoundingClientRect().top - host.getBoundingClientRect().top + host.scrollTop - 12;
  }

  /* ---------- Wiring ---------- */

  let timer: ReturnType<typeof setTimeout> | undefined;
  function scheduleRender() {
    clearTimeout(timer);
    // Bigger documents wait a little longer between renders while typing.
    const len = getDocState(tab.id)?.doc.length ?? 0;
    timer = setTimeout(render, Math.min(400, 60 + len / 4000));
  }

  onMount(() => {
    shadow = host.attachShadow({ mode: "open" });
    styleEl = document.createElement("style");
    article = document.createElement("article");
    shadow.append(styleEl, article);
    shadow.addEventListener("click", onClick as EventListener);
    // A form in a previewed page must never navigate the app.
    shadow.addEventListener("submit", (e) => e.preventDefault());
    shadow.addEventListener("dblclick", onDblClick as EventListener);
    const offEdit = onDocEdited((id) => id === tab.id && scheduleRender());
    const ro = new ResizeObserver(() => (tops = null));
    ro.observe(host);
    const scroller = editorRef.view?.scrollDOM;
    scroller?.addEventListener("scroll", onEditorScroll, { passive: true });
    return () => {
      clearTimeout(timer);
      offEdit();
      ro.disconnect();
      scroller?.removeEventListener("scroll", onEditorScroll);
    };
  });

  // A different tab, or the view opening: render now.
  $effect(() => {
    void tab.id;
    void tab.loaded;
    void md;
    if (shadow && tab.loaded) render();
  });

  // Theme switch: code blocks take the new colours.
  $effect(() => {
    void themeState.version;
    if (shadow && renderedId) highlightBlocks(seq);
  });
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div class="preview" class:split class:page={!md} bind:this={host} onscroll={onPreviewScroll} tabindex="0" role="document" aria-label="Preview of {tab.title}"></div>

<style>
  .preview {
    position: absolute;
    inset: 0;
    overflow: auto;
    background: var(--f-paper);
    color: var(--f-text);
    outline: none;
    user-select: text;
  }
  /* An HTML page brings its own white canvas, whatever the theme. */
  .preview.page {
    background: #fff;
  }
  .preview:focus-visible {
    box-shadow: inset 0 0 0 1px var(--f-focus);
  }
</style>

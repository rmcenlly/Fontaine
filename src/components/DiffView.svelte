<script lang="ts">
  /**
   * A git diff tab (lazy; @codemirror/merge loads with it). Two comparisons:
   *  - worktree: the staged (index) text against the working tree. If the file is open, the
   *    working-tree side is its editor text, unsaved edits included.
   *  - staged: HEAD against the index.
   * Side by side or inline. Both sides are read-only; "Stage this change" / "Unstage this change"
   * act on the change the toolbar has selected, writing just that hunk to the index.
   */
  import { onMount } from "svelte";
  import { EditorState, Text, type Extension } from "@codemirror/state";
  import { EditorView, lineNumbers } from "@codemirror/view";
  import { MergeView, getChunks, unifiedMergeView, type Chunk } from "@codemirror/merge";
  import type { Tab } from "../lib/tabs/tabs.svelte";
  import { getDocState, onDocEdited, openPath, tabsState } from "../lib/tabs/tabs.svelte";
  import { baseText, entryAt, git, relPath, setIndexText, stage, unstage } from "../lib/git/git.svelte";
  import { DIFF, revertChange, stageChunk, textOf, toHunk } from "../lib/git/gutter";
  import { openFile } from "../lib/ipc/files";
  import { detectLanguage } from "../lib/editor/languages";
  import { loadLanguage } from "../lib/editor/languagePacks";
  import { fontaineEditorTheme, highlightExt } from "../lib/editor/setup";
  import { settings, updateSettings } from "../lib/settings.svelte";
  import { notify } from "../lib/ui/overlays.svelte";
  import Icon from "../lib/ui/Icon.svelte";

  let { tab }: { tab: Tab } = $props();
  const spec = $derived(tab.virtual?.kind === "diff" ? tab.virtual : null);

  let host = $state<HTMLDivElement>();
  let error = $state<string | null>(null);
  let count = $state(0);
  let current = $state(0);
  /** Raw texts as last loaded, and the base's line break and BOM (for writing the index back). */
  let left = { raw: "", text: Text.empty, eol: "\n", bom: false, lossy: false };
  let right = { raw: "", text: Text.empty, eol: "\n", bom: false, lossy: false };
  let merge: MergeView | null = null;
  let single: EditorView | null = null;
  let lang: Extension = [];
  let shownKey = "";

  const inline = $derived(settings.diffInline);

  function sideOf(raw: string, bom = false, lossy = false) {
    const { text, eol } = textOf(raw);
    return { raw, text, eol, bom, lossy };
  }

  /** Loads both sides for the spec. Missing sides (added or deleted files) are empty. */
  async function load() {
    const s = spec;
    if (!s) return;
    const rel = relPath(s.path);
    if (!rel) {
      error = "This file isn't in the open repository.";
      return;
    }
    try {
      if (s.mode === "staged") {
        const [a, b] = await Promise.all([baseText(s.path, "HEAD"), baseText(s.path, "index")]);
        if (a?.binary || b?.binary) throw new Error("This is a binary file; there's no text to compare.");
        left = sideOf(a?.text ?? "", a?.bom, a?.lossy);
        right = sideOf(b?.text ?? "", b?.bom, b?.lossy);
      } else {
        const entry = entryAt(s.path);
        const a = entry?.kind === "untracked" ? null : await baseText(s.path, "index");
        if (a?.binary) throw new Error("This is a binary file; there's no text to compare.");
        left = sideOf(a?.text ?? "", a?.bom, a?.lossy);
        const open = tabsState.tabs.find((t) => t.path && t.path.toLowerCase() === s.path.toLowerCase());
        const state = open ? getDocState(open.id) : undefined;
        if (state) right = sideOf(state.doc.toString());
        else if (entry?.worktree === "D") right = sideOf("");
        else right = sideOf((await openFile(s.path)).text);
      }
      error = null;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
  }

  function extensions(): Extension[] {
    return [
      lineNumbers(),
      highlightExt(false),
      lang,
      fontaineEditorTheme,
      diffTheme,
      EditorState.readOnly.of(true),
      EditorView.editable.of(false),
      EditorView.contentAttributes.of({ tabindex: "0" }),
    ];
  }

  function chunks(): readonly Chunk[] {
    const view = merge ? merge.b : single;
    return view ? (getChunks(view.state)?.chunks ?? []) : [];
  }

  function build() {
    if (!host) return;
    const key = `${left.raw}\u0000${right.raw}\u0000${inline}`;
    if (key === shownKey) return;
    const keepTop = (merge?.dom ?? single?.scrollDOM)?.scrollTop ?? 0;
    shownKey = key;
    merge?.destroy();
    single?.destroy();
    merge = single = null;
    host.textContent = "";
    if (inline) {
      single = new EditorView({
        parent: host,
        doc: right.text,
        extensions: [...extensions(), unifiedMergeView({ original: left.text, diffConfig: DIFF, mergeControls: false, gutter: true, collapseUnchanged: { margin: 3, minSize: 6 } })],
      });
      single.scrollDOM.scrollTop = keepTop;
    } else {
      merge = new MergeView({
        parent: host,
        a: { doc: left.text, extensions: extensions() },
        b: { doc: right.text, extensions: extensions() },
        gutter: true,
        highlightChanges: true,
        diffConfig: DIFF,
        collapseUnchanged: { margin: 3, minSize: 6 },
      });
      merge.dom.scrollTop = keepTop;
    }
    requestAnimationFrame(() => {
      count = chunks().length;
      current = Math.min(current, Math.max(0, count - 1));
      if (keepTop === 0 && count) reveal(0);
    });
  }

  function reveal(i: number) {
    const list = chunks();
    if (!list.length) return;
    current = (i + list.length) % list.length;
    const c = list[current];
    const view = merge ? merge.b : single!;
    const pos = Math.min(c.fromB, view.state.doc.length);
    view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
    if (merge) {
      const apos = Math.min(c.fromA, merge.a.state.doc.length);
      merge.a.dispatch({ selection: { anchor: apos } });
    }
  }

  async function refreshView() {
    await load();
    if (!error) build();
  }

  /** Stages (worktree mode) or unstages (staged mode) the selected change only. */
  async function hunkAction() {
    const s = spec;
    const c = chunks()[current];
    if (!s || !c) return;
    const rel = relPath(s.path);
    if (!rel) return;
    const h = toHunk(c);
    if (s.mode === "worktree") {
      if (left.lossy) return notify("This file isn't UTF-8 text, so single changes can't be staged. Stage the whole file instead.", "error");
      if (entryAt(s.path)?.kind === "untracked") return void stage([rel]);
      const base = { text: left.text, eol: left.eol, bom: left.bom, lossy: false };
      await setIndexText(rel, stageChunk(base, right.text, h), left.bom);
    } else {
      if (right.lossy) return notify("This file isn't UTF-8 text, so single changes can't be unstaged. Unstage the whole file instead.", "error");
      // The index with this change put back to HEAD's lines.
      const base = { text: left.text, eol: right.eol, bom: right.bom, lossy: false };
      const ch = revertChange(base, right.text, h);
      const next = right.text.replace(ch.from, ch.to, Text.of(ch.insert.split("\n"))).toString();
      const out = right.eol === "\n" ? next : next.split("\n").join(right.eol);
      if (!left.raw && !out) await unstage([rel]);
      else await setIndexText(rel, out, right.bom);
    }
  }

  async function wholeFile() {
    const s = spec;
    const rel = s ? relPath(s.path) : null;
    if (!s || !rel) return;
    await (s.mode === "worktree" ? stage([rel]) : unstage([rel]));
  }

  const diffTheme = EditorView.theme({
    "&.cm-merge-a .cm-changedLine, .cm-deletedChunk": { backgroundColor: "color-mix(in srgb, var(--f-git-del) 10%, transparent)" },
    "&.cm-merge-b .cm-changedLine, .cm-inlineChangedLine": { backgroundColor: "color-mix(in srgb, var(--f-git-add) 10%, transparent)" },
    "&.cm-merge-a .cm-changedText, .cm-deletedChunk .cm-deletedText": { background: "color-mix(in srgb, var(--f-git-del) 28%, transparent)" },
    "&.cm-merge-b .cm-changedText": { background: "color-mix(in srgb, var(--f-git-add) 28%, transparent)" },
    ".cm-changedLineGutter": { background: "var(--f-git-mod)" },
    // A quiet band of the paper itself (the drawer colour made a heavy stripe on light paper).
    ".cm-collapsedLines": { color: "var(--f-secondary)", background: "var(--f-md-code-bg)", fontFamily: "var(--f-ui-font)", fontSize: "12px" },
  });

  onMount(() => {
    let alive = true;
    const s = spec;
    (async () => {
      const info = s ? detectLanguage(s.path) : null;
      lang = info ? ((await loadLanguage(info.id).catch(() => null)) ?? []) : [];
      if (alive) await refreshView();
    })();
    // The working-tree side follows edits in the file's own tab.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = onDocEdited((id) => {
      const t = tabsState.tabs.find((x) => x.id === id);
      if (!spec || spec.mode !== "worktree" || !t?.path || t.path.toLowerCase() !== spec.path.toLowerCase()) return;
      clearTimeout(timer);
      timer = setTimeout(() => void refreshView(), 250);
    });
    return () => {
      alive = false;
      off();
      clearTimeout(timer);
      merge?.destroy();
      single?.destroy();
    };
  });

  // Status refreshes (stage, commit, checkout, saves) and the layout toggle.
  let lastVersion = git.version;
  $effect(() => {
    const v = git.version;
    void inline;
    if (v !== lastVersion) {
      lastVersion = v;
      void refreshView();
    } else build();
  });

  const name = $derived(spec ? spec.path.split(/[\\/]/).pop() : "");
</script>

<section class="diff" aria-label="Diff: {tab.title}">
  <div class="bar" role="toolbar" aria-label="Diff controls">
    <span class="sides">
      {#if spec?.mode === "staged"}<span class="side">HEAD</span><span class="arrow">→</span><span class="side">Staged</span>
      {:else}<span class="side">Staged</span><span class="arrow">→</span><span class="side">Working tree</span>{/if}
    </span>
    <span class="count tabular">{count ? `Change ${current + 1} of ${count}` : error ? "" : "No changes"}</span>
    <button class="b" onclick={() => reveal(current - 1)} disabled={!count} title="Previous change (Alt+F5)" aria-label="Previous change"><Icon name="prev" size={15} /></button>
    <button class="b" onclick={() => reveal(current + 1)} disabled={!count} title="Next change (F5)" aria-label="Next change"><Icon name="next" size={15} /></button>
    <button class="b text" onclick={hunkAction} disabled={!count || git.working}>{spec?.mode === "staged" ? "Unstage this change" : "Stage this change"}</button>
    <span class="spacer"></span>
    <button class="b text" onclick={wholeFile} disabled={git.working}>{spec?.mode === "staged" ? "Unstage file" : "Stage file"}</button>
    {#if spec && spec.mode === "worktree" && entryAt(spec.path)?.worktree !== "D"}
      <button class="b" onclick={() => openPath(spec.path)} title="Open {name}" aria-label="Open {name}"><Icon name="openFile" size={15} /></button>
    {/if}
    <span class="seg" role="group" aria-label="Layout">
      <button class="b" class:on={!inline} aria-pressed={!inline} onclick={() => updateSettings({ diffInline: false })} title="Side by side" aria-label="Side by side"><Icon name="sideBySide" size={15} /></button>
      <button class="b" class:on={inline} aria-pressed={inline} onclick={() => updateSettings({ diffInline: true })} title="Inline" aria-label="Inline"><Icon name="inline" size={15} /></button>
    </span>
  </div>
  {#if error}
    <p class="err">{error}</p>
  {/if}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="host"
    class:hidden={!!error}
    bind:this={host}
    onkeydown={(e) => {
      if (e.key === "F5") {
        e.preventDefault();
        reveal(e.altKey || e.shiftKey ? current - 1 : current + 1);
      }
    }}
  ></div>
</section>

<style>
  .diff {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    background: var(--f-paper);
  }
  .bar {
    display: flex;
    align-items: center;
    gap: 4px;
    height: 32px;
    padding: 0 10px 0 14px;
    background: var(--f-chrome-2);
    color: var(--f-side-fg);
    border-bottom: 1px solid var(--f-chrome-edge);
    flex: none;
  }
  .sides {
    display: inline-flex;
    gap: 6px;
    margin-right: 12px;
  }
  .side {
    color: var(--f-side-fg); /* the toolbar is drawer, not paper */
  }
  .arrow {
    color: var(--f-chrome-dim);
  }
  .count {
    min-width: 8.5em;
    color: var(--f-chrome-dim);
  }
  .tabular {
    font-variant-numeric: tabular-nums;
  }
  .spacer {
    flex: 1;
  }
  .b {
    display: inline-grid;
    place-items: center;
    min-width: 24px;
    height: 24px;
    padding: 0 4px;
    border-radius: 3px;
    color: var(--f-side-fg);
  }
  /* Text actions are secondary buttons (DESIGN.md: buttons), so they don't read as labels beside
     the sides and the change count. */
  .b.text {
    height: 22px;
    padding: 0 9px;
    border: 1px solid var(--f-chrome-edge);
  }
  .b:hover:not(:disabled) {
    background: var(--f-hover-bg);
  }
  .b:disabled {
    opacity: 0.45;
  }
  .b.on {
    background: var(--f-tab-bg);
    color: var(--f-text);
  }
  .seg {
    display: inline-flex;
    gap: 2px;
    margin-left: 6px;
  }
  .host {
    position: relative;
    flex: 1;
    min-height: 0;
  }
  .host.hidden {
    display: none;
  }
  .host :global(.cm-mergeView) {
    position: absolute;
    inset: 0;
  }
  .host :global(.cm-mergeViewEditor + .cm-mergeViewEditor) {
    border-left: 1px solid var(--f-chrome-edge);
  }
  .host > :global(.cm-editor) {
    position: absolute;
    inset: 0;
  }
  .err {
    margin: 24px;
    color: var(--f-secondary);
  }
</style>

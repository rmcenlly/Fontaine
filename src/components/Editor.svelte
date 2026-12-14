<script lang="ts">
  import { onMount } from "svelte";
  import { EditorView } from "@codemirror/view";
  import { EditorState } from "@codemirror/state";
  import { editorRef } from "../lib/app.svelte";
  import { bindEditorView, getDocState, getTab, onActiveDocChange, scrollTops, setDocState, takeRestore, tabsState, type Tab } from "../lib/tabs/tabs.svelte";
  import { baseText, entryAt, git, relPath, setIndexText } from "../lib/git/git.svelte";
  import { gitC, highlightC, highlightExt, languageC, liveC, prefsC, prefsExt, prefsKey, wrapC, wrapExt } from "../lib/editor/setup";
  import type { Extension } from "@codemirror/state";
  import { activeTab } from "../lib/tabs/tabs.svelte";
  import { dirname } from "../lib/ipc/files";
  import { allowPreviewDir, imageUrl } from "../lib/ipc/markdown";
  import { viewOf } from "../lib/markdown/views.svelte";
  import { findHeadingLine, followLink } from "../lib/markdown/links";
  import { loadLanguage } from "../lib/editor/languagePacks";
  import { themeState } from "../lib/theme/runtime.svelte";
  import { settings } from "../lib/settings.svelte";

  let { onPainted }: { onPainted?: (tabId: string) => void } = $props();

  let host: HTMLDivElement;
  let view: EditorView;
  let currentId: string | null = null;
  /** Theme/wrap configuration each stored state was last updated to. */
  const configured = new Map<string, string>();

  const configKey = () => `${themeState.version}|${settings.wordWrap}|${prefsKey()}`;

  function syncConfig(id: string, state: EditorState, large: boolean): EditorState {
    const key = configKey();
    if (configured.get(id) === key) return state;
    configured.set(id, key);
    return state.update({
      effects: [highlightC.reconfigure(highlightExt(large)), wrapC.reconfigure(wrapExt(settings.wordWrap && !large)), prefsC.reconfigure(prefsExt())],
    }).state;
  }

  function install(tab: Tab | null) {
    if (currentId && view) scrollTops.set(currentId, view.scrollDOM.scrollTop);
    const state = tab ? getDocState(tab.id) : undefined;
    if (!tab || !state) {
      currentId = null;
      return;
    }
    currentId = tab.id;
    const synced = syncConfig(tab.id, state, tab.large);
    view.setState(synced);
    setDocState(tab.id, synced);
    syncLanguage(tab);
    syncLive(tab);
    syncGit(tab);
    const restore = takeRestore(tab.id);
    if (restore) {
      const len = synced.doc.length;
      view.dispatch({ selection: { anchor: Math.min(restore.anchor, len), head: Math.min(restore.head, len) } });
    }
    const top = restore?.scrollTop ?? scrollTops.get(tab.id) ?? 0;
    requestAnimationFrame(() => {
      view.scrollDOM.scrollTop = top;
      if (!document.querySelector("[data-overlay-open]")) view.focus();
      requestAnimationFrame(() => onPainted?.(tab.id));
    });
  }

  /**
   * Gives the visible document its language. Packs load on first use, so background tabs never
   * pay for a parser; large files stay plain text (large-file degradation).
   */
  function syncLanguage(tab: Tab) {
    const id = tab.id;
    const want = tab.large ? null : tab.languageId;
    (want ? loadLanguage(want) : Promise.resolve(null)).then((ext) => {
      if (!view || currentId !== id) return;
      const cur = languageC.get(view.state);
      if (ext ? cur === ext : !cur || (Array.isArray(cur) && cur.length === 0)) return;
      view.dispatch({ effects: languageC.reconfigure(ext ?? []) });
    });
  }

  /* ---------- Markdown live view ---------- */

  let liveExt: Extension | null = null;
  /** Folder the live view of each state was configured with (undefined = off). */
  const liveDirs = new WeakMap<EditorState, string | null>();

  function liveIsOn(state: EditorState) {
    const cur = liveC.get(state);
    return Array.isArray(cur) ? cur.length > 0 : !!cur;
  }

  /** Turns the live decorations on or off for the visible document, to match its view. */
  async function syncLive(tab: Tab) {
    const id = tab.id;
    const want = viewOf(tab) === "live";
    if (!want) {
      if (liveIsOn(view.state)) view.dispatch({ effects: liveC.reconfigure([]) });
      return;
    }
    const dir = tab.path ? dirname(tab.path) : null;
    if (liveIsOn(view.state) && liveDirs.get(view.state) === dir) return;
    const mod = await import("../lib/editor/markdownLive");
    if (dir) await allowPreviewDir(dir);
    if (!view || currentId !== id || viewOf(tab) !== "live") return;
    liveExt ??= mod.markdownLive((href) => followLink(href, activeTab(), goToHeading));
    view.dispatch({ effects: liveC.reconfigure([liveExt, mod.liveBaseDir.of(dir), mod.liveImageUrl.of(imageUrl)]) });
    liveDirs.set(view.state, dir);
  }

  /* ---------- Git gutter ---------- */

  let gitMod: typeof import("../lib/git/gutter") | null = null;
  let gitExt: Extension | null = null;
  /** The base each tab's gutter compares against, with the raw text it was built from. */
  const gitBases = new Map<string, { raw: string; base: import("../lib/git/gutter").GitBase }>();

  function gitIsOn(state: EditorState) {
    const cur = gitC.get(state);
    return Array.isArray(cur) ? cur.length > 0 : !!cur;
  }

  /** Compares the visible document with its staged text, when it's a tracked file in the repository. */
  async function syncGit(tab: Tab) {
    const id = tab.id;
    const off = () => {
      gitBases.delete(id);
      if (view && currentId === id && gitIsOn(view.state)) view.dispatch({ effects: gitC.reconfigure([]) });
    };
    const path = tab.path;
    const entry = path ? entryAt(path) : undefined;
    if (!path || !git.repo || tab.large || tab.binary || !tab.loaded || !relPath(path) || entry?.kind === "untracked" || entry?.kind === "conflict") return off();
    gitMod ??= await import("../lib/git/gutter");
    const blob = await baseText(path, "index");
    if (!view || currentId !== id) return;
    if (!blob || blob.binary || blob.tooLarge) return off();
    const mod = gitMod;
    gitExt ??= mod.gitGutter({
      stage: (text, bom) => {
        const p = currentId ? getTab(currentId)?.path : null;
        const rel = p ? relPath(p) : null;
        if (rel) void setIndexText(rel, text, bom);
      },
    });
    const effects = [];
    if (!gitIsOn(view.state)) effects.push(gitC.reconfigure(gitExt));
    const known = gitBases.get(id);
    const current = view.state.field(mod.gitField, false)?.base;
    if (!known || known.raw !== blob.text || !current || current !== known.base) {
      const base = { ...mod.textOf(blob.text), bom: blob.bom, lossy: blob.lossy };
      gitBases.set(id, { raw: blob.text, base });
      effects.push(mod.setGitBase.of(base));
    }
    // The field must exist before its effect applies: reconfigure first, then set the base.
    if (effects.length > 1) {
      view.dispatch({ effects: effects[0] });
      view.dispatch({ effects: effects[1] });
    } else if (effects.length) view.dispatch({ effects: effects[0] });
  }

  // A status refresh (save, stage, commit, checkout) or the file loading: compare again.
  $effect(() => {
    void git.version;
    void git.repo;
    const tab = tabsState.tabs.find((t) => t.id === tabsState.activeId);
    if (!tab) return;
    void tab.loaded;
    void tab.large;
    void tab.path;
    if (view && currentId === tab.id) syncGit(tab);
  });

  function goToHeading(slugId: string) {
    const lines = view.state.doc.toJSON();
    const i = findHeadingLine(lines, slugId);
    if (i < 0) return;
    const pos = view.state.doc.line(i + 1).from;
    view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 24 }) });
    view.focus();
  }

  // The view picker, or a file becoming (or ceasing to be) Markdown.
  $effect(() => {
    const tab = tabsState.tabs.find((t) => t.id === tabsState.activeId);
    if (!tab) return;
    void viewOf(tab);
    void tab.loaded;
    if (view && currentId === tab.id) syncLive(tab);
  });

  // Activation, Save As to a new extension, or a file turning large: re-check the language.
  $effect(() => {
    const tab = tabsState.tabs.find((t) => t.id === tabsState.activeId);
    if (!tab) return;
    void tab.languageId;
    void tab.large;
    void tab.loaded;
    if (view && currentId === tab.id) syncLanguage(tab);
  });

  onMount(() => {
    view = new EditorView({
      parent: host,
      state: EditorState.create({ doc: "" }),
      dispatchTransactions(trs, v) {
        v.update(trs);
        if (currentId) setDocState(currentId, v.state);
      },
    });
    editorRef.view = view;
    const unbind = bindEditorView(view, () => currentId);
    const off = onActiveDocChange(install);
    const active = tabsState.tabs.find((t) => t.id === tabsState.activeId) ?? null;
    if (active?.loaded) install(active);
    const onScroll = () => currentId && scrollTops.set(currentId, view.scrollDOM.scrollTop);
    view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      off();
      unbind();
      view.destroy();
      editorRef.view = null;
    };
  });

  // Theme or word-wrap changes: reconfigure the visible document now; background ones on activation.
  $effect(() => {
    configKey();
    if (!view || !currentId) return;
    const tab = tabsState.tabs.find((t) => t.id === currentId);
    if (!tab) return;
    configured.delete(currentId);
    const large = tab.large;
    configured.set(currentId, configKey());
    view.dispatch({ effects: [highlightC.reconfigure(highlightExt(large)), wrapC.reconfigure(wrapExt(settings.wordWrap && !large)), prefsC.reconfigure(prefsExt())] });
  });
</script>

<div class="editor" bind:this={host}></div>

<style>
  .editor {
    position: absolute;
    inset: 0;
    user-select: text;
    cursor: text;
  }
  .editor :global(.cm-editor) {
    height: 100%;
  }
</style>

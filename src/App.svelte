<script lang="ts">
  import { onMount } from "svelte";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import TitleBar from "./components/TitleBar.svelte";
  import Rail from "./components/Rail.svelte";
  import Sidebar from "./components/Sidebar.svelte";
  import TabStrip from "./components/TabStrip.svelte";
  import EditorArea from "./components/EditorArea.svelte";
  import StatusBar from "./components/StatusBar.svelte";
  import QuickPick from "./components/QuickPick.svelte";
  import Dialog from "./components/Dialog.svelte";
  import Notes from "./components/Notes.svelte";
  import { handleKey } from "./lib/commands/registry.svelte";
  import { dialog, quickPick } from "./lib/ui/overlays.svelte";
  import { layout, loadAppState, persistNow, requestQuit, schedulePersist, setZoom } from "./lib/app.svelte";
  import { autoSaveAll, handleExternalChange, openPath, restoreTabs, savedHooks, setRecentFiles, tabsState } from "./lib/tabs/tabs.svelte";
  import { initSessions } from "./lib/sessions/sessions.svelte";
  import { restoreRememberedViews } from "./lib/markdown/views.svelte";
  import { appReady, benchConfig, benchReport, launchPaths, onFileChanged, onLaunch, quit, basename, statFile, takePendingLaunches, type Launch } from "./lib/ipc/files";
  import { codeLineHeight, settings, reloadSettings } from "./lib/settings.svelte";
  import { applyTheme, reloadColorOverrides } from "./lib/theme/runtime.svelte";
  import { applyFilters, workspace, openFolder } from "./lib/workspace/workspace.svelte";
  import { expandedList, restoreExpanded, tree } from "./lib/workspace/tree.svelte";
  import { git, initGit, scheduleRefresh as scheduleGitRefresh } from "./lib/git/git.svelte";
  import { terminals } from "./lib/terminal/terminals.svelte";
  import type { Component } from "svelte";

  // The terminal panel (and xterm.js) load the first time it opens, then stay mounted.
  let TerminalPanel = $state<Component | null>(null);
  $effect(() => {
    if (terminals.loaded && !TerminalPanel) void import("./components/TerminalPanel.svelte").then((m) => (TerminalPanel = m.default));
  });

  let ready = false;

  // Files dragged in from Explorer (or anywhere) open as tabs; a dropped folder becomes the
  // workspace. Tauri's native handler supplies the full paths, which HTML drag events don't.
  let dropping = $state(false);
  async function openDropped(paths: string[]) {
    let folder: string | null = null;
    for (const p of paths) {
      const st = await statFile(p).catch(() => null);
      if (!st?.exists) continue;
      if (st.isDir) folder ??= p;
      else await openPath(p);
    }
    if (folder) await openFolder(folder);
  }
  let firstPaintWaiters: ((id: string) => void)[] = [];

  function onPainted(tabId: string) {
    const waiters = firstPaintWaiters;
    firstPaintWaiters = [];
    for (const w of waiters) w(tabId);
    markReady();
  }

  function markReady() {
    if (ready) return;
    ready = true;
    requestAnimationFrame(() => appReady());
  }

  function onKeyDown(e: KeyboardEvent) {
    if (dialog.current) return; // the dialog owns the keyboard
    if (quickPick.current && ["ArrowUp", "ArrowDown", "Enter", "Escape", "Tab", "PageUp", "PageDown"].includes(e.key)) return;
    handleKey(e, !!(e.target as Element | null)?.closest?.(".terminal-panel .xterm"));
  }

  /** Restart test phases: they run after the normal startup restore, not instead of it. */
  let afterRestore: { phase: "write" | "verify"; dir: string } | null = null;

  async function runBench() {
    const cfg = await benchConfig().catch(() => null);
    if (!cfg) return false;
    if ((cfg.scenario === "hotexit-write" || cfg.scenario === "hotexit-verify") && cfg.workspace) {
      afterRestore = { phase: cfg.scenario.slice(8) as "write" | "verify", dir: cfg.workspace };
      return false;
    }
    if (cfg.scenario === "open-large" && cfg.file) {
      const t0 = performance.now();
      const painted = new Promise<string>((r) => firstPaintWaiters.push(r));
      await openPath(cfg.file);
      await painted;
      const firstPaintMs = performance.now() - t0;
      await benchReport({ scenario: cfg.scenario, firstPaintMs, file: basename(cfg.file) });
      await quit();
      return true;
    }
    if (["workspace", "inquire", "acquire"].includes(cfg.scenario) && cfg.workspace) {
      const sc = await import("./lib/bench/scenarios");
      const fn = { workspace: sc.benchWorkspace, inquire: sc.benchInquire, acquire: sc.benchAcquire }[cfg.scenario as "workspace"];
      // Show the window first: a hidden WebView2 throttles animation frames.
      markReady();
      await new Promise((r) => setTimeout(r, 300));
      let report: object;
      try {
        report = await fn(cfg.workspace);
      } catch (e) {
        report = { error: String(e) };
      }
      await benchReport({ scenario: cfg.scenario, ...report, readyEpochMs: Date.now() });
      // The workspace scenario stays open so the harness can measure memory, then kills it.
      if (cfg.scenario !== "workspace") await quit();
      return true;
    }
    if (["pdf-js", "pdf-js-open", "html-preview"].includes(cfg.scenario) && cfg.file) {
      const { benchDocView } = await import("./lib/bench/scenarios");
      markReady();
      await new Promise((r) => setTimeout(r, 300));
      let report: object;
      try {
        report = await benchDocView(cfg.scenario as "pdf-js", cfg.file);
      } catch (e) {
        report = { error: String(e) };
      }
      await benchReport({ scenario: cfg.scenario, ...report });
      return true; // stays open for the memory reading
    }
    if (cfg.scenario === "terminal") {
      markReady();
      await new Promise((r) => setTimeout(r, 300));
      const t = await import("./lib/terminal/terminals.svelte");
      const t0 = performance.now();
      let report: object;
      try {
        await t.toggleTerminal();
        const x = await import("./lib/terminal/xterm");
        const key = t.terminals.active;
        // First output: the shell's prompt (or banner) drawn in the terminal.
        while (!x.bufferText(key).trim()) {
          if (performance.now() - t0 > 30000) throw new Error("no output from the shell in 30 s");
          await new Promise((r) => setTimeout(r, 10));
        }
        report = { firstOutputMs: performance.now() - t0, shell: t.terminals.tabs[0]?.title };
      } catch (e) {
        report = { error: String(e) };
      }
      await benchReport({ scenario: cfg.scenario, ...report });
      return true; // stays open for the memory reading
    }
    if (cfg.scenario.startsWith("shot-") && cfg.workspace) {
      const { shot } = await import("./lib/bench/scenarios");
      markReady();
      await shot(cfg.scenario.slice(5), cfg.workspace, (cfg.file ?? "").split(",").filter(Boolean));
      return true;
    }
    if (cfg.scenario === "smoke" && cfg.workspace) {
      const { runSmoke } = await import("./lib/bench/smoke");
      let report: object;
      try {
        report = await runSmoke(cfg.workspace);
      } catch (e) {
        report = { error: String(e) };
      }
      await benchReport({ scenario: "smoke", ...report });
      await quit();
      return true;
    }
    return cfg.scenario === "startup" || cfg.scenario === "idle";
  }

  onMount(() => {
    const unlisteners: (() => void)[] = [];
    initGit();
    window.addEventListener("keydown", onKeyDown, true);
    unlisteners.push(() => window.removeEventListener("keydown", onKeyDown, true));

    savedHooks.add((path) => {
      const name = basename(path).toLowerCase();
      if (git.repo) scheduleGitRefresh(120);
      if (name === "settings.json" && path.toLowerCase().includes("com.fontaine.editor")) reloadSettings().then(applyTheme);
      if (name === "colors.json" && path.toLowerCase().includes("com.fontaine.editor")) reloadColorOverrides();
      // The live HTML preview window follows saves (it shows the file as saved).
      if (/\.x?html?$/.test(name)) void import("./lib/ipc/markdown").then((m) => m.reloadLiveHtmlPreview(path).catch(() => {}));
    });

    // Right-click "Open with Fontaine" while Fontaine is already open lands here, in this window.
    // Registered before the startup restore; Rust holds hand-offs until `takePendingLaunches`.
    const listening = onLaunch(async (l) => {
      if (l.folder) await openFolder(l.folder);
      for (const p of l.files) await openPath(p);
    }).then((u) => void unlisteners.push(u));

    (async () => {
      const bench = await runBench();
      let savedWorkspace: { root: string | null; expanded: string[] } | undefined;
      let launch: Launch | null = null;
      if (!bench) {
        const saved = await loadAppState();
        if (saved?.layout) Object.assign(layout, { ...saved.layout, zoom: 1 });
        if (saved?.workspace?.recent) workspace.recent = saved.workspace.recent;
        setRecentFiles(saved?.recentFiles ?? []);
        restoreRememberedViews(saved?.markdownViews);
        // The active session holds the tabs (notes and unsaved changes included) and the folder.
        const session = await initSessions(saved);
        savedWorkspace = session.workspace;
        await restoreTabs(session);
        launch = await launchPaths().catch(() => null);
        // Hand-offs that arrived while this window was starting (several files opened from
        // Explorer at once): taken only now, so the restore above can't reorder or replace them.
        // From here on, new hand-offs arrive through `onLaunch`, which is already listening.
        await listening;
        for (const l of await takePendingLaunches().catch(() => [])) {
          launch = { files: [...(launch?.files ?? []), ...l.files], folder: l.folder ?? launch?.folder ?? null };
        }
        for (const p of launch?.files ?? []) await openPath(p);
      }
      // No document to paint (empty window): ready now.
      if (!tabsState.activeId) markReady();
      else setTimeout(markReady, 1500); // never stay hidden if a restore stalls
      // The folder reopens after the window is up: its walk and watcher never delay first paint.
      // A folder on the command line ("Open folder in Fontaine") replaces the saved one.
      const root = launch?.folder ?? savedWorkspace?.root;
      if (root) {
        const expandedDirs = launch?.folder ? [] : (savedWorkspace?.expanded ?? []);
        requestAnimationFrame(() =>
          setTimeout(async () => {
            if (await openFolder(root)) await restoreExpanded(expandedDirs);
          }, 0),
        );
      }
      if (afterRestore) {
        const { hotExitScenario } = await import("./lib/bench/hotexit");
        await hotExitScenario(afterRestore.phase, afterRestore.dir, benchReport);
      }
    })();

    onFileChanged((e) => handleExternalChange(e.path, e.removed)).then((u) => unlisteners.push(u));
    getCurrentWebview()
      .onDragDropEvent((e) => {
        const d = e.payload;
        if (d.type === "enter" || d.type === "over") dropping = true;
        else if (d.type === "leave") dropping = false;
        else {
          dropping = false;
          void openDropped(d.paths);
        }
      })
      .then((u) => unlisteners.push(u));
    getCurrentWindow()
      .onCloseRequested((e) => {
        e.preventDefault();
        requestQuit();
      })
      .then((u) => unlisteners.push(u));
    const onBlur = () => settings.autoSave === "onFocusChange" && void autoSaveAll();
    window.addEventListener("blur", onBlur);
    unlisteners.push(() => window.removeEventListener("blur", onBlur));
    // Ctrl + wheel zooms the whole window (mouseWheelZoom). Deltas add up so a touchpad's many
    // small steps zoom at the same pace as a mouse's notches.
    let wheel = 0;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey || !settings.mouseWheelZoom) return;
      e.preventDefault();
      wheel += e.deltaY;
      if (Math.abs(wheel) < 50) return;
      setZoom(layout.zoom + (wheel < 0 ? 0.1 : -0.1));
      wheel = 0;
    };
    window.addEventListener("wheel", onWheel, { passive: false, capture: true });
    unlisteners.push(() => window.removeEventListener("wheel", onWheel, true));
    const onHide = () => document.visibilityState === "hidden" && persistNow();
    document.addEventListener("visibilitychange", onHide);
    unlisteners.push(() => document.removeEventListener("visibilitychange", onHide));
    return () => unlisteners.forEach((u) => u());
  });

  // Persist open tabs, active tab and layout whenever they change.
  $effect(() => {
    void tabsState.tabs.map((t) => [t.path, t.pinned, t.dirty, t.noteId]);
    void tabsState.activeId;
    void layout.sidebarVisible;
    void layout.view;
    void workspace.root;
    void workspace.recent.length;
    void tree.version;
    schedulePersist();
  });

  $effect(() => {
    document.documentElement.dataset.density = settings.density;
  });

  // The code font (editor, Markdown code, terminal fallback) follows the editor font settings.
  $effect(() => {
    const root = document.documentElement;
    const f = settings.editorFontFamily.trim();
    if (f) root.style.setProperty("--f-code-font", f);
    else root.style.removeProperty("--f-code-font");
    root.style.setProperty("--f-code-size", `${settings.editorFontSize}px`);
    root.style.setProperty("--f-code-lh", `${codeLineHeight(settings.editorFontSize, settings.editorLineHeight)}px`);
    root.style.setProperty("--f-code-ligatures", settings.editorFontLigatures ? "normal" : "none");
    root.dataset.currentLine = settings.highlightCurrentLine ? "on" : "off";
  });

  // Fontaine starts at the base zoom, and changing the setting moves the window to it; Ctrl+= and
  // Ctrl+- step from there and Ctrl+0 comes back.
  let lastBase = 100;
  $effect(() => {
    const base = settings.baseZoom;
    if (base !== lastBase) setZoom(base / 100);
    lastBase = base;
  });

  // Changing what to hide (Follow .gitignore, Files to Hide) reopens the folder with the new
  // filters, keeping the Explorer's open folders. Debounced: the patterns are typed.
  let filterTimer: ReturnType<typeof setTimeout> | undefined;
  $effect(() => {
    void settings.filesUseGitignore;
    void settings.filesExclude;
    clearTimeout(filterTimer);
    filterTimer = setTimeout(async () => {
      const root = workspace.root;
      if (!root || !(await applyFilters())) return;
      const open = expandedList();
      if (await openFolder(root)) await restoreExpanded(open);
    }, 500);
  });

  // Markdown's reading column (live view and preview; the preview's shadow root inherits it).
  $effect(() => {
    document.documentElement.style.setProperty("--f-md-measure", settings.markdownFullWidth ? "none" : "96rem");
  });

  // Left edge of the editor pane. Set on the root because overlays render outside `.app`; the
  // Acquire/palette drawer centres itself on the editor pane, as in the approved sketch.
  $effect(() => {
    const sidebar = layout.sidebarVisible ? settings.sidebarWidth : 0;
    document.documentElement.style.setProperty("--f-editor-left", `calc(var(--f-rail-w) + ${sidebar}px)`);
  });
</script>

<div class="app">
  <TitleBar />
  <div class="body">
    <Rail />
    {#if layout.sidebarVisible}<Sidebar />{/if}
    <main class="main">
      <!-- Like VS Code: the strip only exists while something is open. -->
      {#if tabsState.tabs.length > 0}<TabStrip />{/if}
      <EditorArea {onPainted} />
      {#if TerminalPanel}<TerminalPanel />{/if}
      {#if dropping}<div class="drop" aria-hidden="true"><span>Drop to open</span></div>{/if}
    </main>
  </div>
  <StatusBar />
</div>

{#if quickPick.current}
  {#key quickPick.key}
    <QuickPick opts={quickPick.current} />
  {/key}
{/if}
{#if dialog.current}<Dialog />{/if}
<Notes />

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
    --f-overlay-top: calc(var(--f-title-h) + var(--f-tabs-h) + 8px);
  }
  .body {
    display: flex;
    flex: 1;
    min-height: 0;
  }
  .main {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
    background: var(--f-paper);
    position: relative;
  }
  /* While files are dragged over the window: the editor area is the target. */
  .drop {
    position: absolute;
    inset: 0;
    display: grid;
    place-items: center;
    background: color-mix(in srgb, var(--f-paper) 72%, transparent);
    outline: 2px dashed var(--f-focus);
    outline-offset: -8px;
    pointer-events: none;
    z-index: 20;
  }
  .drop span {
    padding: 6px 14px;
    border-radius: 4px;
    background: var(--f-chrome-2);
    color: var(--f-chrome-fg);
    font-weight: 600;
  }
</style>

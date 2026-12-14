/**
 * M2 benchmark scenarios (FONTAINE_BENCH=workspace|inquire|acquire, FONTAINE_BENCH_WORKSPACE=dir),
 * run in the release build by scripts/bench/bench.ps1. Timings are full round trips: IPC, Rust,
 * and the DOM update the user sees. Loaded lazily; never part of the startup chunk.
 */
import { tick } from "svelte";
import { openFolder, workspace } from "../workspace/workspace.svelte";
import { firstRustMs, inquire, runSearch } from "../workspace/inquire.svelte";
import { acquireQuery, absPath } from "../ipc/workspace";
import { openPath } from "../tabs/tabs.svelte";
import { openAcquire, layout, pickLanguage, pickTheme } from "../app.svelte";
import { closeQuickPick } from "../ui/overlays.svelte";

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];

async function until(cond: () => boolean, timeoutMs = 60000) {
  const t0 = performance.now();
  while (!cond()) {
    if (performance.now() - t0 > timeoutMs) throw new Error("timed out");
    await new Promise((r) => setTimeout(r, 10));
  }
}

async function openIndexed(dir: string) {
  const t0 = performance.now();
  if (!(await openFolder(dir))) throw new Error(`could not open ${dir}`);
  await until(() => !workspace.indexing && workspace.indexed > 0);
  return { indexMs: performance.now() - t0, indexed: workspace.indexed };
}

/** Workspace memory: 50k files indexed, explorer showing, 10 tabs open. */
export async function benchWorkspace(dir: string) {
  const { indexMs, indexed } = await openIndexed(dir);
  const r = await acquireQuery("file0", 10);
  for (const h of r?.hits ?? []) await openPath(absPath(workspace.root!, h.path));
  layout.view = "explorer";
  layout.sidebarVisible = true;
  await frame();
  return { indexMs, indexed, tabs: r?.hits.length ?? 0 };
}

/** Inquire: time from starting a search to its first results painted, per query (median of runs). */
export async function benchInquire(dir: string) {
  await openFolder(dir);
  layout.view = "inquire";
  layout.sidebarVisible = true;
  await frame();
  const queries: { name: string; pattern: string; regex?: boolean }[] = [
    { name: "rare", pattern: "fontaineNeedle" },
    { name: "common", pattern: "compute" },
    { name: "regex", pattern: "helper[0-6]\\(scaled\\)", regex: true },
  ];
  const out: Record<string, { firstMs: number; firstRuns: number[]; eventRuns: number[]; rustRuns: number[]; totalMs: number; matches: number }> = {};
  for (const q of queries) {
    const firsts: number[] = [];
    const eventRuns: number[] = [];
    const rustRuns: number[] = [];
    let totalMs = 0;
    for (let run = 0; run < 5; run++) {
      inquire.pattern = q.pattern;
      inquire.regex = !!q.regex;
      const t0 = performance.now();
      await runSearch(); // resolves on the first batch (or the end)
      await tick(); // results rows are in the DOM
      firsts.push(performance.now() - t0);
      eventRuns.push(inquire.firstMs ?? -1);
      rustRuns.push(firstRustMs ?? -1);
      await frame();
      await until(() => inquire.status !== "searching");
      totalMs = inquire.elapsedMs;
    }
    out[q.name] = { firstMs: median(firsts), firstRuns: firsts, eventRuns, rustRuns, totalMs, matches: inquire.matchCount };
  }
  // The headline number: the worst query's median.
  const firstResultMs = Math.max(...Object.values(out).map((o) => o.firstMs));
  return { firstResultMs, queries: out };
}

/**
 * Acquire: per keystroke, from the input event until the new cards are in the DOM. The wait for
 * the next vsync is excluded (it is alignment, not work).
 */
export async function benchAcquire(dir: string) {
  const { indexed } = await openIndexed(dir);
  const typed = ["pkg12 mod07 file4", "computefile", "src/module1"];
  const times: number[] = [];
  for (const text of typed) {
    openAcquire();
    await tick();
    await frame();
    const input = document.querySelector<HTMLInputElement>(".drawer input");
    if (!input) throw new Error("Acquire input not found");
    for (let i = 1; i <= text.length; i++) {
      const q = text.slice(0, i);
      const rendered = new Promise<void>((resolve) => {
        const on = (e: Event) => {
          if ((e as CustomEvent).detail === q) {
            window.removeEventListener("fontaine:quickpick-rendered", on);
            resolve();
          }
        };
        window.addEventListener("fontaine:quickpick-rendered", on);
      });
      const t0 = performance.now();
      input.value = q;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      await rendered; // fires after the cards are in the DOM (Svelte tick)
      times.push(performance.now() - t0);
      await frame();
    }
    closeQuickPick();
    await frame();
  }
  return { indexed, keystrokes: times.length, p50Ms: median(times), p95Ms: pct(times, 95), maxMs: Math.max(...times), runs: times };
}

/**
 * Dev aid, not a benchmark: opens a folder and a few files, then leaves the app on one view for a
 * screenshot (scripts/dev/shot.ps1). `view` is the part after `shot-` in FONTAINE_BENCH.
 */
export async function shot(view: string, dir: string, files: string[]) {
  await openIndexed(dir);
  for (const f of files) await openPath(absPath(workspace.root!, f));
  layout.sidebarVisible = true;
  layout.view = view === "inquire" ? "inquire" : "explorer";
  if (view === "sessions") {
    // Run with FONTAINE_DATA_DIR set: this writes sessions and notes to the profile.
    const ss = await import("../sessions/sessions.svelte");
    const { newUntitled } = await import("../tabs/tabs.svelte");
    await ss.initSessions(null);
    await ss.saveSessionAs("Fontaine M4");
    await ss.newSession("Scratch");
    newUntitled("shopping: coffee, paper");
    const m4 = ss.sessions.list.find((x) => x.name === "Fontaine M4")!;
    await ss.switchSession(m4.id);
    layout.view = "sessions";
  }
  await frame();
  if (view === "inquire") {
    inquire.pattern = "workspace.root";
    await runSearch();
    await until(() => inquire.status !== "searching");
  } else if (view === "focus") {
    // Programmatic focus with no pointer input yet counts as keyboard focus (:focus-visible).
    await until(() => !!document.querySelector(".tree .row"), 8000);
    document.querySelector<HTMLElement>(".tree")?.focus();
  } else if (view === "acquire") {
    openAcquire("tabsvel");
  } else if (view === "terminal") {
    // Two terminals; the active one shows real colour output (git log and status).
    const t = await import("../terminal/terminals.svelte");
    const x = await import("../terminal/xterm");
    await t.newTerminal("pwsh");
    await t.newTerminal("cmd");
    const key = t.terminals.active;
    await until(() => x.ptyOf(key) !== null, 10000);
    await new Promise((r) => setTimeout(r, 400));
    x.typeInto(key, "git -c color.ui=always log --oneline --decorate -8 & git -c color.ui=always status -sb\r");
    await new Promise((r) => setTimeout(r, 2000));
  } else if (view === "settings") {
    const { run } = await import("../commands/registry.svelte");
    run("pref.settings");
  } else if (view === "theme") {
    await pickTheme();
  } else if (view === "language") {
    pickLanguage();
  } else if (view === "scm" || view.startsWith("diff") || view === "gutter") {
    // Read-only views of a real repository's changes (run on a repo with uncommitted work).
    const g = await import("../git/git.svelte");
    await until(() => !!g.git.status, 15000);
    if (view === "scm") {
      layout.view = "scm";
    } else if (view === "gutter") {
      await until(() => !!document.querySelector(".cm-git-gutter .cm-git-mark"), 8000);
      const mark = document.querySelector<HTMLElement>(".cm-git-gutter .cm-git-mark")!;
      const r = mark.getBoundingClientRect();
      mark.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: r.left + 1, clientY: r.top + r.height / 2, button: 0 }));
    } else {
      const { updateSettings } = await import("../settings.svelte");
      updateSettings({ diffInline: view === "diff-inline" });
      const { openDiff } = await import("../git/actions");
      const e = g.entryAt(absPath(workspace.root!, files[0]));
      if (e) openDiff(e, "worktree");
      layout.view = "scm";
    }
  } else if (view.startsWith("md-")) {
    // md-live, md-split, md-preview: the active (last opened) Markdown file in that view.
    // md-live-click also clicks 100px into the last line of the first drawn code block, which
    // should show its source with the cursor there (the status bar shows where).
    const { setView } = await import("../markdown/views.svelte");
    const { activeTab } = await import("../tabs/tabs.svelte");
    const tab = activeTab();
    const click = view === "md-live-click";
    if (tab) setView(tab, (click ? "live" : view.slice(3)) as "live" | "split" | "preview");
    if (click) {
      await until(() => !!document.querySelector(".cm-md-codeline"), 8000);
      const line = [...document.querySelectorAll<HTMLElement>(".cm-md-codeblock")][0].querySelectorAll<HTMLElement>(".cm-md-codeline");
      const r = line[line.length - 1].getBoundingClientRect();
      const at = { bubbles: true, clientX: r.left + 100, clientY: r.top + r.height / 2, button: 0 };
      document.elementFromPoint(at.clientX, at.clientY)?.dispatchEvent(new MouseEvent("mousedown", at));
    }
  }
}

/**
 * M5b document views: open a PDF or an HTML file in preview and
 * report the time to the first painted page. pdf.js then scrolls through the whole document, so the
 * memory reading (taken by the harness while the app stays open) includes whatever paging leaves
 * behind, not just page one.
 */
export async function benchDocView(kind: "pdf-js" | "pdf-js-open" | "html-preview", file: string) {
  const t0 = performance.now();
  if (kind === "html-preview") {
    const { setView } = await import("../markdown/views.svelte");
    const { activeTab } = await import("../tabs/tabs.svelte");
    await openPath(file);
    const tab = activeTab()!;
    setView(tab, "preview");
    try {
      await until(() => !!document.querySelector(".preview")?.shadowRoot?.querySelector(".html-body"), 20000);
    } catch {
      const host = document.querySelector(".preview");
      throw new Error(`no preview: loaded=${tab.loaded} lang=${tab.languageId} view=${tab.mdView} large=${tab.large} host=${!!host} shadow=${!!host?.shadowRoot} html=${host?.shadowRoot?.innerHTML.slice(0, 200)}`);
    }
    await frame();
    return { firstPaintMs: performance.now() - t0 };
  }
  const painted = new Promise<{ ms: number; pages: number }>((r) =>
    window.addEventListener("fontaine:pdf-painted", (e) => r((e as CustomEvent).detail), { once: true }),
  );
  await openPath(file);
  const first = await painted;
  const firstPaintMs = performance.now() - t0;
  let scrollMs = 0;
  if (kind === "pdf-js") {
    const scroller = document.querySelector<HTMLElement>(".pdf .scroll")!;
    const s0 = performance.now();
    while (scroller.scrollTop + scroller.clientHeight < scroller.scrollHeight - 2) {
      scroller.scrollTop += scroller.clientHeight;
      await frame();
      await new Promise((r) => setTimeout(r, 30));
    }
    scrollMs = performance.now() - s0;
    scroller.scrollTop = 0;
    await new Promise((r) => setTimeout(r, 500));
  } else {
    await new Promise((r) => setTimeout(r, 1500)); // neighbours render
  }
  // Only with --js-flags=--expose-gc (bench.ps1 -WebviewArgs): separates garbage from retention.
  const gc = (window as unknown as { gc?: () => void }).gc;
  if (gc) for (let n = 0; n < 3; n++) (gc(), await new Promise((r) => setTimeout(r, 200)));
  const canvases = [...document.querySelectorAll<HTMLCanvasElement>(".pdf canvas")];
  const canvasMB = canvases.reduce((n, c) => n + (c.width * c.height * 4) / 2 ** 20, 0);
  return { firstPaintMs, scrollMs, pages: first.pages, canvases: canvases.length, canvasMB, dpr: window.devicePixelRatio, gc: !!gc };
}

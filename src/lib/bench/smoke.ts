/**
 * End-to-end smoke scenario, run inside the real release build by scripts/test/smoke.ps1
 * (FONTAINE_BENCH=smoke, FONTAINE_BENCH_WORKSPACE=<fixture dir>). Each step drives the app through
 * the same code paths the UI uses (tabs store, the live EditorView, saving); the runner then checks
 * the bytes on disk. Loaded with a dynamic import so it never touches the startup chunk.
 */
import { editorRef } from "../app.svelte";
import { copyFile, loadJson, saveFile } from "../ipc/files";
import { setView } from "../markdown/views.svelte";
import { activeTab, getDocState, openPath, retargetTabs, saveTab, saveWithEncoding, setEol, tabsState, type Tab } from "../tabs/tabs.svelte";
import { openFolder, workspace } from "../workspace/workspace.svelte";
import { inquire, results, runSearch } from "../workspace/inquire.svelte";
import { acquireQuery, createFile, deletePaths, inquireReplace, renamePath } from "../ipc/workspace";
import { languageC } from "../editor/setup";
import { settings, updateSettings } from "../settings.svelte";
import { run } from "../commands/registry.svelte";
import { importedThemes, importThemeFile, removeImportedTheme, setActiveTheme, themeNames, themeState } from "../theme/runtime.svelte";
import { baseText, discard, entryAt, git, remote, staged, stash, switchBranch } from "../git/git.svelte";
import { commitWith, openDiff } from "../git/actions";
import { closeTab } from "../tabs/tabs.svelte";
import { dialog, notes } from "../ui/overlays.svelte";
import { layout } from "../app.svelte";

interface Step {
  name: string;
  ok: boolean;
  detail?: string;
}

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

async function until(cond: () => boolean, what: string, timeoutMs = 5000) {
  const t0 = performance.now();
  while (!cond()) {
    if (performance.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await frame();
  }
}

/** Opens a fixture and waits until the live editor shows it. */
async function open(dir: string, name: string): Promise<Tab> {
  await openPath(`${dir}\\${name}`);
  const tab = activeTab()!;
  await until(() => tab.loaded && (tab.binary || editorRef.view?.state === getDocState(tab.id)), `${name} in the editor`);
  return activeTab()!;
}

/** Types at the end of the document through the live view, as a keystroke would. */
function append(text: string) {
  const view = editorRef.view!;
  view.dispatch({ changes: { from: view.state.doc.length, insert: text }, userEvent: "input.type" });
}

function check(cond: boolean, detail: string) {
  if (!cond) throw new Error(detail);
}

export async function runSmoke(dir: string): Promise<{ steps: Step[] }> {
  const steps: Step[] = [];
  const step = async (name: string, fn: () => Promise<void>) => {
    // A step that waits on something that never comes (a dialog nobody answers) fails, not hangs.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const limit = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new Error("step took over 20 s")), 20000)));
    try {
      await Promise.race([fn(), limit]);
      steps.push({ name, ok: true });
    } catch (e) {
      steps.push({ name, ok: false, detail: String(e) });
      // Close anything the failed step left open so later steps start clean.
      dialog.current?.resolve(dialog.current.cancelValue);
    } finally {
      clearTimeout(timer);
    }
  };

  await step("crlf-edit-save", async () => {
    const tab = await open(dir, "crlf.txt");
    check(tab.eol === "crlf" && tab.encoding === "utf-8", `detected ${tab.encoding}/${tab.eol}`);
    append("three\r\n");
    check(tab.dirty, "edit did not mark the tab dirty");
    check(await saveTab(tab.id), "save failed");
    check(!tab.dirty, "still dirty after save");
  });

  await step("bom-edit-save", async () => {
    const tab = await open(dir, "bom.txt");
    check(tab.bom && tab.encoding === "utf-8", `detected ${tab.encoding} bom=${tab.bom}`);
    append("more\n");
    check(await saveTab(tab.id), "save failed");
  });

  await step("cp1252-edit-save", async () => {
    const tab = await open(dir, "cp1252.txt");
    check(tab.encoding === "windows-1252", `detected ${tab.encoding}`);
    check(editorRef.view!.state.doc.toString().startsWith("café"), "decoded text wrong");
    append("naïve\r\n");
    check(await saveTab(tab.id), "save failed");
  });

  await step("eol-change-save", async () => {
    const tab = await open(dir, "lf.txt");
    check(tab.eol === "lf", `detected ${tab.eol}`);
    setEol(tab.id, "crlf", editorRef.view!);
    check(tab.dirty, "EOL change did not mark the tab dirty");
    check(await saveTab(tab.id), "save failed");
  });

  await step("encoding-change-save", async () => {
    const tab = await open(dir, "to-utf16.txt");
    saveWithEncoding(tab.id, "utf-16le", true);
    check(await saveTab(tab.id), "save failed");
  });

  await step("unchanged-save-noop", async () => {
    const tab = await open(dir, "untouched.txt");
    check(await saveTab(tab.id), "save failed");
  });

  await step("binary-refused", async () => {
    const tab = await open(dir, "binary.bin");
    check(tab.binary, "binary file was opened as text");
  });

  await step("external-change-reloads", async () => {
    const tab = await open(dir, "external.txt");
    // Another program replaces the file; the watcher should reload the clean tab.
    await copyFile(`${dir}\\external-new.txt`, `${dir}\\external.txt`);
    await until(() => getDocState(tab.id)?.sliceDoc() === "changed outside\n", "reload after external change");
  });

  await step("dirty-external-change-conflicts", async () => {
    const tab = await open(dir, "conflict.txt");
    append("mine\n");
    await copyFile(`${dir}\\external-new.txt`, `${dir}\\conflict.txt`);
    await until(() => tab.conflict === "changed", "conflict banner state");
    check(getDocState(tab.id)!.sliceDoc().endsWith("mine\n"), "unsaved edit was lost");
  });

  check(tabsState.tabs.length >= 9, "tabs missing");

  /* ---- M2: workspace, Acquire, Inquire, explorer operations ---- */
  await step("workspace-index", async () => {
    check(await openFolder(dir), "openFolder failed");
    await until(() => !workspace.indexing && workspace.indexed >= 10, "index to finish", 15000);
  });

  await step("acquire-finds-file", async () => {
    const r = await acquireQuery("cp1252");
    check(!!r && r.hits[0]?.path === "cp1252.txt", `top hit was ${r?.hits[0]?.path}`);
  });

  await step("inquire-finds-matches", async () => {
    inquire.pattern = "replace-me";
    inquire.regex = false;
    await runSearch();
    await until(() => inquire.status === "done", "search to finish");
    check(inquire.matchCount === 3 && results.length === 2, `got ${inquire.matchCount} matches in ${results.length} files`);
  });

  await step("inquire-replace", async () => {
    const report = await inquireReplace({ pattern: "replace-me", regex: false, matchCase: false, wholeWord: false, include: "", exclude: "" }, "done", [
      { path: "replace-a.txt", skip: [] },
      { path: "replace-b.txt", skip: [1] },
    ]);
    check(report.filesChanged === 2 && report.replacements === 2, JSON.stringify(report));
  });

  await step("explorer-create-rename-delete", async () => {
    const p = (...parts: string[]) => [dir, ...parts].join("\\");
    await createFile(p("made", "new.txt"));
    await renamePath(p("made", "new.txt"), p("made", "renamed.txt"));
    await openPath(p("lf.txt"));
    await renamePath(p("lf.txt"), p("made", "lf-moved.txt"));
    retargetTabs(p("lf.txt"), p("made", "lf-moved.txt"));
    check(tabsState.tabs.some((t) => t.path?.endsWith("lf-moved.txt")), "open tab did not follow the move");
    await deletePaths([p("binary.bin")], true);
    // The watcher removes deleted files from the index.
    await new Promise((r) => setTimeout(r, 400));
    const gone = await acquireQuery("binary.bin");
    check(!gone?.hits.some((h) => h.path === "binary.bin"), "deleted file still in the index");
    const added = await acquireQuery("renamed");
    check(!!added?.hits.some((h) => h.path === "made/renamed.txt"), "new file not in the index");
  });

  /* ---- M3: languages and themes ---- */
  await step("language-detected-and-loaded", async () => {
    const tab = await open(dir, "sample.ts");
    check(tab.language === "TypeScript", `status label was ${tab.language}`);
    // The pack loads lazily after the tab shows; wait for the language compartment to fill.
    await until(() => {
      const ext = languageC.get(editorRef.view!.state);
      return !!ext && !(Array.isArray(ext) && ext.length === 0);
    }, "TypeScript support to load");
  });

  await step("theme-import-apply-remove", async () => {
    const name = await importThemeFile(`${dir}\\theme-ext\\themes\\paper.json`);
    check(name === "Smoke Paper", `imported name was ${name}`);
    updateSettings({ theme: name });
    await setActiveTheme();
    check(themeState.active?.type === "light", `type was ${themeState.active?.type}`);
    const paper = getComputedStyle(document.documentElement).getPropertyValue("--f-paper").trim().toLowerCase();
    check(paper === "#fffdf5", `--f-paper was ${paper}`);
    const entry = importedThemes().find((t) => t.name === name);
    check(!!entry, "imported theme not listed");
    await removeImportedTheme(entry!);
    updateSettings({ theme: "system" });
    await setActiveTheme();
    check(!themeNames().includes(name), "removed theme still listed");
  });

  // The way a person changes theme: the command opens the picker, they type and press Enter. The
  // theme must apply at once and the choice must reach settings.json.
  await step("theme-picker-applies-and-saves", async () => {
    const pick = async (name: string) => {
      run("view.theme");
      let input: HTMLInputElement | null = null;
      await until(() => (input = document.querySelector<HTMLInputElement>('.drawer input[aria-label="Theme"]')) !== null, "the theme picker");
      input!.value = name;
      input!.dispatchEvent(new Event("input", { bubbles: true }));
      await new Promise((r) => requestAnimationFrame(() => r(null)));
      const rowsShown = [...document.querySelectorAll(".drawer .card .name")].map((e) => e.textContent).join(", ");
      const errors: string[] = [];
      const origError = console.error;
      console.error = (...args: unknown[]) => (errors.push(args.map(String).join(" ")), origError(...args));
      try {
        input!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", bubbles: true, cancelable: true }));
        await until(() => themeState.active?.name === name, "the theme").catch(() => {
          const open = !!document.querySelector(".drawer");
          throw new Error(`${name} didn't apply: picker ${open ? "still open" : "closed"}, settings.theme=${settings.theme}, active=${themeState.active?.name}, rows=[${rowsShown}], errors=[${errors.join(" | ")}]`);
        });
      } finally {
        console.error = origError;
      }
    };
    await pick("Light Modern");
    check(settings.theme === "Light Modern", `settings.theme was ${settings.theme}`);
    const paper = getComputedStyle(document.documentElement).getPropertyValue("--f-paper").trim().toLowerCase();
    check(paper === "#ffffff", `--f-paper was ${paper}`);
    await new Promise((r) => setTimeout(r, 600));
    const saved = await loadJson<{ theme?: string }>("settings");
    check(saved?.theme === "Light Modern", `settings.json theme was ${saved?.theme}`);
    await pick("Fontaine Dark");
    updateSettings({ theme: "system" });
    await setActiveTheme();
  });

  /* ---- M5: Markdown ---- */
  // Byte-identical round trip: each fixture is opened, shown live with the cursor visiting every
  // line (each line's syntax is revealed and hidden again), a task ticked and unticked, shown
  // split and as a preview, then its text is encoded back exactly as Save would write it, to
  // `<name>.out`. The runner compares those bytes with the original file.
  for (const name of ["md-lists.md", "md-crlf-bom.md", "md-tables.md", "md-mixed.md", "md-notrail.md"]) {
    await step(`markdown-roundtrip ${name}`, async () => {
      const tab = await open(dir, name);
      check(tab.languageId === "markdown", `language was ${tab.languageId}`);
      setView(tab, "live");
      await until(() => !!editorRef.view?.dom.classList.contains("cm-md-live"), "the live view");
      const view = editorRef.view!;
      for (let n = 1; n <= view.state.doc.lines; n++) {
        view.dispatch({ selection: { anchor: view.state.doc.line(n).from }, scrollIntoView: true });
        await frame();
      }
      const task = view.state.sliceDoc().search(/\[ \]/);
      if (task >= 0) {
        // Through the same function a checkbox click uses, then back.
        const box = view.state.doc.lineAt(task);
        view.dispatch({ selection: { anchor: box.to } });
        await frame();
        const live = await import("../editor/markdownLive");
        live.toggleTaskAt(view, task);
        check(view.state.sliceDoc(task, task + 3) === "[x]", "task did not tick");
        live.toggleTaskAt(view, task);
      }
      for (const v of ["split", "preview"] as const) {
        setView(tab, v);
        await until(() => !!document.querySelector(".preview")?.shadowRoot?.querySelector("article")?.childElementCount, `the ${v} to render`);
      }
      setView(tab, "text");
      check(!tab.dirty, "viewing the file marked it unsaved");
      await saveFile(`${dir}\\${name}.out`, getDocState(tab.id)!.sliceDoc(), tab.encoding, tab.bom);
    });
  }

  await step("markdown-preview-sanitised-and-linked", async () => {
    const tab = await open(dir, "md-mixed.md");
    setView(tab, "preview");
    let article: Element | null | undefined = null;
    await until(() => !!(article = document.querySelector(".preview")?.shadowRoot?.querySelector("article"))?.childElementCount, "the preview");
    // Checked on elements, not text: `[bad](javascript:…)` inside a raw HTML block is harmless text.
    const els = [...article!.querySelectorAll("*")];
    check(!article!.querySelector("script"), "a script element reached the preview");
    const handler = els.find((el) => [...el.attributes].some((a) => a.name.startsWith("on")));
    check(!handler, `an event handler reached the preview: ${handler?.outerHTML}`);
    const jsLink = els.find((el) => /^\s*javascript:/i.test(el.getAttribute("href") ?? el.getAttribute("src") ?? ""));
    check(!jsLink, `a javascript: URL reached the preview: ${jsLink?.outerHTML}`);
    check(!!article!.querySelector("input[type=checkbox]"), "task checkbox missing");
    check(!!article!.querySelector("pre code span"), "code block was not highlighted");
    check(!!article!.querySelector("table td"), "table missing");
    check(!!article!.querySelector("img[src^='http://asset.localhost']"), "local image did not go through the asset protocol");
    check(!article!.querySelector("img[src^='https://']"), "a remote image would have been fetched");
    setView(tab, "text");
  });

  /* ---- M5b: HTML preview ---- */
  await step("html-preview-static", async () => {
    const tab = await open(dir, "page.html");
    check(tab.languageId === "html", `language was ${tab.languageId}`);
    setView(tab, "preview");
    let root: ShadowRoot | null | undefined = null;
    await until(() => !!(root = document.querySelector(".preview")?.shadowRoot)?.querySelector(".html-body p"), "the HTML preview");
    const body = root!.querySelector(".html-body") as HTMLElement;
    check(!root!.querySelector("script"), "a script element reached the preview");
    check(![...root!.querySelectorAll("*")].some((el) => [...el.attributes].some((a) => a.name.startsWith("on"))), "an event handler reached the preview");
    // Inline <style> (with `body` re-pointed) and the linked local stylesheet both apply.
    check(getComputedStyle(body).fontFamily.includes("Georgia"), `body font was ${getComputedStyle(body).fontFamily}`);
    const note = root!.querySelector(".note") as HTMLElement;
    check(getComputedStyle(note).color === "rgb(200, 0, 0)", `linked stylesheet not applied: ${getComputedStyle(note).color}`);
    check(!!root!.querySelector("img[src^='http://asset.localhost']"), "local image did not go through the asset protocol");
    check(document.title !== "pwned" && !(window as unknown as { pwned?: boolean }).pwned, "a script ran");
    setView(tab, "text");
    check(!tab.dirty, "previewing marked the file unsaved");
  });

  /* ---- M5b: PDF viewer (pdf.js) ---- */
  await step("pdf-view", async () => {
    await openPath(`${dir}\\doc.pdf`);
    const tab = activeTab()!;
    await until(() => tab.loaded, "doc.pdf loaded");
    check(tab.pdf && tab.readonly, "the PDF did not open as a read-only viewer tab");
    await until(() => document.querySelectorAll(".pdf .page").length === 3, "three page boxes");
    await until(() => !!document.querySelector(".pdf .page canvas"), "a painted page");
    await until(() => (document.querySelector(".pdf .textLayer")?.textContent ?? "").includes("Section 1"), "the text layer");
    check(!!document.querySelector(".surface.hidden"), "the text editor showed for a PDF");
  });

  /* ---- M6: git (repo/ with a bare remote at remote.git, made by the runner) ---- */
  // The folder is opened by its %TEMP% path (an 8.3 short form here); the workspace root comes
  // back canonical (long form), and paths inside it are built from that, as the explorer does.
  let repoDir = `${dir}\\repo`;
  let aPath = `${repoDir}\\a.txt`;
  await step("git-status-gutter-explorer", async () => {
    check(await openFolder(repoDir), "openFolder failed");
    repoDir = workspace.root!;
    aPath = `${repoDir}\\a.txt`;
    await until(() => !!git.repo && !!git.status, "the repository", 10000);
    check(git.status!.branch.head === "main", `branch was ${git.status!.branch.head}`);
    check(git.status!.branch.upstream === "origin/main", `upstream was ${git.status!.branch.upstream}`);
    const tab = await open(repoDir, "a.txt");
    const view = editorRef.view!;
    const doc = view.state.doc;
    // Two changes far enough apart to be separate hunks.
    view.dispatch({
      changes: [
        { from: doc.line(2).from, to: doc.line(2).to, insert: "TWO" },
        { from: doc.line(11).from, to: doc.line(11).to, insert: "ELEVEN" },
      ],
      userEvent: "input.type",
    });
    check(await saveTab(tab.id), "save failed");
    await until(() => entryAt(aPath)?.worktree === "M", "a.txt modified in the status");
    await until(() => document.querySelectorAll(".cm-git-gutter .cm-git-mod").length === 2, "two gutter markers");
    layout.view = "explorer";
    layout.sidebarVisible = true;
    await until(() => [...document.querySelectorAll(".git-letter")].some((e) => e.textContent === "M"), "the explorer's M letter");
    check(document.querySelector(".rail .badge")?.textContent === "1", `rail badge was ${document.querySelector(".rail .badge")?.textContent}`);
  });

  await step("git-stage-one-hunk", async () => {
    const mark = document.querySelector<HTMLElement>(".cm-git-gutter .cm-git-mod")!;
    const r = mark.getBoundingClientRect();
    mark.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, clientX: r.left + 1, clientY: r.top + r.height / 2, button: 0 }));
    await until(() => !!document.querySelector(".cm-git-peek"), "the peek");
    const peek = document.querySelector(".cm-git-peek")!;
    check(peek.querySelector(".cm-git-peek-text")?.textContent === "two", `peek showed ${peek.querySelector(".cm-git-peek-text")?.textContent}`);
    [...peek.querySelectorAll("button")].find((b) => b.textContent === "Stage")!.click();
    await until(() => entryAt(aPath)?.index === "M" && entryAt(aPath)?.worktree === "M", "a.txt partly staged");
    const idx = (await baseText(aPath, "index"))!.text;
    check(idx.includes("TWO") && !idx.includes("ELEVEN") && idx.includes("eleven"), `staged text was ${JSON.stringify(idx)}`);
    await until(() => document.querySelectorAll(".cm-git-gutter .cm-git-mod").length === 1, "one gutter marker left");
  });

  await step("git-commit-and-push", async () => {
    check(await commitWith("smoke: staged hunk", false), "commit failed");
    await until(() => staged().length === 0, "nothing staged after the commit");
    check(entryAt(aPath)?.worktree === "M", "the unstaged hunk was lost");
    check(git.status!.branch.ahead === 1, `ahead was ${git.status!.branch.ahead}`);
    check(await remote("push"), `push failed: ${notes.list.at(-1)?.message}`);
    await until(() => git.status!.branch.ahead === 0, "ahead 0 after the push");
  });

  await step("git-diff-view", async () => {
    openDiff(entryAt(aPath)!, "worktree");
    await until(() => !!document.querySelector(".diff .cm-mergeView"), "the side-by-side diff", 8000);
    await until(() => (document.querySelector(".diff .count")?.textContent ?? "").includes("1 of 1"), "one change in the diff");
    check(!!document.querySelector(".diff .cm-merge-b .cm-changedText"), "no changed-text highlight");
    await closeTab(activeTab()!.id);
  });

  await step("git-stash-and-pop", async () => {
    check(await stash("push", { message: "smoke stash" }), "stash failed");
    await until(() => !entryAt(aPath), "clean after stashing");
    check(git.stashes.length === 1 && git.stashes[0].message.includes("smoke stash"), `stashes: ${JSON.stringify(git.stashes)}`);
    check(await stash("pop", { index: 0 }), "pop failed");
    await until(() => entryAt(aPath)?.worktree === "M", "the change back after popping");
    check(git.stashes.length === 0, "the stash survived a pop");
  });

  await step("git-branch-and-discard", async () => {
    await switchBranch("smoke/feature", true);
    await until(() => workspace.branch === "smoke/feature", "the new branch in the status bar");
    check(entryAt(aPath)?.worktree === "M", "switching lost the working-tree change");
    await discard([entryAt(aPath)!]);
    await until(() => !entryAt(aPath), "clean after discarding");
    await until(() => !editorRef.view!.state.doc.toString().includes("ELEVEN"), "the editor reloading the discarded file", 8000);
  });

  await step("git-remote-error-readable", async () => {
    await switchBranch("broken");
    await until(() => workspace.branch === "broken", "the broken branch");
    const seen = new Set(notes.list.map((n) => n.id));
    check(!(await remote("fetch")), "fetching from a missing remote succeeded");
    const msg = newError(seen);
    check(/does not appear to be a git repository/.test(msg) && !/^hint:/m.test(msg), `error was ${JSON.stringify(msg)}`);
  });

  // The runner serves `locked` with HTTP 401 and clears the credential helper for this repository.
  await step("git-auth-error-readable", async () => {
    await switchBranch("locked");
    await until(() => workspace.branch === "locked", "the locked branch");
    const seen = new Set(notes.list.map((n) => n.id));
    check(!(await remote("fetch")), "fetching from a remote that refuses credentials succeeded");
    const msg = newError(seen);
    check(msg === "Authentication failed for locked. Check your credential helper or SSH key, then retry.", `error was ${JSON.stringify(msg)}`);
  });

  /* ---- Terminal: Ctrl+J, a shell round trip, key routing, exit and close ---- */
  await step("terminal-round-trip", async () => {
    const t = await import("../terminal/terminals.svelte");
    const ctrl = (code: string, key: string, target: EventTarget = document.body) =>
      target.dispatchEvent(new KeyboardEvent("keydown", { code, key, ctrlKey: true, bubbles: true, cancelable: true }));
    // Ctrl+J opens the panel with the default shell.
    ctrl("KeyJ", "j");
    await until(() => t.terminals.visible && t.terminals.tabs.length === 1, "Ctrl+J shows a terminal", 8000);
    const x = await import("../terminal/xterm");
    await until(() => x.ptyOf(t.terminals.active) !== null, "the default shell starts", 10000);
    // cmd for the round trip: no profile scripts, same output everywhere.
    await t.newTerminal("cmd");
    const key = t.terminals.active;
    await until(() => x.ptyOf(key) !== null, "cmd starts", 10000);
    // %COMSPEC:~1,1% is ":" only once cmd has expanded it, so this can't be the typed echo.
    x.typeInto(key, "echo fontaine-%COMSPEC:~1,1%-ok\r");
    await until(() => x.bufferText(key).includes("fontaine-:-ok"), "cmd's output in the terminal", 8000);
    // Keys the shell owns stay in the terminal: Ctrl+N inside it must not open a new file.
    const tabsBefore = tabsState.tabs.length;
    ctrl("KeyN", "n", document.querySelector(".terminal-panel .host.on .xterm-helper-textarea")!);
    await frame();
    check(tabsState.tabs.length === tabsBefore, "Ctrl+N in the terminal opened a file");
    // A non-zero exit keeps the tab, marked, until it's closed.
    x.typeInto(key, "exit 3\r");
    await until(() => t.terminals.tabs.find((tab) => tab.key === key)?.exit === 3, "exit code 3 shown", 8000);
    for (const tab of [...t.terminals.tabs]) t.closeTerminal(tab.key);
    check(t.terminals.tabs.length === 0 && !t.terminals.visible, "closing every terminal hides the panel");
  });

  /* ---- M7: every control a screen reader reaches has a name ---- */
  await step("a11y-control-names", async () => {
    const { openAcquire, openPalette } = await import("../app.svelte");
    const { closeQuickPick } = await import("../ui/overlays.svelte");
    const missing = new Set<string>();
    const audit = async (where: string) => {
      await frame();
      await frame();
      for (const el of unnamedControls()) missing.add(`${where}: ${describe(el)}`);
    };
    layout.sidebarVisible = true;
    for (const view of ["explorer", "inquire", "scm", "sessions"] as const) {
      layout.view = view;
      await audit(view);
    }
    // A change to show in the diff view (the git steps leave the tree clean).
    const b = await open(repoDir, "b.txt");
    editorRef.view!.dispatch({ changes: { from: 0, insert: "changed\n" }, userEvent: "input.type" });
    check(await saveTab(b.id), "save failed");
    await until(() => !!entryAt(`${repoDir}\\b.txt`), "b.txt modified");
    openDiff(entryAt(`${repoDir}\\b.txt`)!, "worktree");
    await until(() => !!document.querySelector(".diff .cm-editor"), "a diff view", 8000);
    await audit("diff");
    await closeTab(activeTab()!.id);
    openAcquire("a");
    await audit("acquire");
    closeQuickPick();
    openPalette();
    await audit("palette");
    closeQuickPick();
    const t = await import("../terminal/terminals.svelte");
    await t.newTerminal("cmd");
    await audit("terminal");
    t.closeTerminal();
    check(missing.size === 0, `unnamed controls:\n${[...missing].slice(0, 25).join("\n")}`);
  });

  /* ---- A terminal left open when the app quits; smoke.ps1 checks its shell dies with it ---- */
  await step("terminal-open-at-quit", async () => {
    const t = await import("../terminal/terminals.svelte");
    const x = await import("../terminal/xterm");
    await t.newTerminal("cmd");
    await until(() => x.ptyOf(t.terminals.active) !== null, "cmd starts", 10000);
  });

  return { steps };
}

/** The newest error notification not in `seen`. Notes dismiss themselves on timers, so the list
 * can shrink while a step runs; matching by id (not by position) is what makes this reliable. */
function newError(seen: Set<number>): string {
  return notes.list.find((n) => n.kind === "error" && !seen.has(n.id))?.message ?? "";
}

const CONTROLS =
  'button, a[href], input:not([type="hidden"]), textarea, select, [role="button"], [role="tab"], [role="menuitem"], [role="option"], [role="treeitem"], [role="checkbox"], [role="switch"], [tabindex]:not([tabindex="-1"])';

/** Text a screen reader would announce, without aria-hidden parts (icons). */
function visibleText(el: Element): string {
  let out = "";
  for (const n of el.childNodes) {
    if (n.nodeType === Node.TEXT_NODE) out += n.textContent;
    else if (n instanceof Element && n.getAttribute("aria-hidden") !== "true") out += visibleText(n);
  }
  return out.trim();
}

/** A simplified accessible-name computation (aria-label, aria-labelledby, label, contents, title). */
function accessibleName(el: HTMLElement): string {
  const label = el.getAttribute("aria-label")?.trim();
  if (label) return label;
  const by = el.getAttribute("aria-labelledby");
  if (by) return by.split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim();
  if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) {
    const l = el.labels?.[0] ? visibleText(el.labels[0]) : "";
    if (l) return l;
  } else {
    const t = visibleText(el);
    if (t) return t;
  }
  return el.title.trim();
}

function unnamedControls(): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(CONTROLS)].filter((el) => el.getClientRects().length > 0 && !accessibleName(el));
}

function describe(el: HTMLElement): string {
  const cls = [...el.classList].filter((c) => !c.startsWith("svelte-")).join(".");
  return `<${el.tagName.toLowerCase()}${cls ? "." + cls : ""}> ${el.outerHTML.slice(0, 120)}`;
}

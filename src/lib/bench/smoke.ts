/**
 * End-to-end smoke scenario, run inside the real release build by scripts/test/smoke.ps1
 * (FONTAINE_BENCH=smoke, FONTAINE_BENCH_WORKSPACE=<fixture dir>). Each step drives the app through
 * the same code paths the UI uses (tabs store, the live EditorView, saving); the runner then checks
 * the bytes on disk. Loaded with a dynamic import so it never touches the startup chunk.
 */
import { editorRef } from "../app.svelte";
import { copyFile, saveFile } from "../ipc/files";
import { setView } from "../markdown/views.svelte";
import { activeTab, getDocState, openPath, retargetTabs, saveTab, saveWithEncoding, setEol, tabsState, type Tab } from "../tabs/tabs.svelte";
import { openFolder, workspace } from "../workspace/workspace.svelte";
import { inquire, results, runSearch } from "../workspace/inquire.svelte";
import { acquireQuery, createFile, deletePaths, inquireReplace, renamePath } from "../ipc/workspace";
import { languageC } from "../editor/setup";
import { updateSettings } from "../settings.svelte";
import { importedThemes, importThemeFile, removeImportedTheme, setActiveTheme, themeNames, themeState } from "../theme/runtime.svelte";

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
    try {
      await fn();
      steps.push({ name, ok: true });
    } catch (e) {
      steps.push({ name, ok: false, detail: String(e) });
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

  return { steps };
}

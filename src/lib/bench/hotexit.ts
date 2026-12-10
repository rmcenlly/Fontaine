/**
 * Restart test, run in two launches of the release build on one profile by
 * scripts/test/restart.ps1 (FONTAINE_BENCH=hotexit-write, then hotexit-verify). Unlike the smoke
 * run, both launches go through the normal startup restore first; this scenario then drives the
 * app through the UI's own code paths.
 *
 * Launch 1 makes notes, leaves files with unsaved edits, builds a second session, switches back
 * and forth, and quits through the real hot-exit path. Between launches the runner deletes one
 * file and changes another on disk. Launch 2 checks that everything came back.
 */
import { editorRef, requestQuit } from "../app.svelte";
import { quit } from "../ipc/files";
import { storeList } from "../ipc/store";
import { activate, activeTab, getDocState, newUntitled, openPath, saveTab, tabsState, togglePin, type Tab } from "../tabs/tabs.svelte";
import { newSession, sessions, switchSession } from "../sessions/sessions.svelte";
import { openFolder, workspace } from "../workspace/workspace.svelte";

interface Step {
  name: string;
  ok: boolean;
  detail?: string;
}

const NOTE = "a note that was never saved\r\nsecond line";
const WORK_NOTE = "work note";

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()));

async function until(cond: () => boolean, what: string, timeoutMs = 5000) {
  const t0 = performance.now();
  while (!cond()) {
    if (performance.now() - t0 > timeoutMs) throw new Error(`timed out waiting for ${what}`);
    await frame();
  }
}

function check(cond: boolean, detail: string) {
  if (!cond) throw new Error(detail);
}

/** Waits until the live editor shows `tab`. */
async function shown(tab: Tab) {
  await until(() => tab.loaded && editorRef.view?.state === getDocState(tab.id), `${tab.title} in the editor`);
}

async function open(dir: string, name: string): Promise<Tab> {
  await openPath(`${dir}\\${name}`);
  const tab = activeTab()!;
  await shown(tab);
  return tab;
}

function append(text: string) {
  const view = editorRef.view!;
  view.dispatch({ changes: { from: view.state.doc.length, insert: text }, userEvent: "input.type" });
}

/** The runner may pass an 8.3 short path (`RILEY~1.MCE`); the workspace holds the long one. */
const leaf = (p: string) => p.split(/[\\/]/).pop()!.toLowerCase();
const sameFolder = (root: string | null, dir: string) => !!root && leaf(root) === leaf(dir);

const text = () => editorRef.view!.state.sliceDoc();
const byTitle = (title: string) => tabsState.tabs.find((t) => t.title === title);

async function show(title: string): Promise<Tab> {
  const tab = byTitle(title);
  check(!!tab, `no tab ${title}; tabs: ${tabsState.tabs.map((t) => t.title).join(", ")}`);
  await activate(tab!.id);
  await shown(tab!);
  return tab!;
}

export async function runHotExit(phase: "write" | "verify", dir: string): Promise<{ steps: Step[]; switchMs?: number[] }> {
  const steps: Step[] = [];
  const switchMs: number[] = [];
  const step = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
      steps.push({ name, ok: true });
    } catch (e) {
      steps.push({ name, ok: false, detail: String(e) });
    }
  };
  const timedSwitch = async (id: string) => {
    const t0 = performance.now();
    await switchSession(id);
    const tab = activeTab();
    if (tab) await shown(tab);
    switchMs.push(Math.round(performance.now() - t0));
  };

  if (phase === "write") {
    await step("fresh-profile-default-session", async () => {
      check(sessions.list.length === 1 && sessions.list[0].name === "Default", `sessions: ${JSON.stringify(sessions.list)}`);
      check(tabsState.tabs.length === 0, `${tabsState.tabs.length} tabs on a fresh profile`);
    });

    await step("build-default-session", async () => {
      check(await openFolder(dir), "folder did not open");
      const note = newUntitled();
      await shown(note);
      append(NOTE);
      const clean = await open(dir, "clean.txt");
      togglePin(clean.id);
      for (const name of ["hot.txt", "gone.txt", "changed.txt"]) {
        await open(dir, name);
        append("unsaved edit\n");
        check(activeTab()!.dirty, `${name} not dirty after an edit`);
      }
      await show("hot.txt");
    });

    await step("second-session", async () => {
      const defaultId = sessions.activeId;
      await newSession("Work");
      check(sessions.list.length === 2 && tabsState.tabs.length === 0 && !workspace.root, "new session is not empty");
      await open(dir, "work.txt");
      const note = newUntitled();
      await shown(note);
      append(WORK_NOTE);
      await timedSwitch(defaultId);
      check(activeTab()?.title === "hot.txt", `active after switching back: ${activeTab()?.title}`);
      check(text().endsWith("unsaved edit\n") && activeTab()!.dirty, "hot.txt lost its edit across a switch");
      const n = await show("Untitled-1");
      check(text() === NOTE && n.dirty, `note after switch: ${JSON.stringify(text())}`);
      check(!byTitle("clean.txt")!.dirty, "clean.txt marked unsaved after a switch");
      await show("hot.txt");
      check(sameFolder(workspace.root, dir), `folder after switch: ${workspace.root}`);
    });

    await step("backups-written", async () => {
      // requestQuit flushes too; this checks the debounced writes happen while you work.
      await new Promise((r) => setTimeout(r, 800));
      const backups = await storeList("backups");
      const notes = await storeList("notes");
      check(backups.length === 3, `backups: ${backups.join(", ")}`);
      check(notes.length === 2, `notes: ${notes.join(", ")}`);
    });
    return { steps, switchMs };
  }

  await step("session-restored", async () => {
    check(sessions.list.map((s) => s.name).join(",") === "Default,Work", `sessions: ${sessions.list.map((s) => s.name)}`);
    check(sessions.list.find((s) => s.id === sessions.activeId)?.name === "Default", "Default is not active");
    check(tabsState.tabs.map((t) => t.title).join(",") === "clean.txt,hot.txt,gone.txt,changed.txt,Untitled-1", `tabs: ${tabsState.tabs.map((t) => t.title)}`);
    check(byTitle("clean.txt")!.pinned, "clean.txt lost its pin");
    check(!byTitle("clean.txt")!.dirty, "clean.txt marked unsaved after restart");
    check(activeTab()?.title === "hot.txt", `active: ${activeTab()?.title}`);
    // Lazy restore: only the active tab has loaded.
    check(tabsState.tabs.filter((t) => t.loaded).length === 1, `${tabsState.tabs.filter((t) => t.loaded).length} tabs loaded at startup`);
    check(!!byTitle("gone.txt")!.dirty, "unloaded tab with a backup shows no unsaved mark");
  });

  await step("unsaved-edit-restored", async () => {
    const tab = await show("hot.txt");
    check(text() === "hot base\nunsaved edit\n", `hot.txt: ${JSON.stringify(text())}`);
    check(tab.dirty && tab.conflict === "none", `dirty=${tab.dirty} conflict=${tab.conflict}`);
  });

  await step("note-restored", async () => {
    const tab = await show("Untitled-1");
    check(text() === NOTE && tab.dirty, `note: ${JSON.stringify(text())}`);
  });

  await step("deleted-file-keeps-edit", async () => {
    const tab = await show("gone.txt");
    check(tab.conflict === "deleted", `conflict=${tab.conflict}`);
    check(text() === "gone base\nunsaved edit\n", `gone.txt: ${JSON.stringify(text())}`);
  });

  await step("changed-file-flags-conflict", async () => {
    const tab = await show("changed.txt");
    check(tab.conflict === "changed" && tab.dirty, `conflict=${tab.conflict} dirty=${tab.dirty}`);
    check(text() === "changed base\nunsaved edit\n", `changed.txt: ${JSON.stringify(text())}`);
  });

  await step("folder-restored", async () => {
    await until(() => sameFolder(workspace.root, dir), "the folder to reopen");
  });

  await step("save-clears-backup", async () => {
    const tab = await show("hot.txt");
    check(await saveTab(tab.id), "save failed");
    await new Promise((r) => setTimeout(r, 300));
    const backups = await storeList("backups");
    check(backups.length === 2, `backups after save: ${backups.join(", ")}`);
  });

  await step("other-session-restored", async () => {
    const work = sessions.list.find((s) => s.name === "Work")!;
    const back = sessions.activeId;
    await timedSwitch(work.id);
    check(tabsState.tabs.map((t) => t.title).join(",") === "work.txt,Untitled-1", `work tabs: ${tabsState.tabs.map((t) => t.title)}`);
    check(!workspace.root, `work session has a folder: ${workspace.root}`);
    await show("Untitled-1");
    check(text() === WORK_NOTE, `work note: ${JSON.stringify(text())}`);
    await timedSwitch(back);
    check(!byTitle("clean.txt")!.dirty && !!byTitle("gone.txt")!.dirty, "unsaved marks wrong after two switches");
    check(activeTab()?.title === "hot.txt", `back in Default on ${activeTab()?.title}`);
  });
  return { steps, switchMs };
}

/** Called by App.svelte after the normal startup restore when FONTAINE_BENCH is a hotexit phase. */
export async function hotExitScenario(phase: "write" | "verify", dir: string, report: (r: object) => Promise<void>) {
  let r: object;
  try {
    r = await runHotExit(phase, dir);
  } catch (e) {
    r = { error: String(e) };
  }
  await report({ scenario: `hotexit-${phase}`, ...r });
  // Launch 1 leaves through the real hot-exit path; nothing may prompt.
  if (phase === "write") await requestQuit();
  else await quit();
}

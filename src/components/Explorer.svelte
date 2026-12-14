<script lang="ts">
  import { onMount, tick } from "svelte";
  import Icon from "../lib/ui/Icon.svelte";
  import { fileIcon } from "../lib/ui/fileIcons";
  import ContextMenu, { type MenuItem } from "./ContextMenu.svelte";
  import { workspace } from "../lib/workspace/workspace.svelte";
  import { collapse, collapseAll, entryOf, expand, parentOf, reveal, rootError, rows as treeRows, toggle, tree, type Row } from "../lib/workspace/tree.svelte";
  import { absPath, createDir, createFile, deletePaths, relPath, renamePath } from "../lib/ipc/workspace";
  import { activeTab, onActiveDocChange, openPath, retargetTabs, tabsState } from "../lib/tabs/tabs.svelte";
  import { confirmDialog, notify } from "../lib/ui/overlays.svelte";
  import { focusEditor } from "../lib/app.svelte";
  import { dirTone, entryAt, git, letterOf, toneOf } from "../lib/git/git.svelte";
  import { settings } from "../lib/settings.svelte";

  const rows = $derived(treeRows());
  const index = $derived(rows.findIndex((r) => r.rel === tree.selected));

  /* ---- Virtualisation: fixed row height from the density variable. ---- */
  let scroller: HTMLDivElement;
  let rowH = $state(22);
  let viewH = $state(400);
  let scrollTop = $state(0);
  const OVERSCAN = 8;
  const first = $derived(Math.max(0, Math.floor(scrollTop / rowH) - OVERSCAN));
  const last = $derived(Math.min(rows.length, Math.ceil((scrollTop + viewH) / rowH) + OVERSCAN));

  onMount(() => {
    const measure = () => {
      rowH = parseFloat(getComputedStyle(scroller).getPropertyValue("--f-row")) || 22;
      viewH = scroller.clientHeight;
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    const mo = new MutationObserver(measure);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ["data-density"] });
    // Follow the active editor (VS Code's auto-reveal), including the file already open when the
    // folder (and this view) appears.
    const revealActive = () => {
      const t = activeTab();
      const rel = t?.path && workspace.root ? relPath(workspace.root, t.path) : null;
      if (rel) reveal(rel).then(() => tick()).then(() => scrollToSelected());
    };
    const off = onActiveDocChange(revealActive);
    revealActive();
    return () => {
      ro.disconnect();
      mo.disconnect();
      off();
    };
  });

  function scrollToSelected() {
    const i = rows.findIndex((r) => r.rel === tree.selected);
    if (i < 0 || !scroller) return;
    const top = i * rowH;
    if (top < scroller.scrollTop) scroller.scrollTop = top;
    else if (top + rowH > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = top + rowH - scroller.clientHeight;
  }

  /* ---- Open/dirty state from tabs ---- */
  const dirtyRels = $derived.by(() => {
    const set = new Set<string>();
    if (!workspace.root) return set;
    for (const t of tabsState.tabs) if (t.dirty && t.path) {
      const r = relPath(workspace.root, t.path);
      if (r) set.add(r);
    }
    return set;
  });

  /* ---- Actions ---- */
  const GIT_WORDS: Record<string, string> = { M: "modified", A: "added", D: "deleted", R: "renamed", C: "copied", U: "untracked", "!": "conflicted" };
  function gitTitle(e: import("../lib/ipc/git").GitEntry) {
    const word = GIT_WORDS[letterOf(e)] ?? "changed";
    const stagedToo = e.kind !== "untracked" && e.index !== "." && e.worktree !== ".";
    return stagedToo ? `${word}, partly staged` : e.kind !== "untracked" && e.worktree === "." ? `${word}, staged` : word;
  }

  function abs(rel: string) {
    return rel ? absPath(workspace.root!, rel) : workspace.root!;
  }

  function activateRow(r: Row, focusDoc = false) {
    tree.selected = r.rel;
    if (r.isDir) toggle(r.rel);
    else openPath(abs(r.rel)).then(() => focusDoc && requestAnimationFrame(focusEditor));
  }

  /** Folder a new entry goes into: the selected folder, or the selected file's folder. */
  function targetDir(): string {
    const sel = tree.selected;
    if (sel == null) return "";
    return entryOf(sel)?.isDir ? sel : parentOf(sel);
  }

  type Edit = { mode: "rename" | "file" | "folder"; rel: string; value: string; error: string };
  let edit = $state<Edit | null>(null);
  let editInput = $state<HTMLInputElement>();

  async function startNew(mode: "file" | "folder", dir = targetDir()) {
    if (dir) await expand(dir);
    edit = { mode, rel: dir, value: "", error: "" };
    await tick();
    editInput?.focus();
  }

  async function startRename(rel: string) {
    const name = rel.slice(rel.lastIndexOf("/") + 1);
    edit = { mode: "rename", rel, value: name, error: "" };
    await tick();
    editInput?.focus();
    const dot = name.lastIndexOf(".");
    editInput?.setSelectionRange(0, dot > 0 ? dot : name.length);
  }

  const BAD = /[\\:*?"<>|]/;
  function validate(e: Edit): string {
    const v = e.value.trim();
    if (!v) return "Type a name.";
    if (BAD.test(v)) return 'Names can’t contain \\ : * ? " < > |';
    if (v.split("/").some((p) => p === "." || p === "..")) return "That name isn’t allowed.";
    return "";
  }

  async function commitEdit() {
    if (!edit) return;
    const e = edit;
    e.error = validate(e);
    if (e.error) return;
    const name = e.value.trim().replace(/^\/+|\/+$/g, "");
    try {
      if (e.mode === "rename") {
        const from = abs(e.rel);
        const toRel = parentOf(e.rel) ? `${parentOf(e.rel)}/${name}` : name;
        if (toRel !== e.rel) {
          await renamePath(from, abs(toRel));
          retargetTabs(from, abs(toRel));
          tree.selected = toRel;
        }
      } else {
        const rel = e.rel ? `${e.rel}/${name}` : name;
        if (e.mode === "file") {
          await createFile(abs(rel));
          await openPath(abs(rel));
        } else {
          await createDir(abs(rel));
        }
        tree.selected = rel;
      }
      edit = null;
      scroller?.focus();
    } catch (err) {
      e.error = String(err).replace(/^Error: /, "");
    }
  }

  function cancelEdit() {
    edit = null;
    scroller?.focus();
  }

  async function remove(rel: string) {
    const r = rows.find((x) => x.rel === rel);
    const name = rel.slice(rel.lastIndexOf("/") + 1);
    const choice = !settings.explorerConfirmDelete ? "ok" : await confirmDialog({
      title: `Move ${name} to the Recycle Bin?`,
      message: r?.isDir ? "The folder and everything in it can be restored from the Recycle Bin." : "You can restore it from the Recycle Bin.",
      buttons: [
        { label: "Move to Recycle Bin", value: "ok", danger: true },
        { label: "Cancel", value: "cancel" },
      ],
    });
    if (choice !== "ok") return;
    try {
      await deletePaths([abs(rel)]);
      // Select the neighbour so the keyboard keeps its place.
      const i = rows.findIndex((x) => x.rel === rel);
      tree.selected = rows[i + 1]?.rel ?? rows[i - 1]?.rel ?? null;
    } catch (err) {
      notify(String(err), "error");
    }
  }

  async function copyText(text: string) {
    await navigator.clipboard.writeText(text).catch(() => notify("Couldn't copy to the clipboard.", "error"));
  }

  /* ---- Keyboard ---- */
  function onKey(e: KeyboardEvent) {
    if (edit) return;
    const r = rows[index];
    // Keyboard route to the context menu: the Menu key or Shift+F10, at the selected row.
    if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
      e.preventDefault();
      const el = r ? scroller.querySelector<HTMLElement>(`#tr-${index}`) : null;
      const box = (el ?? scroller).getBoundingClientRect();
      menu = { x: box.left + 24, y: el ? box.bottom : box.top + 8, row: r ?? null };
      return;
    }
    const go = (i: number) => {
      const next = rows[Math.max(0, Math.min(rows.length - 1, i))];
      if (next) {
        tree.selected = next.rel;
        scrollToSelected();
      }
    };
    switch (e.key) {
      case "ArrowDown":
        go(index < 0 ? 0 : index + 1);
        break;
      case "ArrowUp":
        go(index < 0 ? 0 : index - 1);
        break;
      case "Home":
        go(0);
        break;
      case "End":
        go(rows.length - 1);
        break;
      case "PageDown":
        go(index + Math.floor(viewH / rowH));
        break;
      case "PageUp":
        go(index - Math.floor(viewH / rowH));
        break;
      case "ArrowRight":
        if (r?.isDir && !r.expanded) expand(r.rel);
        else if (r?.isDir) go(index + 1);
        break;
      case "ArrowLeft":
        if (r?.isDir && r.expanded) collapse(r.rel);
        else if (r) {
          const p = parentOf(r.rel);
          if (p) {
            tree.selected = p;
            scrollToSelected();
          }
        }
        break;
      case "Enter":
        if (r) activateRow(r, !r.isDir);
        break;
      case " ":
        if (r && !r.isDir) openPath(abs(r.rel));
        else if (r) toggle(r.rel);
        break;
      case "F2":
        if (r) startRename(r.rel);
        break;
      case "Delete":
        if (r) remove(r.rel);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  }

  /* ---- Context menu ---- */
  let menu = $state<{ x: number; y: number; row: Row | null } | null>(null);
  function contextItems(r: Row | null): MenuItem[] {
    const dir = r ? (r.isDir ? r.rel : parentOf(r.rel)) : "";
    const items: MenuItem[] = [
      { label: "New file…", run: () => startNew("file", dir) },
      { label: "New folder…", run: () => startNew("folder", dir) },
    ];
    if (r) {
      items.push(
        { separator: true },
        { label: "Rename…", key: "F2", run: () => startRename(r.rel) },
        { label: "Move to Recycle Bin", key: "Delete", run: () => remove(r.rel) },
        { separator: true },
        { label: "Copy path", run: () => copyText(abs(r.rel)) },
        { label: "Copy relative path", run: () => copyText(r.rel.replace(/\//g, "\\")) },
      );
    }
    return items;
  }

  /* ---- Drag to move ---- */
  let dragRel: string | null = null;
  let dropDir = $state<string | null>(null);

  function dirFor(r: Row | null) {
    return r ? (r.isDir ? r.rel : parentOf(r.rel)) : "";
  }

  function canDrop(dir: string) {
    if (dragRel == null) return false;
    return dir !== parentOf(dragRel) && dir !== dragRel && !dir.startsWith(dragRel + "/");
  }

  async function drop(dir: string) {
    const from = dragRel;
    dragRel = null;
    dropDir = null;
    if (from == null || !canDrop(dir)) return;
    const name = from.slice(from.lastIndexOf("/") + 1);
    const toRel = dir ? `${dir}/${name}` : name;
    try {
      await renamePath(abs(from), abs(toRel));
      retargetTabs(abs(from), abs(toRel));
      if (dir) await expand(dir);
      tree.selected = toRel;
    } catch (err) {
      notify(String(err), "error");
    }
  }

  const editRowIndex = $derived.by(() => {
    if (!edit || edit.mode === "rename") return -1;
    if (edit.rel === "") return 0;
    const i = rows.findIndex((r) => r.rel === edit!.rel);
    return i < 0 ? 0 : i + 1;
  });
  const editDepth = $derived(edit && edit.mode !== "rename" ? (edit.rel ? edit.rel.split("/").length : 0) : 0);

  export function newFile() {
    return startNew("file");
  }
  export function newFolder() {
    return startNew("folder");
  }
  export function collapseTree() {
    collapseAll();
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  class="tree"
  bind:this={scroller}
  role="tree"
  aria-label="Files in {workspace.name}"
  tabindex="0"
  aria-activedescendant={index >= first && index < last ? `tr-${index}` : undefined}
  onscroll={() => (scrollTop = scroller.scrollTop)}
  onkeydown={onKey}
  oncontextmenu={(e) => {
    if (e.target === scroller) {
      e.preventDefault();
      menu = { x: e.clientX, y: e.clientY, row: null };
    }
  }}
  ondragover={(e) => {
    if (e.target === scroller && canDrop("")) {
      e.preventDefault();
      dropDir = "";
    }
  }}
  ondrop={(e) => {
    if (e.target === scroller) {
      e.preventDefault();
      drop("");
    }
  }}
>
  {#if rootError()}
    <p class="note">{rootError()}</p>
  {:else if rows.length === 0 && !edit}
    <p class="note">This folder is empty.</p>
  {/if}
  <div class="spacer" style:height="{(rows.length + (editRowIndex >= 0 ? 1 : 0)) * rowH}px">
    {#each rows.slice(first, last) as r, k (r.rel)}
      {@const ge = git.version >= 0 && !r.isDir ? entryAt(abs(r.rel)) : undefined}
      {@const tone = ge ? toneOf(ge) : r.isDir && git.version >= 0 ? dirTone(abs(r.rel)) : undefined}
      {@const i = first + k}
      {@const fi = fileIcon(r.name, r.isDir, r.expanded)}
      {@const shift = editRowIndex >= 0 && i >= editRowIndex ? rowH : 0}
      <!-- svelte-ignore a11y_click_events_have_key_events (the tree container handles keys) -->
      <div
        id="tr-{i}"
        class="row"
        class:on={r.rel === tree.selected}
        class:ignored={r.ignored}
        class:drop={dropDir !== null && r.isDir && dropDir === r.rel}
        role="treeitem"
        aria-selected={r.rel === tree.selected}
        aria-expanded={r.isDir ? r.expanded : undefined}
        aria-level={r.depth + 1}
        tabindex="-1"
        draggable={!edit}
        style:top="{i * rowH + shift}px"
        style:--depth={r.depth}
        title={r.rel.replace(/\//g, "\\")}
        onclick={() => activateRow(r)}
        oncontextmenu={(e) => {
          e.preventDefault();
          tree.selected = r.rel;
          menu = { x: e.clientX, y: e.clientY, row: r };
        }}
        ondragstart={(e) => {
          dragRel = r.rel;
          e.dataTransfer?.setData("text/plain", abs(r.rel));
          if (e.dataTransfer) e.dataTransfer.effectAllowed = "move";
        }}
        ondragend={() => {
          dragRel = null;
          dropDir = null;
        }}
        ondragover={(e) => {
          const d = dirFor(r);
          if (canDrop(d)) {
            e.preventDefault();
            dropDir = d;
          }
        }}
        ondrop={(e) => {
          e.preventDefault();
          drop(dirFor(r));
        }}
      >
        <span class="chev" aria-hidden="true">
          {#if r.isDir}<Icon name={r.expanded ? "chevronDown" : "chevronRight"} size={14} />{/if}
        </span>
        <span class="ficon tone-{fi.tone}" aria-hidden="true"><Icon name={fi.icon} size={15} stroke={1.7} /></span>
        {#if edit?.mode === "rename" && edit.rel === r.rel}
          <input
            class="edit"
            bind:this={editInput}
            bind:value={edit.value}
            aria-label="New name"
            aria-invalid={!!edit.error}
            spellcheck="false"
            onclick={(e) => e.stopPropagation()}
            onkeydown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") commitEdit();
              if (e.key === "Escape") cancelEdit();
            }}
            onblur={() => edit && !edit.error && cancelEdit()}
          />
        {:else}
          <span class="name {tone ? `git-${tone}` : ''}">{r.name}</span>
          {#if r.loading}<span class="data">…</span>{:else if dirtyRels.has(r.rel)}<span class="data"><span class="dirty-dot"></span><span class="sr-only">, unsaved</span></span>{:else if ge}<span class="data git-letter git-{tone}" title={gitTitle(ge)}>{letterOf(ge)}</span>{/if}
        {/if}
      </div>
    {/each}
    {#if edit && edit.mode !== "rename"}
      <div class="row editing" style:top="{editRowIndex * rowH}px" style:padding-left="{10 + editDepth * 12}px">
        <span class="chev" aria-hidden="true"><Icon name={edit.mode === "folder" ? "folder" : "file"} size={13} /></span>
        <input
          class="edit"
          bind:this={editInput}
          bind:value={edit.value}
          aria-label={edit.mode === "folder" ? "New folder name" : "New file name"}
          aria-invalid={!!edit.error}
          placeholder={edit.mode === "folder" ? "Folder name" : "File name (a/b.txt makes folders)"}
          spellcheck="false"
          onkeydown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") commitEdit();
            if (e.key === "Escape") cancelEdit();
          }}
          onblur={() => edit && !edit.value.trim() && cancelEdit()}
        />
      </div>
    {/if}
    {#if edit?.error}
      {@const errRow = edit.mode === "rename" ? rows.findIndex((r) => r.rel === edit!.rel) : editRowIndex}
      <p class="edit-error" role="alert" style:top="{(errRow + 1) * rowH + (edit.mode === 'rename' && editRowIndex >= 0 ? rowH : 0)}px">{edit.error}</p>
    {/if}
  </div>
</div>

{#if menu}
  <ContextMenu items={contextItems(menu.row)} x={menu.x} y={menu.y} label="File" onClose={() => (menu = null)} />
{/if}

<style>
  .tree {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: auto;
    outline: none;
  }
  .tree:focus-visible {
    box-shadow: inset 0 0 0 1px var(--f-focus);
  }
  .spacer {
    position: relative;
  }
  .row {
    position: absolute;
    left: 0;
    right: 0;
    display: flex;
    align-items: center;
    gap: 4px;
    height: var(--f-row);
    padding-left: calc(10px + var(--depth) * var(--f-indent));
    padding-right: 12px;
    white-space: nowrap;
    cursor: default;
    /* Indent guides: one hairline per level, through the middle of each parent's chevron. */
    background-image: repeating-linear-gradient(to right, var(--f-chrome-edge) 0 1px, transparent 1px var(--f-indent));
    background-position: 17px 0;
    background-size: calc(var(--depth) * var(--f-indent)) 100%;
    background-repeat: no-repeat;
  }
  .row:hover {
    background: var(--f-hover-bg);
  }
  .row.on {
    background: var(--f-select-bg);
    color: var(--f-select-fg);
  }
  .tree:focus-within .row.on {
    box-shadow: inset 0 0 0 1px var(--f-focus-select);
  }
  .row.ignored .name {
    opacity: 0.6;
  }
  .row.drop {
    box-shadow: inset 0 0 0 1px var(--f-label);
    background: var(--f-hover-bg);
  }
  .chev {
    display: grid;
    place-items: center;
    width: 16px;
    flex: none;
    opacity: 0.8;
  }
  /* File-type icon: a hue family mixed toward the sidebar text, so it reads on any sidebar. */
  .ficon {
    display: grid;
    place-items: center;
    width: 16px;
    flex: none;
    margin-right: 2px;
    --tone: var(--f-side-fg);
    color: color-mix(in oklch, var(--tone) 72%, var(--f-side-fg));
  }
  .tone-code { --tone: #5fa8e8; }
  .tone-markup { --tone: #ec8a58; }
  .tone-style { --tone: #b58be6; }
  .tone-data { --tone: #dcbf4e; }
  .tone-doc { --tone: #6fc29a; }
  .tone-config { --tone: #93a3b0; }
  .tone-image { --tone: #e07fb0; }
  .tone-media { --tone: #e07fb0; }
  .tone-archive { --tone: #b8946a; }
  .tone-shell { --tone: #8fcf62; }
  .tone-folder { --tone: var(--f-label); }
  .tone-plain {
    color: var(--f-side-fg);
    opacity: 0.7;
  }
  .row.on .ficon {
    color: inherit;
  }
  .name {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
  }
  .data {
    display: inline-flex;
    align-items: center;
    color: var(--f-chrome-dim);
  }
  /* Git: the name takes the state's colour; files carry the letter in the mono data column. */
  .name.git-mod,
  .git-letter.git-mod {
    color: var(--f-git-mod);
  }
  .name.git-add,
  .git-letter.git-add {
    color: var(--f-git-add);
  }
  .name.git-del,
  .git-letter.git-del {
    color: var(--f-git-del);
  }
  .name.git-untracked,
  .git-letter.git-untracked {
    color: var(--f-git-untracked);
  }
  .name.git-conflict,
  .git-letter.git-conflict {
    color: var(--f-git-conflict);
  }
  .git-letter {
    font-family: var(--f-mono-font);
    font-size: 11px;
    min-width: 1ch;
    padding-right: 2px;
  }
  .row.on .git-letter {
    color: var(--f-select-signal);
  }
  .dirty-dot {
    width: 7px;
    height: 7px;
    border-radius: 50%;
    background: var(--f-signal);
  }
  .edit {
    flex: 1;
    min-width: 0;
    height: calc(var(--f-row) - 4px);
    padding: 0 6px;
    border: 1px solid var(--f-focus);
    border-radius: 2px;
    background: var(--f-paper);
    color: var(--f-text);
    outline: none;
  }
  .edit[aria-invalid="true"] {
    border-color: var(--f-signal);
  }
  .edit::placeholder {
    color: var(--f-placeholder, var(--f-secondary));
  }
  .edit-error {
    position: absolute;
    left: 26px;
    right: 12px;
    z-index: 3;
    margin: 0;
    padding: 4px 8px;
    border: 1px solid var(--f-signal);
    border-radius: 2px;
    background: var(--f-paper);
    color: var(--f-text);
    box-shadow: 0 6px 14px var(--f-shadow);
    font-size: 12px;
    line-height: 1.35;
  }
  .note {
    margin: 0;
    padding: 4px 14px;
    color: var(--f-chrome-dim);
  }
</style>

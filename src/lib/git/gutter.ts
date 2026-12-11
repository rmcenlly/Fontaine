/**
 * Git gutter: a 3px bar beside changed lines (modified brass, added green) and a wedge where lines
 * were deleted, compared against the file's staged (index) text. Clicking a marker opens a peek
 * under the change showing the original lines, with Revert (puts the original back in the
 * editor, undoable) and Stage (writes just this change to the index).
 *
 * Chunks come from @codemirror/merge's line diff and are updated incrementally as you type.
 */
import { iconElement } from "../ui/icons";
import { Chunk } from "@codemirror/merge";
import { RangeSet, RangeSetBuilder, StateEffect, StateField, Text, type EditorState, type Extension } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, WidgetType, gutter, type DecorationSet } from "@codemirror/view";

export interface GitBase {
  text: Text;
  /** Line break of the base as stored, used when writing a staged version back. */
  eol: string;
  bom: boolean;
  /** Not valid UTF-8: staging a hunk would corrupt it, so only Revert is offered. */
  lossy: boolean;
}

export interface GutterActions {
  /** Called with the complete new index text when a hunk is staged. */
  stage?: (text: string, bom: boolean) => void;
}

/** Splits text the way git and CodeMirror agree on (any line break). */
export function textOf(raw: string): { text: Text; eol: string } {
  return { text: Text.of(raw.split(/\r\n|\r|\n/)), eol: raw.includes("\r\n") ? "\r\n" : "\n" };
}

/** A changed range in the base (A) and the editor (B), as character offsets. */
export interface Hunk {
  fromA: number;
  toA: number;
  fromB: number;
  toB: number;
}

/**
 * A chunk widened to cover all of its changes. Chunks are normally whole lines, but a change that
 * only adds or removes a blank line can come back with empty ranges and the real extent in
 * `changes`.
 */
export function toHunk(c: Chunk): Hunk {
  if (c.fromA !== c.toA || c.fromB !== c.toB || !c.changes.length) return { fromA: c.fromA, toA: c.toA, fromB: c.fromB, toB: c.toB };
  let fromA = Infinity;
  let toA = -Infinity;
  let fromB = Infinity;
  let toB = -Infinity;
  for (const ch of c.changes) {
    fromA = Math.min(fromA, c.fromA + ch.fromA);
    toA = Math.max(toA, c.fromA + ch.toA);
    fromB = Math.min(fromB, c.fromB + ch.fromB);
    toB = Math.max(toB, c.fromB + ch.toB);
  }
  return { fromA, toA, fromB, toB };
}

/** Offset of the last changed character in B (for finding the last changed line). */
const lastB = (h: Hunk) => Math.max(h.fromB, h.toB - 1);

/**
 * Chunk ends point one past the last line's break, which may be past the end of the document.
 * Reading every document as if it ended with a line break makes those ranges ordinary slices.
 */
function slice(t: Text, from: number, to: number): string {
  const body = t.sliceString(Math.min(from, t.length), Math.min(to, t.length));
  return to > t.length && from <= t.length ? body + "\n" : body;
}

/** The base with one chunk taken from the editor: the new staged text, in the base's line breaks. */
export function stageChunk(base: GitBase, doc: Text, chunk: Hunk): string {
  const a = base.text;
  const next = slice(a, 0, chunk.fromA) + slice(doc, chunk.fromB, chunk.toB) + slice(a, chunk.toA, a.length + 1);
  const joined = next.slice(0, -1);
  return base.eol === "\n" ? joined : joined.split("\n").join(base.eol);
}

/** The editor change that puts a chunk's original lines back. */
export function revertChange(base: GitBase, doc: Text, chunk: Hunk): { from: number; to: number; insert: string } {
  const insert = slice(base.text, chunk.fromA, chunk.toA);
  if (chunk.toB <= doc.length) return { from: chunk.fromB, to: chunk.toB, insert };
  // The chunk runs to the end of the document: rewrite from the line break before it.
  const start = Math.min(chunk.fromB, doc.length);
  const from = start > 0 ? start - 1 : 0;
  return { from, to: doc.length, insert: (slice(doc, from, chunk.fromB) + insert).slice(0, -1) };
}

/* ---------- State ---------- */

export const setGitBase = StateEffect.define<GitBase | null>();
const togglePeek = StateEffect.define<number | null>();

interface GitGutterState {
  base: GitBase | null;
  chunks: readonly Chunk[];
  hunks: Hunk[];
  /** fromB of the chunk whose peek is open. */
  peek: number | null;
}

/**
 * The diff settings for the gutter and the diff view. The merge views' default (`scanLimit: 500`)
 * stops the search at a depth of 250 and falls back to a coarse diff, which merges nearby hunks
 * and marks unchanged lines once an edit adds about 30 lines. The timeout bounds the cost instead.
 */
export const DIFF = { scanLimit: 100_000, timeout: 200 };

export const gitField = StateField.define<GitGutterState>({
  create: () => ({ base: null, chunks: [], hunks: [], peek: null }),
  update(s, tr) {
    let { base, chunks, peek } = s;
    let rebuilt = false;
    for (const e of tr.effects) {
      if (e.is(setGitBase)) {
        base = e.value;
        chunks = base ? Chunk.build(base.text, tr.state.doc, DIFF) : [];
        rebuilt = true;
        peek = null;
      } else if (e.is(togglePeek)) {
        peek = e.value;
      }
    }
    if (!rebuilt && tr.docChanged && base) {
      chunks = Chunk.updateB(chunks, base.text, tr.state.doc, tr.changes, DIFF);
      if (peek !== null) peek = tr.changes.mapPos(peek);
    }
    const hunks = chunks === s.chunks ? s.hunks : chunks.map(toHunk);
    if (peek !== null && !hunks.some((c) => c.fromB === peek)) peek = null;
    return base === s.base && chunks === s.chunks && peek === s.peek ? s : { base, chunks, hunks, peek };
  },
});

export function gitChunks(state: EditorState): readonly Hunk[] {
  return state.field(gitField, false)?.hunks ?? [];
}

/* ---------- Gutter ---------- */

class Mark extends GutterMarker {
  constructor(readonly kind: "mod" | "add" | "del") {
    super();
  }
  eq(o: Mark) {
    return o.kind === this.kind;
  }
  toDOM() {
    const el = document.createElement("div");
    el.className = `cm-git-mark cm-git-${this.kind}`;
    return el;
  }
}
const MOD = new Mark("mod");
const ADD = new Mark("add");
const DEL = new Mark("del");

function chunkKind(c: Hunk): "mod" | "add" | "del" {
  if (c.fromA === c.toA) return "add";
  if (c.fromB === c.toB) return "del";
  return "mod";
}

function markers(state: EditorState): RangeSet<GutterMarker> {
  const b = new RangeSetBuilder<GutterMarker>();
  const doc = state.doc;
  for (const c of gitChunks(state)) {
    const kind = chunkKind(c);
    if (kind === "del") {
      const pos = Math.min(c.fromB, doc.length);
      b.add(doc.lineAt(pos).from, doc.lineAt(pos).from, DEL);
      continue;
    }
    const first = doc.lineAt(Math.min(c.fromB, doc.length)).number;
    const last = doc.lineAt(Math.min(lastB(c), doc.length)).number;
    for (let n = first; n <= last; n++) {
      const from = doc.line(n).from;
      b.add(from, from, kind === "add" ? ADD : MOD);
    }
  }
  return b.finish();
}

function chunkAtLine(state: EditorState, lineFrom: number): Hunk | undefined {
  const doc = state.doc;
  const line = doc.lineAt(lineFrom).number;
  return gitChunks(state).find((c) => {
    const first = doc.lineAt(Math.min(c.fromB, doc.length)).number;
    const last = c.fromB === c.toB ? first : doc.lineAt(Math.min(lastB(c), doc.length)).number;
    return line >= first && line <= last;
  });
}

/* ---------- Peek ---------- */

class PeekWidget extends WidgetType {
  constructor(
    readonly original: string,
    readonly fromB: number,
    readonly canStage: boolean,
    readonly actions: GutterActions,
  ) {
    super();
  }
  eq(o: PeekWidget) {
    return o.original === this.original && o.fromB === this.fromB && o.canStage === this.canStage;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("div");
    box.className = "cm-git-peek";
    const bar = document.createElement("div");
    bar.className = "cm-git-peek-bar";
    const label = document.createElement("span");
    label.className = "cm-git-peek-label";
    label.textContent = this.original ? "Staged version" : "Added lines (not in the staged version)";
    bar.append(label);
    const button = (text: string, title: string, run: () => void) => {
      const el = document.createElement("button");
      el.textContent = text;
      el.title = title;
      el.onmousedown = (e) => e.preventDefault();
      el.onclick = run;
      bar.append(el);
      return el;
    };
    const find = () => gitChunks(view.state).find((c) => c.fromB === this.fromB);
    button("Revert", "Put the staged lines back (undoable)", () => {
      const s = view.state.field(gitField);
      const c = find();
      if (!s.base || !c) return;
      view.dispatch({ changes: revertChange(s.base, view.state.doc, c), effects: togglePeek.of(null), userEvent: "input.revert" });
    });
    if (this.canStage) {
      button("Stage", "Stage just this change", () => {
        const s = view.state.field(gitField);
        const c = find();
        if (!s.base || !c) return;
        this.actions.stage?.(stageChunk(s.base, view.state.doc, c), s.base.bom);
        view.dispatch({ effects: togglePeek.of(null) });
      });
    }
    const close = button("", "Close (Escape)", () => view.dispatch({ effects: togglePeek.of(null) }));
    close.className = "cm-git-peek-close";
    close.setAttribute("aria-label", "Close");
    close.append(iconElement("close", 13, 1.8));
    box.append(bar);
    if (this.original) {
      const pre = document.createElement("pre");
      pre.className = "cm-git-peek-text";
      pre.textContent = this.original.replace(/\n$/, "");
      box.append(pre);
    }
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

function peekDecorations(state: EditorState, actions: GutterActions): DecorationSet {
  const s = state.field(gitField, false);
  if (!s || s.peek === null || !s.base) return Decoration.none;
  const c = s.hunks.find((x) => x.fromB === s.peek);
  if (!c) return Decoration.none;
  const original = s.base.text.sliceString(c.fromA, Math.min(c.toA, s.base.text.length));
  const doc = state.doc;
  // Under the last changed line (or the line where lines were deleted).
  const at = c.fromB === c.toB ? doc.lineAt(Math.min(c.fromB, doc.length)).from : doc.lineAt(Math.min(lastB(c), doc.length)).to;
  const side = c.fromB === c.toB ? -1 : 1;
  const widget = new PeekWidget(original, c.fromB, !!actions.stage && !s.base.lossy, actions);
  return Decoration.set([Decoration.widget({ widget, block: true, side }).range(at)]);
}

const theme = EditorView.baseTheme({
  ".cm-git-gutter": { width: "5px", paddingLeft: "1px" },
  ".cm-git-gutter .cm-gutterElement": { cursor: "pointer" },
  ".cm-git-mark": { width: "3px", height: "100%" },
  ".cm-git-mod": { background: "var(--f-git-mod)" },
  ".cm-git-add": { background: "var(--f-git-add)" },
  ".cm-git-del": {
    height: "0",
    width: "0",
    borderTop: "4px solid transparent",
    borderBottom: "4px solid transparent",
    borderLeft: "5px solid var(--f-git-del)",
    transform: "translateY(-4px)",
  },
  ".cm-git-peek": {
    margin: "2px 0 6px",
    borderTop: "1px solid var(--f-chrome-edge)",
    borderBottom: "1px solid var(--f-chrome-edge)",
    background: "color-mix(in srgb, var(--f-git-del) 7%, var(--f-paper))",
    fontFamily: "var(--f-ui-font)",
  },
  ".cm-git-peek-bar": { display: "flex", alignItems: "center", gap: "4px", padding: "3px 8px", color: "var(--f-secondary)", fontSize: "12px" },
  // Not pushed right: the widget is as wide as the longest line, so right-aligned buttons would sit
  // off-screen in files whose lines overflow.
  ".cm-git-peek-label": { marginRight: "8px" },
  ".cm-git-peek-bar button": {
    font: "inherit",
    color: "var(--f-text)",
    background: "transparent",
    border: "1px solid var(--f-chrome-edge)",
    borderRadius: "3px",
    padding: "0 8px",
    height: "20px",
    cursor: "pointer",
  },
  ".cm-git-peek-bar button:hover": { background: "var(--f-hover-bg)" },
  ".cm-git-peek-bar .cm-git-peek-close": { display: "inline-grid", placeItems: "center", width: "20px", padding: "0", border: "none" },
  ".cm-git-peek-text": {
    margin: "0",
    padding: "2px 8px 4px 12px",
    fontFamily: "var(--f-mono-font)",
    color: "var(--f-secondary)",
    whiteSpace: "pre-wrap",
    maxHeight: "16em",
    overflow: "auto",
  },
});

/** The gutter, peek and keymap. `actions.stage` is omitted for files outside a repository. */
export function gitGutter(actions: GutterActions): Extension {
  return [
    gitField,
    gutter({
      class: "cm-git-gutter",
      // No spacer: the width is fixed in the theme, and a spacer marker would add a hidden
      // `.cm-git-mod` element to every editor.
      markers: (view) => markers(view.state),
      domEventHandlers: {
        mousedown(view, line) {
          const c = chunkAtLine(view.state, line.from);
          if (!c) return false;
          const open = view.state.field(gitField).peek === c.fromB;
          view.dispatch({ effects: togglePeek.of(open ? null : c.fromB) });
          return true;
        },
      },
    }),
    EditorView.decorations.compute([gitField], (state) => peekDecorations(state, actions)),
    EditorView.domEventHandlers({
      keydown(e, view) {
        if (e.key === "Escape" && view.state.field(gitField).peek !== null) {
          view.dispatch({ effects: togglePeek.of(null) });
          return true;
        }
        return false;
      },
    }),
    theme,
  ];
}

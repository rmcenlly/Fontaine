/**
 * Markdown live view: the document renders as you edit it (headings sized, emphasis applied,
 * syntax marks hidden, bullets, checkboxes, rules and tables drawn), and the lines touched by the
 * cursor or selection show their raw Markdown so it can be edited directly.
 *
 * Everything here is decoration. Nothing writes to the document except a checkbox click, which
 * flips the single character between `[` and `]`. A transaction filter enforces that: any change
 * this module tags as its own must be exactly that one-character swap, or it is dropped. The
 * byte-identical round trip (open, view live, save) depends on it and is tested.
 */
import { Annotation, EditorState, Facet, RangeSetBuilder, StateField, type Extension, type Range, type Transaction } from "@codemirror/state";
import { Decoration, EditorView, ViewPlugin, WidgetType, type DecorationSet, type ViewUpdate } from "@codemirror/view";
import { highlightingFor, syntaxTree } from "@codemirror/language";
import { highlightTree, type Tag } from "@lezer/highlight";
import type { SyntaxNode, SyntaxNodeRef } from "@lezer/common";

/** Tags this module's own transactions; the audit filter checks every one of them. */
export const liveEdit = Annotation.define<"task">();

/** Folder of the document, for resolving relative image paths; null for notes. */
export const liveBaseDir = Facet.define<string | null, string | null>({ combine: (v) => v[0] ?? null });

/** Turns a local image path into a URL the webview may load (the asset protocol), or null. */
export const liveImageUrl = Facet.define<((src: string, baseDir: string | null) => string | null) | null, ((src: string, baseDir: string | null) => string | null) | null>({
  combine: (v) => v[0] ?? null,
});

/* ---------- Which lines show raw syntax ---------- */

/** Line numbers touched by any selection range: those show their Markdown as typed. */
function activeLines(state: EditorState): Set<number> {
  const set = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let n = a; n <= b; n++) set.add(n);
  }
  return set;
}

/* ---------- Widgets ---------- */

class BulletWidget extends WidgetType {
  constructor(readonly depth: number) {
    super();
  }
  eq(o: BulletWidget) {
    return o.depth === this.depth;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-md-bullet";
    s.textContent = ["•", "◦", "▪"][this.depth % 3];
    return s;
  }
}

/** A list item's indent and marker as one fixed-width slot, the marker at its right (as the preview). */
class ListMarkWidget extends WidgetType {
  constructor(
    readonly label: string,
    readonly indent: number,
  ) {
    super();
  }
  eq(o: ListMarkWidget) {
    return o.label === this.label && o.indent === this.indent;
  }
  toDOM() {
    const s = document.createElement("span");
    s.className = "cm-md-li";
    s.style.width = `${this.indent}em`;
    s.textContent = this.label;
    return s;
  }
}

class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) {
    super();
  }
  eq(o: CheckboxWidget) {
    return o.checked === this.checked;
  }
  toDOM(view: EditorView) {
    const box = document.createElement("input");
    box.type = "checkbox";
    box.className = "cm-md-task";
    box.checked = this.checked;
    box.setAttribute("aria-label", this.checked ? "Done" : "To do");
    box.addEventListener("mousedown", (e) => {
      e.preventDefault();
      toggleTaskAt(view, view.posAtDOM(box));
    });
    return box;
  }
  ignoreEvent() {
    return true;
  }
}

class ImageWidget extends WidgetType {
  constructor(
    readonly url: string | null,
    readonly alt: string,
    readonly src: string,
  ) {
    super();
  }
  eq(o: ImageWidget) {
    return o.url === this.url && o.alt === this.alt;
  }
  toDOM() {
    if (!this.url) {
      const s = document.createElement("span");
      s.className = "cm-md-image-missing";
      s.textContent = /^https?:/i.test(this.src) ? `${this.alt || "image"} (remote images aren't loaded)` : this.alt || this.src;
      return s;
    }
    const img = document.createElement("img");
    img.className = "cm-md-image";
    img.src = this.url;
    img.alt = this.alt;
    img.onerror = () => img.replaceWith(Object.assign(document.createElement("span"), { className: "cm-md-image-missing", textContent: `${this.alt || this.src} (not found)` }));
    return img;
  }
}

class TableWidget extends WidgetType {
  constructor(readonly source: string) {
    super();
  }
  eq(o: TableWidget) {
    return o.source === this.source;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "cm-md-table-wrap";
    wrap.innerHTML = renderTable(this.source);
    // Clicking puts the cursor in the table, which reveals its source for editing.
    wrap.addEventListener("mousedown", (e) => {
      e.preventDefault();
      const pos = view.posAtDOM(wrap);
      view.dispatch({ selection: { anchor: pos } });
      view.focus();
    });
    return wrap;
  }
  ignoreEvent() {
    return true;
  }
}

/** One highlighted run of a code line: its text and the theme's class for it ("" for none). */
export type CodeRun = { text: string; cls: string };

/**
 * A code block the cursor isn't in, drawn like the preview's `<pre>`: fences hidden, long lines
 * scrolling inside the block. `skip` is how many source lines come before the first code line
 * (1 for the opening fence) and `indent[k]` how many characters line k lost (an indented block's
 * four spaces), so a click can put the cursor on the character that was clicked.
 */
class CodeWidget extends WidgetType {
  constructor(
    readonly lines: CodeRun[][],
    readonly skip: number,
    readonly indent: number[],
    readonly key: string,
  ) {
    super();
  }
  eq(o: CodeWidget) {
    return o.key === this.key;
  }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "cm-md-codeblock";
    const pre = wrap.appendChild(document.createElement("pre"));
    this.lines.forEach((runs, k) => {
      if (k) pre.append("\n");
      const line = pre.appendChild(document.createElement("span"));
      line.className = "cm-md-codeline";
      for (const r of runs) line.append(r.cls ? Object.assign(document.createElement("span"), { className: r.cls, textContent: r.text }) : r.text);
    });
    // Clicking puts the cursor where you clicked, which reveals the block's source for editing.
    // A press on the block's own scrollbar scrolls it instead.
    wrap.addEventListener("mousedown", (e) => {
      const box = pre.getBoundingClientRect();
      if (e.button !== 0 || e.clientY - box.top >= pre.clientTop + pre.clientHeight) return;
      e.preventDefault();
      const { k, col } = this.hit(pre, e.clientX, e.clientY);
      const doc = view.state.doc;
      const start = doc.lineAt(view.posAtDOM(wrap));
      const n = Math.min(start.number + this.skip + k, doc.lines);
      const l = doc.line(n);
      view.dispatch({ selection: { anchor: Math.min(l.from + (this.indent[k] ?? 0) + col, l.to) } });
      view.focus();
    });
    return wrap;
  }
  /** The code line and column under a point (the end of the last line when nothing is). */
  hit(pre: HTMLElement, x: number, y: number): { k: number; col: number } {
    const last = { k: this.lines.length - 1, col: this.lines.at(-1)?.reduce((n, r) => n + r.text.length, 0) ?? 0 };
    const caret = document.caretPositionFromPoint?.(x, y);
    const node = caret?.offsetNode;
    if (!caret || !node || !pre.contains(node)) return last;
    const lineEl = (node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement)?.closest(".cm-md-codeline");
    if (!lineEl) {
      // Between lines (on a "\n"): the line before it, at its end.
      const r = document.createRange();
      r.setStart(pre, 0);
      r.setEnd(node, caret.offset);
      const before = r.toString().split("\n");
      return { k: before.length - 1, col: before.at(-1)!.length };
    }
    const r = document.createRange();
    r.setStart(lineEl, 0);
    r.setEnd(node, caret.offset);
    return { k: [...pre.querySelectorAll(".cm-md-codeline")].indexOf(lineEl), col: r.toString().length };
  }
  ignoreEvent() {
    return true;
  }
}

/* ---------- Task toggling (the one edit) ---------- */

/** Flips `[ ]` ↔ `[x]` for the task marker starting at `pos` (the `[`). */
export function toggleTaskAt(view: EditorView, pos: number) {
  const tr = taskToggle(view.state, pos);
  if (tr) view.dispatch(tr);
}

export function taskToggle(state: EditorState, pos: number) {
  const mark = state.sliceDoc(pos, pos + 3);
  if (!/^\[[ xX]\]$/.test(mark)) return null;
  const insert = mark[1] === " " ? "x" : " ";
  return state.update({ changes: { from: pos + 1, to: pos + 2, insert }, annotations: liveEdit.of("task"), userEvent: "input.toggle" });
}

/** The audit: this module's transactions may only swap one task character. */
const auditFilter = EditorState.transactionFilter.of((tr: Transaction) => {
  if (!tr.annotation(liveEdit) || !tr.docChanged) return tr;
  let ok = true;
  let count = 0;
  tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
    count++;
    const before = tr.startState.sliceDoc(fromA, toA);
    const after = inserted.toString();
    if (toA - fromA !== 1 || after.length !== 1 || !/^[ xX]$/.test(before) || !/^[ xX]$/.test(after)) ok = false;
    if (!/^\[$/.test(tr.startState.sliceDoc(fromA - 1, fromA)) || tr.startState.sliceDoc(toA, toA + 1) !== "]") ok = false;
  });
  if (ok && count === 1) return tr;
  console.error("markdown live view tried to change the document; blocked");
  return [];
});

/* ---------- Inline and line decorations (visible ranges) ---------- */

const hide = Decoration.replace({});
const mark = (cls: string) => Decoration.mark({ class: cls });
const line = (cls: string) => Decoration.line({ class: cls });

const MARKS: Record<string, string> = {
  Emphasis: "cm-md-em",
  StrongEmphasis: "cm-md-strong",
  Strikethrough: "cm-md-strike",
  InlineCode: "cm-md-code",
};

function listDepth(node: SyntaxNode): number {
  let d = 0;
  for (let p = node.parent; p; p = p.parent) if (p.name === "BulletList" || p.name === "OrderedList") d++;
  return Math.max(0, d - 1);
}

/** Decorations for the given ranges (pure: unit tests call it without a view). */
export function buildInline(state: EditorState, ranges: readonly { from: number; to: number }[]): DecorationSet {
  const active = activeLines(state);
  const doc = state.doc;
  const isActive = (pos: number) => active.has(doc.lineAt(pos).number);
  const out: Range<Decoration>[] = [];
  const baseDir = state.facet(liveBaseDir);
  const imageUrl = state.facet(liveImageUrl);
  const tree = syntaxTree(state);

  /** Hides a mark and, when it is followed by one, the space after it (`# `, `> `). */
  const hideMark = (from: number, to: number, withSpace = false) => {
    let end = to;
    if (withSpace && doc.sliceString(to, to + 1) === " ") end++;
    if (end > from) out.push(hide.range(from, end));
  };

  for (const { from, to } of ranges) {
    tree.iterate({
      from,
      to,
      enter: (n) => {
        const name = n.name;
        const raw = isActive(n.from);

        const h = /^(ATX|Setext)Heading(\d)$/.exec(name);
        if (h) {
          const l = doc.lineAt(n.from);
          out.push(line(`cm-md-h cm-md-h${h[2]}`).range(l.from));
          return;
        }
        if (name === "HeaderMark") {
          const parent = n.node.parent?.name ?? "";
          if (parent.startsWith("Setext")) {
            // The `===` underline: a quiet line of its own.
            out.push(line("cm-md-setext-mark").range(doc.lineAt(n.from).from));
          } else if (!raw) hideMark(n.from, n.to, true);
          return;
        }
        if (MARKS[name]) {
          if (n.to > n.from) out.push(mark(MARKS[name]).range(n.from, n.to));
          return;
        }
        if ((name === "EmphasisMark" || name === "StrikethroughMark" || name === "CodeMark") && n.node.parent?.name !== "FencedCode") {
          if (!raw) hideMark(n.from, n.to);
          return;
        }
        if (name === "Escape") {
          if (!raw) hideMark(n.from, n.from + 1);
          return false;
        }
        if (name === "Link" || name === "Autolink") {
          linkDecos(n.node, raw);
          return false;
        }
        if (name === "Image") {
          imageDeco(n.node, raw);
          return false;
        }
        if (name === "ListMark") {
          const list = n.node.parent?.parent?.name;
          const task = n.node.nextSibling?.name === "Task";
          const l = doc.lineAt(n.from);
          if (!raw && /^[ \t]*$/.test(doc.sliceString(l.from, n.from))) {
            // The indent and marker become one slot as wide as the preview's list padding, and the
            // line hangs from it, so wrapped text lines up under the item's text.
            const depth = listDepth(n.node);
            const label = task ? "" : list === "OrderedList" ? doc.sliceString(n.from, n.to) : ["•", "◦", "▪"][depth % 3];
            const indent = depth * 1.6 + (task ? 0.4 : 1.6);
            const end = doc.sliceString(n.to, n.to + 1) === " " ? n.to + 1 : n.to;
            out.push(Decoration.replace({ widget: new ListMarkWidget(label, indent) }).range(l.from, end));
            out.push(Decoration.line({ attributes: { style: `padding-left: ${indent}em; text-indent: -${indent}em` } }).range(l.from));
            return;
          }
          if (list === "BulletList" && !raw) {
            // A task item shows its checkbox instead of a bullet.
            if (task) hideMark(n.from, n.to, true);
            else out.push(Decoration.replace({ widget: new BulletWidget(listDepth(n.node)) }).range(n.from, n.to));
          } else out.push(mark("cm-md-listmark").range(n.from, n.to));
          return;
        }
        if (name === "TaskMarker") {
          if (!raw) {
            const checked = /x/i.test(doc.sliceString(n.from + 1, n.from + 2));
            out.push(Decoration.replace({ widget: new CheckboxWidget(checked) }).range(n.from, n.to));
            if (checked) {
              const l = doc.lineAt(n.from);
              if (n.to < l.to) out.push(mark("cm-md-done").range(n.to, l.to));
            }
          }
          return;
        }
        if (name === "Blockquote") {
          for (let p = n.from; p <= n.to; ) {
            const l = doc.lineAt(p);
            out.push(line("cm-md-quote").range(l.from));
            p = l.to + 1;
          }
          return;
        }
        if (name === "QuoteMark") {
          if (!raw) hideMark(n.from, n.to, true);
          return;
        }
        if (name === "HorizontalRule") {
          const l = doc.lineAt(n.from);
          if (!raw) {
            out.push(line("cm-md-hr").range(l.from));
            hideMark(n.from, n.to);
          }
          return;
        }
        if (name === "FencedCode" || name === "CodeBlock") {
          if (drawnAsWidget(doc, active, n)) return false; // the block field draws it
          const first = doc.lineAt(n.from).number;
          const last = doc.lineAt(n.to).number;
          for (let i = first; i <= last; i++) {
            const l = doc.line(i);
            const edge = i === first ? " cm-md-block-first" : i === last ? " cm-md-block-last" : "";
            const fence = name === "FencedCode" && (i === first || i === last) && !active.has(i) ? " cm-md-fence" : "";
            out.push(line(`cm-md-block${edge}${fence}`).range(l.from));
          }
          return false;
        }
        if (name === "HTMLTag" || name === "HTMLBlock" || name === "Comment") {
          out.push(mark("cm-md-html").range(n.from, n.to));
          return false;
        }
        if (name === "Table") return false; // the table field draws these
        return;
      },
    });
  }

  function linkDecos(node: SyntaxNode, raw: boolean) {
    const marks: SyntaxNode[] = [];
    let url = "";
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.name === "LinkMark") marks.push(c);
      if (c.name === "URL") url = doc.sliceString(c.from, c.to);
    }
    if (node.name === "Autolink" || marks.length < 2) {
      out.push(Decoration.mark({ class: "cm-md-link", attributes: { "data-href": url || doc.sliceString(node.from, node.to) } }).range(node.from, node.to));
      if (!raw && node.name === "Autolink") for (const m of marks) hideMark(m.from, m.to);
      return;
    }
    // [text](url) or [text][ref]: the text stays, the rest hides.
    const open = marks[0];
    const close = marks[1];
    if (close.from > open.to) out.push(Decoration.mark({ class: "cm-md-link", attributes: { "data-href": url } }).range(open.to, close.from));
    if (!raw) {
      hideMark(open.from, open.to);
      hideMark(close.from, node.to);
    }
  }

  function imageDeco(node: SyntaxNode, raw: boolean) {
    let alt = "";
    let src = "";
    const marks: SyntaxNode[] = [];
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.name === "LinkMark") marks.push(c);
      if (c.name === "URL") src = doc.sliceString(c.from, c.to).replace(/^<|>$/g, "");
    }
    if (marks.length >= 2) alt = doc.sliceString(marks[0].to, marks[1].from);
    if (raw) {
      out.push(mark("cm-md-image-src").range(node.from, node.to));
      return;
    }
    const url = src && imageUrl ? imageUrl(src, baseDir) : null;
    out.push(Decoration.replace({ widget: new ImageWidget(url, alt, src) }).range(node.from, node.to));
  }

  return Decoration.set(out, true);
}

const inlinePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = buildInline(view.state, view.visibleRanges);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.viewportChanged || u.selectionSet || syntaxTree(u.state) !== syntaxTree(u.startState) || u.state.facet(liveBaseDir) !== u.startState.facet(liveBaseDir)) {
        this.decorations = buildInline(u.state, u.view.visibleRanges);
      }
    }
  },
  { decorations: (v) => v.decorations },
);

/* ---------- Tables (block widgets need a state field) ---------- */

/**
 * Whether a code block is drawn as a widget: it sits at the top level and none of its lines is
 * touched by the selection. Inside a list or quote it shares lines with other syntax, so it stays
 * as text there.
 */
function drawnAsWidget(doc: EditorState["doc"], active: Set<number>, n: SyntaxNodeRef): boolean {
  if (n.node.parent?.name !== "Document") return false;
  const last = doc.lineAt(n.to).number;
  for (let i = doc.lineAt(n.from).number; i <= last; i++) if (active.has(i)) return false;
  return true;
}

/** A code block's lines as highlighted runs, with the theme's classes, as the editor shows them. */
function codeWidget(state: EditorState, name: string, from: number, to: number): CodeWidget {
  const doc = state.doc;
  const first = doc.lineAt(from).number;
  let last = doc.lineAt(to).number;
  let skip = 0;
  if (name === "FencedCode") {
    skip = 1;
    // An unclosed fence runs to the end of the document; a closed one ends on its fence line.
    if (last > first && /^\s*(`{3,}|~{3,})\s*$/.test(doc.line(last).text)) last--;
  }
  const lineNos: number[] = [];
  for (let i = first + skip; i <= last; i++) lineNos.push(i);
  const indent = lineNos.map((i) => (name === "CodeBlock" ? (/^( {1,4}|\t)/.exec(doc.line(i).text)?.[0].length ?? 0) : 0));

  const spans: { from: number; to: number; cls: string }[] = [];
  if (lineNos.length) {
    const highlighter = { style: (tags: readonly Tag[]) => highlightingFor(state, tags) };
    highlightTree(syntaxTree(state), highlighter, (f, t, cls) => void spans.push({ from: f, to: t, cls }), doc.line(lineNos[0]).from, doc.line(lineNos.at(-1)!).to);
  }
  let si = 0;
  const lines = lineNos.map((n, k) => {
    const l = doc.line(n);
    const runs: CodeRun[] = [];
    let pos = l.from + indent[k];
    while (si < spans.length && spans[si].to <= pos) si++;
    for (let j = si; pos < l.to; ) {
      const s = spans[j];
      if (!s || s.from >= l.to) {
        runs.push({ text: doc.sliceString(pos, l.to), cls: "" });
        break;
      }
      if (s.from > pos) runs.push({ text: doc.sliceString(pos, s.from), cls: "" });
      const end = Math.min(s.to, l.to);
      const start = Math.max(s.from, pos);
      if (end > start) runs.push({ text: doc.sliceString(start, end), cls: s.cls });
      pos = Math.max(pos, end);
      if (s.to <= l.to) j++;
    }
    return runs;
  });
  if (!lines.length) lines.push([]);
  const key = JSON.stringify([skip, indent, lines]);
  return new CodeWidget(lines, skip, indent, key);
}

/**
 * Tables and code blocks not touched by the selection, drawn as a real table and as a block like
 * the preview's (its long lines scroll inside it, not the page). Pure: tests call it.
 */
export function buildBlocks(state: EditorState): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  const active = activeLines(state);
  const doc = state.doc;
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name === "FencedCode" || n.name === "CodeBlock") {
        if (drawnAsWidget(doc, active, n)) {
          b.add(doc.lineAt(n.from).from, doc.lineAt(n.to).to, Decoration.replace({ widget: codeWidget(state, n.name, n.from, n.to), block: true }));
        }
        return false;
      }
      if (n.name !== "Table") return n.name === "Document" || n.name === "Blockquote" || n.name === "BulletList" || n.name === "OrderedList" || n.name === "ListItem";
      const first = doc.lineAt(n.from);
      const last = doc.lineAt(n.to);
      let touched = false;
      for (let i = first.number; i <= last.number && !touched; i++) touched = active.has(i);
      // Inside a list or quote the table shares lines with other syntax: leave those as text.
      if (!touched && first.from === n.from) {
        b.add(first.from, last.to, Decoration.replace({ widget: new TableWidget(doc.sliceString(first.from, last.to)), block: true }));
      } else {
        for (let i = first.number; i <= last.number; i++) b.add(doc.line(i).from, doc.line(i).from, line("cm-md-table-line"));
      }
      return false;
    },
  });
  return b.finish();
}

const blockField = StateField.define<DecorationSet>({
  create: buildBlocks,
  update(deco, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return buildBlocks(tr.state);
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/* ---------- Paragraph reflow (line-break replacements need a state field) ---------- */

class SoftBreakWidget extends WidgetType {
  eq() {
    return true;
  }
  toDOM() {
    return Object.assign(document.createElement("span"), { textContent: " " });
  }
}
const softBreak = Decoration.replace({ widget: new SoftBreakWidget() });

/**
 * Joins a paragraph's hard-wrapped source lines into one flowing line, as the preview renders
 * them, so prose fills the column the way code blocks and tables do. A break stays where it is
 * next to a line the selection touches (that line is edited as typed, and Enter must visibly make a
 * new line), and at a Markdown hard break (two trailing spaces or a backslash). Pure: tests call it.
 */
export function buildSoftBreaks(state: EditorState): DecorationSet {
  const b = new RangeSetBuilder<Decoration>();
  const active = activeLines(state);
  const doc = state.doc;
  syntaxTree(state).iterate({
    enter: (n) => {
      if (n.name !== "Paragraph") return n.name === "Document" || n.name === "Blockquote" || n.name === "BulletList" || n.name === "OrderedList" || n.name === "ListItem";
      const first = doc.lineAt(n.from).number;
      const last = doc.lineAt(n.to).number;
      let quoted = false;
      for (let p = n.node.parent; p; p = p.parent) if (p.name === "Blockquote") quoted = true;
      for (let i = first; i < last; i++) {
        if (active.has(i) || active.has(i + 1)) continue;
        const l = doc.line(i);
        if (/( {2,}|\\)$/.test(l.text)) continue;
        const next = doc.line(i + 1);
        // The next line's text starts after its indent (and `>` marks inside a quote).
        const lead = (quoted ? /^[ \t>]*/ : /^[ \t]*/).exec(next.text)![0].length;
        const from = l.from + l.text.trimEnd().length;
        const to = Math.min(next.from + lead, n.to);
        b.add(from, to, softBreak);
      }
      return false;
    },
  });
  return b.finish();
}

const softBreakField = StateField.define<DecorationSet>({
  create: buildSoftBreaks,
  update(deco, tr) {
    if (tr.docChanged || tr.selection || syntaxTree(tr.state) !== syntaxTree(tr.startState)) return buildSoftBreaks(tr.state);
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

/* ---------- Table and inline rendering for widgets ---------- */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Inline Markdown in a table cell, kept deliberately small: code, bold, italic, strike, links. */
export function inlineHtml(text: string): string {
  const parts = text.split(/(`[^`]*`)/);
  return parts
    .map((p) => {
      if (/^`[^`]*`$/.test(p)) return `<code>${esc(p.slice(1, -1))}</code>`;
      return esc(p)
        .replace(/\\([\\`*_{}[\]()#+\-.!|~])/g, "$1")
        .replace(/\*\*(.+?)\*\*|__(.+?)__/g, (_m, a, b) => `<strong>${a ?? b}</strong>`)
        .replace(/(^|[^*\w])\*(?!\s)(.+?)\*(?!\w)|(^|\W)_(?!\s)(.+?)_(?!\w)/g, (_m, p1, a, p2, b) => `${p1 ?? p2 ?? ""}<em>${a ?? b}</em>`)
        .replace(/~~(.+?)~~/g, "<del>$1</del>")
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "<span class=\"lnk\">$1</span>");
    })
    .join("");
}

/** Splits a table row on unescaped pipes (not those inside code spans). */
export function splitRow(row: string): string[] {
  let s = row.trim();
  if (s.startsWith("|")) s = s.slice(1);
  if (s.endsWith("|") && !s.endsWith("\\|")) s = s.slice(0, -1);
  const cells: string[] = [];
  let cur = "";
  let code = false;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === "\\" && s[i + 1] === "|") {
      cur += "|";
      i++;
    } else if (ch === "`") {
      code = !code;
      cur += ch;
    } else if (ch === "|" && !code) {
      cells.push(cur.trim());
      cur = "";
    } else cur += ch;
  }
  cells.push(cur.trim());
  return cells;
}

export function renderTable(source: string): string {
  const rows = source.split(/\r\n|\r|\n/).filter((r) => r.trim());
  if (rows.length < 2) return `<pre>${esc(source)}</pre>`;
  const head = splitRow(rows[0]);
  const align = splitRow(rows[1]).map((c) => (/^:-+:$/.test(c) ? "center" : /-:$/.test(c) ? "right" : /^:-/.test(c) ? "left" : ""));
  const cell = (tag: string, text: string, i: number) => `<${tag}${align[i] ? ` style="text-align:${align[i]}"` : ""}>${inlineHtml(text)}</${tag}>`;
  let html = `<table class="cm-md-table"><thead><tr>${head.map((c, i) => cell("th", c, i)).join("")}</tr></thead><tbody>`;
  for (const r of rows.slice(2)) {
    const cells = splitRow(r);
    // Ragged rows: pad or trim to the header's width, as GFM does.
    html += `<tr>${head.map((_h, i) => cell("td", cells[i] ?? "", i)).join("")}</tr>`;
  }
  return html + "</tbody></table>";
}

/* ---------- Look ---------- */

const liveTheme = EditorView.theme({
  "&.cm-md-live .cm-gutters": { display: "none" },
  "&.cm-md-live .cm-content": {
    fontFamily: "var(--f-ui-font)",
    fontSize: "calc(var(--f-code-size) + 2px)",
    lineHeight: "1.65",
    // The reading column; App.svelte sets it to `none` for markdownFullWidth.
    maxWidth: "var(--f-md-measure, 96rem)",
    // A flex item's minimum is its widest line; without this, one long code line would stretch
    // the column (and the prose wrapped in it) past the pane instead of scrolling on its own.
    minWidth: "0",
    margin: "0 auto",
    padding: "28px 32px 40vh",
  },
  "&.cm-md-live .cm-line": { padding: "0" },
  "&.cm-md-live .cm-activeLine": { backgroundColor: "transparent" },
  // ...except a code line keeps its block's shading while the cursor is on it.
  "&.cm-md-live .cm-activeLine.cm-md-block": { backgroundColor: "var(--f-md-code-bg)" },
  ".cm-md-h": { fontWeight: "650", lineHeight: "1.3", color: "var(--f-md-heading, var(--f-text))" },
  ".cm-md-h1": { fontSize: "1.75em", paddingTop: "0.5em !important" },
  ".cm-md-h2": { fontSize: "1.4em", paddingTop: "0.45em !important" },
  ".cm-md-h3": { fontSize: "1.18em", paddingTop: "0.35em !important" },
  ".cm-md-h4": { fontSize: "1.05em" },
  ".cm-md-h5, .cm-md-h6": { fontSize: "1em", color: "var(--f-secondary)" },
  ".cm-md-setext-mark": { color: "var(--f-muted)" },
  ".cm-md-em": { fontStyle: "italic" },
  ".cm-md-strong": { fontWeight: "700" },
  ".cm-md-strike, .cm-md-done": { textDecoration: "line-through", color: "var(--f-secondary)" },
  ".cm-md-code": {
    fontFamily: "var(--f-code-font)",
    fontSize: "0.88em",
    backgroundColor: "var(--f-md-code-bg)",
    borderRadius: "3px",
    padding: "0.1em 0.3em",
  },
  ".cm-md-link": { color: "var(--f-link)", textDecoration: "underline", textDecorationThickness: "1px", textUnderlineOffset: "2px", cursor: "pointer" },
  ".cm-md-bullet": { display: "inline-block", width: "1.1em", color: "var(--f-signal-text)" },
  ".cm-md-listmark": { color: "var(--f-signal-text)" },
  ".cm-md-li": { display: "inline-block", boxSizing: "border-box", paddingRight: "0.5em", textAlign: "right", textIndent: "0", color: "var(--f-signal-text)" },
  ".cm-md-task": { margin: "0 0.45em 0 0", verticalAlign: "-0.1em", accentColor: "var(--f-signal)", cursor: "pointer" },
  ".cm-md-quote": { color: "var(--f-secondary)", borderLeft: "3px solid var(--f-md-quote)", paddingLeft: "14px !important" },
  ".cm-md-hr": { backgroundImage: "linear-gradient(var(--f-md-rule), var(--f-md-rule))", backgroundSize: "100% 1px", backgroundPosition: "center", backgroundRepeat: "no-repeat" },
  ".cm-md-block": {
    fontFamily: "var(--f-code-font)",
    fontSize: "var(--f-code-size)",
    lineHeight: "var(--f-code-lh)",
    backgroundColor: "var(--f-md-code-bg)",
    padding: "0 14px !important",
    // A block being edited is plain lines, so it can't scroll on its own as the drawn block does:
    // a line wider than the column wraps, anywhere if it must (a URL). Letting it run on spilled
    // it past the shading and gave Live a sideways scrollbar sized only while it was on screen.
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    boxSizing: "border-box",
  },
  // A block the cursor isn't in, as the preview's <pre>: long lines scroll inside it.
  ".cm-md-codeblock": { cursor: "text" },
  ".cm-md-codeblock pre": {
    margin: "0",
    fontFamily: "var(--f-code-font)",
    fontSize: "var(--f-code-size)",
    lineHeight: "var(--f-code-lh)",
    backgroundColor: "var(--f-md-code-bg)",
    borderRadius: "4px",
    padding: "10px 14px",
    whiteSpace: "pre",
    overflowX: "auto",
  },
  // 10px top and bottom, as the preview's <pre>.
  ".cm-md-block-first": { borderRadius: "4px 4px 0 0", paddingTop: "10px !important" },
  ".cm-md-block-last": { borderRadius: "0 0 4px 4px", paddingBottom: "10px !important" },
  // A fence the cursor isn't on folds to nothing, leaving the block's padding (the preview shows no
  // fences). Moving onto it shows the ``` and language again.
  ".cm-md-fence": { fontSize: "0", lineHeight: "0", color: "var(--f-muted)" },
  ".cm-md-html": { color: "var(--f-secondary)", fontFamily: "var(--f-code-font)", fontSize: "0.88em" },
  ".cm-md-table-line": { fontFamily: "var(--f-code-font)", fontSize: "var(--f-code-size)", whiteSpace: "pre", overflowWrap: "normal" },
  ".cm-md-table-wrap": { padding: "6px 0", overflowX: "auto", cursor: "text" },
  ".cm-md-table": { borderCollapse: "collapse", fontSize: "0.95em" },
  ".cm-md-table th, .cm-md-table td": { border: "1px solid var(--f-md-rule)", padding: "4px 10px", textAlign: "left" },
  ".cm-md-table th": { fontWeight: "650", backgroundColor: "var(--f-md-code-bg)" },
  ".cm-md-table code": { fontFamily: "var(--f-code-font)", fontSize: "0.9em" },
  ".cm-md-table .lnk": { color: "var(--f-link)" },
  ".cm-md-image": { display: "block", maxWidth: "100%", maxHeight: "28rem", margin: "6px 0", borderRadius: "3px" },
  ".cm-md-image-missing, .cm-md-image-src": { color: "var(--f-secondary)", fontStyle: "italic" },
});

/** Ctrl+click (or a plain click when not editing that line) on a link follows it. */
function linkClicks(open: (href: string) => void) {
  return EditorView.domEventHandlers({
    mousedown(e) {
      const el = (e.target as HTMLElement).closest?.("[data-href]") as HTMLElement | null;
      if (!el || !(e.ctrlKey || e.metaKey)) return false;
      e.preventDefault();
      open(el.dataset.href!);
      return true;
    },
  });
}

/** The live view. `openLink` follows a link's target (a URL, a relative file or `#anchor`). */
export function markdownLive(openLink: (href: string) => void): Extension {
  // Live is for reading: the page wraps to the column, whatever the wordWrap setting, and never
  // scrolls sideways. Drawn code blocks and tables scroll inside their own box, as in the preview;
  // a code block being edited wraps its long lines, and a table's source line opts out (liveTheme).
  return [EditorView.editorAttributes.of({ class: "cm-md-live" }), EditorView.lineWrapping, inlinePlugin, blockField, softBreakField, liveTheme, linkClicks(openLink), auditFilter];
}

/** Only the audit, for tests and for the text view (task toggles from the preview use it too). */
export const liveAudit: Extension = auditFilter;

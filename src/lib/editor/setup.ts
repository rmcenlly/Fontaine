import { Compartment, EditorState, type Extension } from "@codemirror/state";
import {
  Decoration,
  EditorView,
  ViewPlugin,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLineGutter,
  highlightTrailingWhitespace,
  highlightWhitespace,
  scrollPastEnd,
  type DecorationSet,
  type ViewUpdate,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from "@codemirror/view";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { defaultKeymap, history, historyKeymap, indentWithTab } from "@codemirror/commands";
import { highlightSelectionMatches, search, searchKeymap, openSearchPanel } from "@codemirror/search";
import { bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language";
import type { Eol } from "../ipc/files";
import { editorHighlight } from "../theme/runtime.svelte";
import { settings } from "../settings.svelte";

export const highlightC = new Compartment();
export const lineSepC = new Compartment();
export const featuresC = new Compartment();
export const wrapC = new Compartment();
export const indentC = new Compartment();
export const readOnlyC = new Compartment();
export const languageC = new Compartment();
/** Markdown live view (decorations); empty in every other view. */
export const liveC = new Compartment();
/** Editor options from settings (line numbers, whitespace, cursor blink, scroll past end). */
export const prefsC = new Compartment();
/** Git gutter (lib/git/gutter.ts), on for files in a repository. */
export const gitC = new Compartment();

export const EOL_STR: Record<Eol, string> = { lf: "\n", crlf: "\r\n", cr: "\r" };

export interface DocOptions {
  eol: Eol;
  large: boolean;
  readonly: boolean;
  wrap: boolean;
  tabSize: number;
  insertSpaces: boolean;
}

const activeLineDeco = Decoration.line({ class: "cm-activeLine" });

/**
 * The current-line band, only on lines with a bare cursor (as VS Code). The selection layer sits
 * behind the text, so a theme's opaque line highlight would hide any selection on that line;
 * CodeMirror's own highlightActiveLine marks the line of every selection head, selected or not.
 */
export function activeLineSet(state: EditorState, lineStart: (pos: number) => number): DecorationSet {
  const starts = new Set<number>();
  for (const r of state.selection.ranges) if (r.empty) starts.add(lineStart(r.head));
  return Decoration.set([...starts].sort((a, b) => a - b).map((p) => activeLineDeco.range(p)));
}

const activeLineWhenEmpty = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) {
      this.decorations = this.build(view);
    }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged) this.decorations = this.build(u.view);
    }
    build(view: EditorView) {
      return activeLineSet(view.state, (pos) => view.lineBlockAt(pos).from);
    }
  },
  { decorations: (v) => v.decorations },
);

/** Features that cost time proportional to document size; dropped in large-file mode. */
function features(large: boolean): Extension {
  if (large) return [];
  return [bracketMatching(), highlightSelectionMatches(), indentOnInput(), activeLineWhenEmpty];
}

export function indentExt(tabSize: number, insertSpaces: boolean): Extension {
  return [EditorState.tabSize.of(tabSize), indentUnit.of(insertSpaces ? " ".repeat(tabSize) : "\t")];
}

/** The settings `prefsExt` reads; Editor.svelte reconfigures open documents when this changes. */
export const prefsKey = () => `${settings.lineNumbers}|${settings.renderWhitespace}|${settings.cursorBlinking}|${settings.scrollBeyondLastLine}|${settings.autoCloseBrackets}`;

export function prefsExt(): Extension {
  return [
    settings.lineNumbers ? [lineNumbers(), highlightActiveLineGutter()] : [],
    // drawSelection's blink rate 0 keeps the cursor steady.
    drawSelection(settings.cursorBlinking ? {} : { cursorBlinkRate: 0 }),
    settings.renderWhitespace === "all" ? highlightWhitespace() : settings.renderWhitespace === "trailing" ? highlightTrailingWhitespace() : [],
    settings.scrollBeyondLastLine ? scrollPastEnd() : [],
    // Before the main keymap (prefsC comes first), so Backspace between a pair removes both.
    settings.autoCloseBrackets ? [closeBrackets(), keymap.of(closeBracketsKeymap)] : [],
  ];
}

export function wrapExt(wrap: boolean): Extension {
  return wrap ? EditorView.lineWrapping : [];
}

export function highlightExt(large: boolean): Extension {
  return large ? [] : syntaxHighlighting(editorHighlight());
}

/** Editor chrome themed entirely from Fontaine's `--f-*` variables, so theme switches need no reconfigure. */
export const fontaineEditorTheme = EditorView.theme({
  "&": { color: "var(--f-text)", backgroundColor: "var(--f-paper)", height: "100%", fontSize: "var(--f-code-size)" },
  ".cm-scroller": { fontFamily: "var(--f-code-font)", lineHeight: "var(--f-code-lh)", fontVariantLigatures: "var(--f-code-ligatures, none)" },
  ".cm-content": { caretColor: "var(--f-caret)", padding: "10px 0" },
  ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--f-caret)", borderLeftWidth: "2px" },
  "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, ::selection": {
    backgroundColor: "var(--f-selection)",
  },
  ".cm-selectionBackground": { backgroundColor: "var(--f-selection-inactive)" },
  ".cm-activeLine": { backgroundColor: "var(--f-current-line)" },
  ".cm-gutters": { backgroundColor: "var(--f-paper)", color: "var(--f-muted)", border: "none", paddingLeft: "6px" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 8px", minWidth: "40px" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--f-line-active)" },
  ".cm-matchingBracket": { backgroundColor: "var(--f-bracket-bg)", outline: "1px solid var(--f-bracket-border)" },
  ".cm-selectionMatch": { backgroundColor: "var(--f-find-match-other)" },
  ".cm-searchMatch": { backgroundColor: "var(--f-find-match-other)" },
  ".cm-searchMatch.cm-searchMatch-selected": { backgroundColor: "var(--f-find-match)" },
  ".cm-specialChar": { color: "var(--f-signal-text)" },
  // Whitespace dots in the theme's whitespace colour (renderWhitespace); tabs keep CodeMirror's arrow.
  ".cm-highlightSpace": { backgroundImage: "radial-gradient(circle at 50% 55%, var(--f-whitespace) 11%, transparent 12%)" },
  ".cm-trailingSpace": { backgroundColor: "color-mix(in srgb, var(--f-signal) 22%, transparent)" },
  ".cm-panels": { backgroundColor: "var(--f-chrome-2)", color: "var(--f-chrome-fg)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--f-chrome-edge)" },
});

export interface EditorHooks {
  onDocChanged: (state: EditorState) => void;
  onSelection: (state: EditorState) => void;
  onFocus?: () => void;
}

const appKeymap = keymap.of([
  // Ctrl+H opens find with the replace field (VS Code muscle memory).
  {
    key: "Mod-h",
    run: (view) => {
      openSearchPanel(view);
      requestAnimationFrame(() => view.dom.querySelector<HTMLInputElement>(".cm-search input[name=replace]")?.focus());
      return true;
    },
  },
]);

export function createDocState(text: string, opts: DocOptions, hooks: EditorHooks): EditorState {
  return EditorState.create({
    doc: text,
    extensions: [
      lineSepC.of(EditorState.lineSeparator.of(EOL_STR[opts.eol])),
      prefsC.of(prefsExt()),
      gitC.of([]),
      highlightSpecialChars(),
      history(),
      dropCursor(),
      EditorState.allowMultipleSelections.of(true),
      rectangularSelection(),
      crosshairCursor(),
      search({ top: true }),
      featuresC.of(features(opts.large)),
      highlightC.of(highlightExt(opts.large)),
      languageC.of([]),
      liveC.of([]),
      wrapC.of(wrapExt(opts.wrap && !opts.large)),
      indentC.of(indentExt(opts.tabSize, opts.insertSpaces)),
      readOnlyC.of(EditorState.readOnly.of(opts.readonly)),
      appKeymap,
      keymap.of([...defaultKeymap, ...historyKeymap, ...searchKeymap, indentWithTab]),
      fontaineEditorTheme,
      EditorView.updateListener.of((u) => {
        if (u.docChanged) hooks.onDocChanged(u.state);
        if (u.docChanged || u.selectionSet) hooks.onSelection(u.state);
        if (u.focusChanged && u.view.hasFocus) hooks.onFocus?.();
      }),
    ],
  });
}

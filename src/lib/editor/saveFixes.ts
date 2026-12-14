import type { ChangeSpec, EditorState } from "@codemirror/state";

/**
 * The on-save edits the settings ask for: trailing spaces and tabs removed (not in Markdown, where
 * two trailing spaces are a line break) and a final line break added. Pure: tests call it.
 */
export function saveFixes(state: EditorState, opts: { trim: boolean; finalNewline: boolean; markdown: boolean }): ChangeSpec[] {
  const changes: ChangeSpec[] = [];
  const doc = state.doc;
  if (opts.trim && !opts.markdown) {
    for (let n = 1; n <= doc.lines; n++) {
      const l = doc.line(n);
      const m = /[ \t]+$/.exec(l.text);
      if (m) changes.push({ from: l.to - m[0].length, to: l.to });
    }
  }
  if (opts.finalNewline && doc.length && doc.line(doc.lines).length) changes.push({ from: doc.length, insert: state.lineBreak });
  return changes;
}

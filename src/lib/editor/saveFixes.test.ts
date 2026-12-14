import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { saveFixes } from "./saveFixes";

const fixed = (doc: string, opts: { trim?: boolean; finalNewline?: boolean; markdown?: boolean }, sep?: string) => {
  const s = EditorState.create({ doc, extensions: sep ? EditorState.lineSeparator.of(sep) : [] });
  const changes = saveFixes(s, { trim: !!opts.trim, finalNewline: !!opts.finalNewline, markdown: !!opts.markdown });
  return s.update({ changes }).state.sliceDoc();
};

describe("save fixes", () => {
  it("trims spaces and tabs at line ends", () => {
    expect(fixed("a  \nb\t\n  c", { trim: true })).toBe("a\nb\n  c");
  });
  it("leaves Markdown's two-space line breaks alone", () => {
    expect(fixed("hard  \nbreak", { trim: true, markdown: true })).toBe("hard  \nbreak");
  });
  it("adds one final line break in the file's own line ending", () => {
    expect(fixed("a\r\nb", { finalNewline: true }, "\r\n")).toBe("a\r\nb\r\n");
    expect(fixed("a\n", { finalNewline: true })).toBe("a\n");
    expect(fixed("", { finalNewline: true })).toBe("");
  });
  it("changes nothing when both are off", () => {
    expect(fixed("a  ", {})).toBe("a  ");
  });
});

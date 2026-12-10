import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { lineSepC, EOL_STR } from "./setup";
import type { Eol } from "../ipc/files";

// The same separator setup createDocState uses (the full state needs a DOM for view extensions).
const docState = (text: string, eol: Eol) =>
  EditorState.create({ doc: text, extensions: lineSepC.of(EditorState.lineSeparator.of(EOL_STR[eol])) });

describe("document line separators", () => {
  it("doc.toString() would lose CRLF (why saves must use sliceDoc)", () => {
    expect(docState("a\r\nb", "crlf").doc.toString()).toBe("a\nb");
  });

  it("round-trips CRLF text byte for byte after an edit", () => {
    const state = docState("a\r\nb\r\n", "crlf");
    const edited = state.update({ changes: { from: state.doc.length, insert: "c\r\n" } }).state;
    expect(edited.sliceDoc()).toBe("a\r\nb\r\nc\r\n");
  });

  it("keeps a stray LF inside a CRLF document as-is (mixed files are not silently normalised)", () => {
    expect(docState("a\r\nb\nc\r\n", "crlf").sliceDoc()).toBe("a\r\nb\nc\r\n");
  });

  it("converts the whole document when the separator is reconfigured", () => {
    const state = docState("a\nb\n", "lf");
    const crlf = state.update({ effects: lineSepC.reconfigure(EditorState.lineSeparator.of(EOL_STR.crlf)) }).state;
    expect(crlf.sliceDoc()).toBe("a\r\nb\r\n");
  });
});

import { describe, expect, it } from "vitest";
import { EditorState } from "@codemirror/state";
import { ensureSyntaxTree } from "@codemirror/language";
import { markdown, markdownLanguage } from "@codemirror/lang-markdown";
import type { DecorationSet } from "@codemirror/view";
import { buildInline, buildSoftBreaks, buildBlocks, inlineHtml, liveAudit, liveEdit, renderTable, splitRow, taskToggle } from "./markdownLive";
import { codeLanguageId } from "./languagePacks";
import { resolveLocal } from "../ipc/markdown";
import { findHeadingLine, slug } from "../markdown/links";

function stateOf(doc: string, cursor = 0, sep: string | undefined = undefined) {
  const s = EditorState.create({
    doc,
    selection: { anchor: cursor },
    extensions: [markdown({ base: markdownLanguage }), liveAudit, ...(sep ? [EditorState.lineSeparator.of(sep)] : [])],
  });
  ensureSyntaxTree(s, s.doc.length, 5000);
  return s;
}

const all = (s: EditorState) => [{ from: 0, to: s.doc.length }];

/** Ranges of replace decorations (hidden text or widgets). */
function replaced(set: DecorationSet): [number, number][] {
  const out: [number, number][] = [];
  set.between(0, 1e9, (from, to, d) => {
    if (from < to && (d.spec.widget !== undefined || (!d.spec.class && !d.spec.attributes))) out.push([from, to]);
  });
  return out;
}

function classesAt(set: DecorationSet, pos: number): string[] {
  const out: string[] = [];
  set.between(pos, pos, (_f, _t, d) => {
    if (d.spec.class) out.push(d.spec.class);
  });
  return out;
}

const DOC = ["# Title", "", "Some *em* and **strong** and `code`.", "", "- [ ] todo", "- [x] done", "", "| a | b |", "|---|--:|", "| 1 |", "", "after"].join("\n");

describe("markdown live view", () => {
  it("hides heading marks except on the cursor's line", () => {
    const away = stateOf(DOC, DOC.length);
    expect(replaced(buildInline(away, all(away)))).toContainEqual([0, 2]);
    const on = stateOf(DOC, 3);
    expect(replaced(buildInline(on, all(on)))).not.toContainEqual([0, 2]);
    expect(classesAt(buildInline(on, all(on)), 0).join(" ")).toContain("cm-md-h1");
  });

  it("hides emphasis and code marks, and keeps their text styled", () => {
    const s = stateOf(DOC, DOC.length);
    const line = s.doc.line(3);
    const r = replaced(buildInline(s, all(s))).filter(([f]) => f >= line.from && f <= line.to);
    // * * ** ** ` `
    expect(r.length).toBe(6);
    const em = line.from + line.text.indexOf("em");
    expect(classesAt(buildInline(s, all(s)), em + 1)).toContain("cm-md-em");
  });

  it("draws a table when the cursor is outside it, and shows its source inside", () => {
    const away = stateOf(DOC, 0);
    let widgets = 0;
    buildBlocks(away).between(0, 1e9, (_f, _t, d) => void (d.spec.block && widgets++));
    expect(widgets).toBe(1);
    const inside = stateOf(DOC, DOC.indexOf("| 1 |") + 2);
    let lines = 0;
    buildBlocks(inside).between(0, 1e9, (_f, _t, d) => void (d.spec.class === "cm-md-table-line" && lines++));
    expect(lines).toBe(3);
  });

  it("draws a code block without its fences when the cursor is outside it, and its lines inside", () => {
    const doc = ["Intro", "", "```sh", "a long line", "", "  two", "```", "", "    indented", "    code", "", "- item", "  ```", "  listed", "  ```", "", "end"].join("\n");
    type W = { lines: { text: string }[][]; skip: number; indent: number[] };
    const widgets = (s: EditorState) => {
      const out: { from: number; to: number; w: W }[] = [];
      buildBlocks(s).between(0, 1e9, (from, to, d) => void (d.spec.block && out.push({ from, to, w: d.spec.widget as W })));
      return out;
    };
    const text = (w: W) => w.lines.map((l) => l.map((r) => r.text).join(""));
    const away = stateOf(doc, 0);
    const ws = widgets(away);
    // The fenced block (fences hidden) and the indented one (indent stripped); not the listed one,
    // which shares its lines with the list.
    expect(ws.map((x) => text(x.w))).toEqual([["a long line", "", "  two"], ["indented", "code"]]);
    expect(ws.map((x) => away.sliceDoc(x.from, x.to))).toEqual(["```sh\na long line\n\n  two\n```", "    indented\n    code"]);
    expect(ws[0].w.skip).toBe(1);
    expect(ws[1].w.indent).toEqual([4, 4]);
    // No line styling under a drawn block; the listed block keeps its shaded lines.
    const inline = buildInline(away, all(away));
    expect(classesAt(inline, doc.indexOf("a long line")).join(" ")).not.toContain("cm-md-block");
    expect(classesAt(inline, doc.indexOf("  listed")).join(" ")).toContain("cm-md-block");
    // The cursor in a block shows its source as shaded lines instead.
    const inside = stateOf(doc, doc.indexOf("two"));
    expect(widgets(inside).map((x) => text(x.w))).toEqual([["indented", "code"]]);
    expect(classesAt(buildInline(inside, all(inside)), doc.indexOf("a long line")).join(" ")).toContain("cm-md-block");
  });

  it("draws an unclosed fence to the end of the document", () => {
    const doc = "```\nopen\nstill";
    let lines: string[] = [];
    buildBlocks(stateOf("x\n\n" + doc, 0)).between(0, 1e9, (_f, _t, d) => {
      if (d.spec.block) lines = (d.spec.widget as { lines: { text: string }[][] }).lines.map((l) => l.map((r) => r.text).join(""));
    });
    expect(lines).toEqual(["open", "still"]);
  });

  it("joins a paragraph's wrapped lines, except next to the cursor and at hard breaks", () => {
    const doc = ["one a", "one b ", "one c", "", "hard  ", "break", "", "- item", "  more", "", "> quote", "> more", "", "```", "code", "next", "```"].join("\n");
    const joined = (s: EditorState) => replaced(buildSoftBreaks(s)).map(([f, t]) => s.sliceDoc(f, t));
    const away = stateOf(doc, doc.length);
    // "one a|one b |one c", "- item|more", "> quote|more"; not the hard break or the code.
    expect(joined(away)).toEqual(["\n", " \n", "\n  ", "\n> "]);
    // The cursor on "one b" keeps both of its breaks; the other paragraphs stay joined.
    const on = stateOf(doc, doc.indexOf("one b"));
    expect(joined(on)).toEqual(["\n  ", "\n> "]);
  });

  it("never changes the document while the cursor walks every line", () => {
    for (const sep of ["\n", "\r\n"]) {
      const doc = DOC.replace(/\n/g, sep);
      let s = stateOf(doc, 0, sep);
      for (let n = 1; n <= s.doc.lines; n++) {
        s = s.update({ selection: { anchor: s.doc.line(n).from } }).state;
        buildInline(s, all(s));
        buildBlocks(s);
        buildSoftBreaks(s);
      }
      expect(s.sliceDoc()).toBe(doc);
    }
  });

  it("toggles a task by swapping one character, both ways", () => {
    const s = stateOf(DOC);
    const at = DOC.indexOf("[ ]");
    const once = taskToggle(s, at)!.state;
    expect(once.sliceDoc()).toBe(DOC.replace("- [ ] todo", "- [x] todo"));
    const back = taskToggle(once, at)!.state;
    expect(back.sliceDoc()).toBe(DOC);
    expect(taskToggle(s, 0)).toBeNull();
  });

  it("audit: blocks any change of its own that isn't a task swap; leaves typing alone", () => {
    const s = stateOf(DOC);
    const bad = s.update({ changes: { from: 0, to: 2, insert: "" }, annotations: liveEdit.of("task") });
    expect(bad.docChanged).toBe(false);
    const sneaky = s.update({ changes: { from: DOC.indexOf("[ ]") + 1, to: DOC.indexOf("[ ]") + 2, insert: "xx" }, annotations: liveEdit.of("task") });
    expect(sneaky.docChanged).toBe(false);
    const typing = s.update({ changes: { from: 0, insert: "x" }, userEvent: "input.type" });
    expect(typing.state.sliceDoc()).toBe("x" + DOC);
  });

  it("renders ragged tables to the header's width, with alignment and escaped pipes", () => {
    const html = renderTable("| a | b | c |\n|:-|:-:|-:|\n| 1 |\n| x \\| y | `p|q` | 3 | extra |");
    expect(html.match(/<tr>/g)!.length).toBe(3);
    expect(html.match(/<td/g)!.length).toBe(6);
    expect(html).toContain('style="text-align:center"');
    expect(html).toContain("x | y");
    expect(html).toContain("<code>p|q</code>");
    expect(html).not.toContain("extra");
    expect(splitRow("a | b")).toEqual(["a", "b"]);
    expect(inlineHtml("**b** and *i* <script>")).toBe("<strong>b</strong> and <em>i</em> &lt;script&gt;");
  });
});

describe("markdown helpers", () => {
  it("maps fenced code info strings to language packs", () => {
    expect(codeLanguageId("ts")).toBe("typescript");
    expect(codeLanguageId("Python")).toBe("python");
    expect(codeLanguageId("c++ {.numbered}")).toBe("cpp");
    expect(codeLanguageId("bash")).toBe("shell");
    expect(codeLanguageId("klingon")).toBeNull();
    expect(codeLanguageId("")).toBeNull();
  });

  it("resolves local link and image targets against the document folder", () => {
    expect(resolveLocal("img/a.png", "C:\\docs")).toBe("C:\\docs\\img\\a.png");
    expect(resolveLocal("../b.md#part", "C:\\docs\\sub")).toBe("C:\\docs\\b.md");
    expect(resolveLocal("my%20file.md", "C:\\docs")).toBe("C:\\docs\\my file.md");
    expect(resolveLocal("D:/x/y.png", "C:\\docs")).toBe("D:\\x\\y.png");
    expect(resolveLocal("https://example.com/a.png", "C:\\docs")).toBeNull();
    expect(resolveLocal("#anchor", "C:\\docs")).toBeNull();
    expect(resolveLocal("a.png", null)).toBeNull();
  });

  it("finds headings by GitHub slug, ignoring fenced code", () => {
    expect(slug("Hello, World! 2")).toBe("hello-world-2");
    const lines = ["```", "# not this", "```", "## Set up the thing", "text"];
    expect(findHeadingLine(lines, "set-up-the-thing")).toBe(3);
    expect(findHeadingLine(lines, "not-this")).toBe(-1);
  });
});

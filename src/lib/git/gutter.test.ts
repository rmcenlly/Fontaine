import { describe, expect, it } from "vitest";
import { Chunk } from "@codemirror/merge";
import { Text } from "@codemirror/state";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DIFF, revertChange, stageChunk, textOf, toHunk, type GitBase } from "./gutter";

const base = (raw: string): GitBase => ({ ...textOf(raw), bom: false, lossy: false });
const doc = (s: string) => Text.of(s.split("\n"));

/** Reverts chunks one at a time (re-diffing after each) until none are left. */
function revertAll(a: string, b: string): string {
  const bs = base(a);
  let d = doc(b);
  for (let guard = 0; guard < 50; guard++) {
    const chunks = Chunk.build(bs.text, d);
    if (!chunks.length) return d.toString();
    const ch = revertChange(bs, d, toHunk(chunks[0]));
    d = d.replace(ch.from, ch.to, Text.of(ch.insert.split("\n")));
  }
  throw new Error("did not converge");
}

/** Stages chunks one at a time until the base matches the document. */
function stageAll(a: string, b: string): string {
  let raw = a;
  const d = doc(b);
  for (let guard = 0; guard < 50; guard++) {
    const bs = base(raw);
    const chunks = Chunk.build(bs.text, d);
    if (!chunks.length) return raw;
    raw = stageChunk(bs, d, toHunk(chunks[0]));
  }
  throw new Error("did not converge");
}

const cases: [string, string][] = [
  ["one\ntwo\nthree\n", "one\nTWO\nthree\n"],
  ["one\ntwo\nthree", "one\ntwo\nthree\nfour"],
  ["one\ntwo\nthree\n", "zero\none\ntwo\nthree\n"],
  ["one\ntwo\nthree", "one\nthree"],
  ["x\ny", "x"],
  ["x", "x\ny"],
  ["x\ny", "x\nz"],
  ["a\nb\nc\nd\ne\nf\ng\nh", "a\nB\nc\nd\ne\nf\nG\nh\ni"],
  ["", "new\nfile\n"],
  ["gone\nfile\n", ""],
  ["same\n", "same"],
  ["a\nb\nc\n", "c\nb\na\n"],
];

describe("git gutter hunks", () => {
  it.each(cases)("reverting every chunk restores the base: %j → %j", (a, b) => {
    expect(revertAll(a, b)).toBe(a);
  });

  it.each(cases)("staging every chunk yields the document: %j → %j", (a, b) => {
    expect(stageAll(a, b)).toBe(b);
  });

  it("random edits round-trip", () => {
    let seed = 7;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
    const words = ["a", "b", "c", "d", "", "e"];
    for (let i = 0; i < 300; i++) {
      const lines = Array.from({ length: rnd(7) }, () => words[rnd(words.length)]);
      const a = lines.join("\n");
      const mut = [...lines];
      for (let k = rnd(4); k >= 0; k--) {
        const at = rnd(mut.length + 1);
        const r = rnd(3);
        if (r === 0) mut.splice(at, 0, words[rnd(words.length)]);
        else if (r === 1) mut.splice(at, 1);
        else mut.splice(at, 1, "X" + rnd(9));
      }
      const b = mut.join("\n");
      expect(revertAll(a, b), `${JSON.stringify(a)} → ${JSON.stringify(b)}`).toBe(a);
      expect(stageAll(a, b), `${JSON.stringify(a)} → ${JSON.stringify(b)}`).toBe(b);
    }
  });

  it("keeps CRLF line breaks of the staged version", () => {
    const bs = base("one\r\ntwo\r\n");
    const d = doc("one\nTWO\n");
    const [c] = Chunk.build(bs.text, d);
    expect(stageChunk(bs, d, toHunk(c))).toBe("one\r\nTWO\r\n");
  });
});

describe("diff settings", () => {
  it("keeps nearby hunks apart next to a large replacement", () => {
    // A real edit (StatusBar.svelte during M6) that the merge views' default merged into one
    // chunk spanning unchanged lines. git sees four hunks.
    const dir = join(dirname(fileURLToPath(import.meta.url)), "fixtures");
    const a = doc(readFileSync(join(dir, "diff-before.txt"), "utf8"));
    const b = doc(readFileSync(join(dir, "diff-after.txt"), "utf8"));
    expect(Chunk.build(a, b, DIFF).length).toBe(4);
    expect(Chunk.build(a, b, { scanLimit: 500 }).length).toBe(2);
  });
});

import { describe, expect, it } from "vitest";
import { fuzzy } from "./overlays.svelte";

describe("fuzzy", () => {
  it("highlights a literal word as one run", () => {
    const m = fuzzy("encoding", "File: Change File Encoding")!;
    expect(m.hits).toEqual([18, 19, 20, 21, 22, 23, 24, 25]);
  });

  it("prefers a word-start occurrence over an earlier mid-word one", () => {
    const m = fuzzy("tab", "stable/tabs.ts")!;
    expect(m.hits[0]).toBe(7);
  });

  it("ranks a literal match above a scattered one", () => {
    const literal = fuzzy("save", "File: Save All")!;
    const scattered = fuzzy("save", "Show All Values Everywhere")!;
    expect(literal.score).toBeGreaterThan(scattered.score);
  });

  it("falls back to subsequence matching", () => {
    expect(fuzzy("tss", "tabs.svelte.ts")).not.toBeNull();
    expect(fuzzy("xyz", "tabs.svelte.ts")).toBeNull();
  });
});

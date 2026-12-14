import { describe, expect, it } from "vitest";
import { allLanguages } from "./languages";
import { loadLanguage, loadLanguageSupport } from "./languagePacks";

describe("language packs", () => {
  // Every language the picker offers loads, or is deliberately plain (CodeMirror has no Makefile or
  // Batch mode), so a renamed export or a missing package fails here rather than silently leaving
  // a file uncoloured.
  const noPack = new Set(["plaintext", "makefile", "bat"]);

  for (const { id } of allLanguages()) {
    it(`${id} ${noPack.has(id) ? "stays plain" : "loads"}`, async () => {
      const ext = await loadLanguage(id);
      if (noPack.has(id)) expect(ext).toBeNull();
      else expect(ext).not.toBeNull();
    });
  }
});

describe("YAML highlighting", () => {
  it("colours plain values as strings and keeps keys as properties", async () => {
    const { highlightTree, tagHighlighter, tags } = await import("@lezer/highlight");
    const support = await loadLanguageSupport("yaml");
    const doc = "name: web\nport: 8080\nlist:\n  - item\n";
    const tree = support!.language.parser.parse(doc);
    const marks: string[] = [];
    const hl = tagHighlighter([
      { tag: tags.string, class: "str" },
      { tag: tags.definition(tags.propertyName), class: "key" },
    ]);
    highlightTree(tree, hl, (from, to, cls) => marks.push(`${doc.slice(from, to)}=${cls}`));
    expect(marks).toEqual(["name=key", "web=str", "port=key", "8080=str", "list=key", "item=str"]);
  });
});

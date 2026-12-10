import { describe, expect, it } from "vitest";
import { allLanguages } from "./languages";
import { loadLanguage } from "./languagePacks";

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

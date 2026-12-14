import { describe, expect, it } from "vitest";
import { DEFAULTS, codeLineHeight, excludePatterns } from "./settings.svelte";
import { GROUPS, SETTINGS_UI, filterSettings, fromDisplay, toDisplay } from "./settingsUi";

describe("settings editor", () => {
  it("shows every setting exactly once, in a known group", () => {
    const keys = SETTINGS_UI.map((d) => d.key);
    expect([...keys].sort()).toEqual(Object.keys(DEFAULTS).sort());
    expect(new Set(keys).size).toBe(keys.length);
    for (const d of SETTINGS_UI) expect(GROUPS).toContain(d.group);
  });

  it("finds settings by any words, in any order", () => {
    expect(filterSettings("wrap")[0].key).toBe("wordWrap");
    expect(filterSettings("theme dark").map((d) => d.key)).toContain("themeDark");
    expect(filterSettings("terminal font").map((d) => d.key)).toEqual(["terminalFontFamily", "terminalFontSize"]);
    expect(filterSettings("zoom")[0].key).toBe("baseZoom");
    expect(filterSettings("colour").map((d) => d.key)).toContain("theme");
    expect(filterSettings("")).toHaveLength(SETTINGS_UI.length);
  });

  it("edits the large-file threshold in MB", () => {
    expect(toDisplay("largeFileBytes", DEFAULTS.largeFileBytes)).toBe(2);
    expect(fromDisplay("largeFileBytes", 2)).toBe(DEFAULTS.largeFileBytes);
    expect(toDisplay("tabSize", 4)).toBe(4);
  });
});

describe("line height", () => {
  it("follows VS Code: 0 is automatic, below 8 multiplies, 8 and up is px", () => {
    expect(codeLineHeight(13, 0)).toBe(20);
    expect(codeLineHeight(14, 0)).toBe(22);
    expect(codeLineHeight(13, 1.5)).toBe(20);
    expect(codeLineHeight(13, 24)).toBe(24);
  });
});

describe("files to hide", () => {
  it("splits on commas and line breaks, dropping blanks and comments", () => {
    expect(excludePatterns(" dist, *.tmp ,,\n/build\n# note\n")).toEqual(["dist", "*.tmp", "/build"]);
    expect(excludePatterns("")).toEqual([]);
  });

  it("is found by searching for gitignore or hide", () => {
    expect(filterSettings("gitignore")[0].key).toBe("filesUseGitignore");
    expect(filterSettings("hide").map((d) => d.key)).toContain("filesExclude");
  });
});

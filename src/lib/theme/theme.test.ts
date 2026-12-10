import { describe, expect, it } from "vitest";
import { tags as t } from "@lezer/highlight";
import { contrast, flatten, mix, parseHex } from "./color";
import { resolveTheme, mergeColors, cssVariables } from "./resolve";
import { readFileSync } from "node:fs";
import { SEMANTIC_TAGS, scopeScore, tagStyles } from "./highlight";
import light from "./themes/fontaine-light.json";
import dark from "./themes/fontaine-dark.json";
import type { VsTheme } from "./types";

describe("color", () => {
  it("parses short and long hex", () => {
    expect(parseHex("#abc")).toEqual({ r: 0xaa, g: 0xbb, b: 0xcc, a: 1 });
    expect(parseHex("#11223380")?.a).toBeCloseTo(0x80 / 255);
    expect(parseHex("red")).toBeNull();
  });
  it("mixes and flattens", () => {
    expect(mix("#000000", "#FFFFFF", 0.5)).toBe("#808080");
    expect(flatten("#FFFFFF80", "#000000")).toBe("#808080");
  });
});

describe("resolveTheme", () => {
  it("maps Fontaine's catalogue colours to semantic tokens", () => {
    const r = resolveTheme(light as VsTheme);
    expect(r.type).toBe("light");
    expect(r.tokens.chrome).toBe("#1E2B26");
    expect(r.tokens["chrome-2"]).toBe("#26352F");
    expect(r.tokens.label).toBe("#B89B5E");
    expect(r.tokens["status-bg"]).toBe("#B89B5E");
    expect(r.tokens["select-bg"]).toBe("#E6E1D3");
    expect(r.tokens.signal).toBe("#B4432F");
    expect(r.tokens.paper).toBe("#E6E1D3");
    expect(resolveTheme(dark as VsTheme).tokens.paper).toBe("#18211D");
  });

  it("falls back through the key chain, then VS Code defaults", () => {
    const minimal: VsTheme = { name: "Minimal", type: "dark", colors: { "activityBar.background": "#101010", focusBorder: "#FF0000" } };
    const r = resolveTheme(minimal);
    expect(r.tokens.chrome).toBe("#101010"); // second key in the chain, set by the theme
    expect(r.tokens.signal).toBe("#FF0000"); // tab.activeBorderTop → activityBar.activeBorder → focusBorder
    expect(r.tokens.paper).toBe("#1E1E1E"); // VS Code dark default
    expect(r.tokens.label).toBe("#CCCCCC"); // sideBarSectionHeader default
  });

  it("derives tokens VS Code has no key for", () => {
    const r = resolveTheme({ name: "x", type: "light", colors: { "editor.background": "#FFFFFF", "editor.foreground": "#000000" } });
    expect(r.tokens["card-edge"]).toBe(mix("#FFFFFF", "#000000", 0.12));
  });

  it("applies colors.json overrides globally and per theme", () => {
    const overrides = {
      "statusBar.background": "#123456",
      "[Fontaine Light]": { "titleBar.activeBackground": "#654321" },
      "[Other Theme]": { "titleBar.activeBackground": "#000000" },
      tokenColors: [{ scope: "comment", settings: { foreground: "#ABCDEF" } }],
    };
    const r = resolveTheme(light as VsTheme, overrides);
    expect(r.tokens["status-bg"]).toBe("#123456");
    expect(r.tokens.chrome).toBe("#654321");
    expect(r.tokens.label).toBe("#B89B5E"); // untouched keys keep theme values
    const comment = tagStyles(r.tokenColors).find((s) => s.tag === t.comment);
    expect(comment?.color).toBe("#ABCDEF");
  });

  it("lets the accent colours (steel, brass) be overridden by their VS Code keys", () => {
    const { colors } = mergeColors(dark as VsTheme, { "sideBar.background": "#000001", "fontaine.labelForeground": "#000002" });
    expect(colors["sideBar.background"]).toBe("#000001");
    const r = resolveTheme(dark as VsTheme, { "sideBar.background": "#000001", "fontaine.labelForeground": "#000002" });
    expect(r.tokens["chrome-2"]).toBe("#000001");
    expect(r.tokens.label).toBe("#000002");
  });

  it("emits CSS variables and colour-scheme", () => {
    const css = cssVariables(resolveTheme(dark as VsTheme));
    expect(css).toContain("--f-chrome: #1E2B26;");
    expect(css).toContain("color-scheme: dark;");
  });

  it("keeps body text readable in both Fontaine themes (WCAG AA)", () => {
    for (const theme of [light, dark]) {
      const r = resolveTheme(theme as VsTheme).tokens;
      expect(contrast(r.text, r.paper)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(r["select-fg"], r["select-bg"])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(r["status-fg"], r["status-bg"])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(r["side-fg"], r["chrome-2"])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(r["tab-fg"], r["tab-bg"])).toBeGreaterThanOrEqual(4.5);
      expect(contrast(r["chrome-fg"], r.chrome)).toBeGreaterThanOrEqual(4.5);
      // Secondary text (paths, hints, key labels, placeholder) sits on the paper-coloured cards.
      expect(contrast(r.secondary, r.paper)).toBeGreaterThanOrEqual(4.5);
      expect(contrast(r.placeholder, r.paper)).toBeGreaterThanOrEqual(4.5);
    }
  });
});

describe("tokenColors → highlight tags", () => {
  it("scores scope prefixes by segment", () => {
    expect(scopeScore(["keyword"], ["keyword", "control", "flow"])).toBe(1);
    expect(scopeScore(["keyword", "control"], ["keyword", "control", "flow"])).toBe(2);
    expect(scopeScore(["keyword", "operator"], ["keyword", "control"])).toBe(-1);
    expect(scopeScore(["key"], ["keyword"])).toBe(-1);
  });

  it("picks the most specific rule and honours font styles", () => {
    const styles = tagStyles([
      { scope: "keyword", settings: { foreground: "#111111" } },
      { scope: "keyword.control", settings: { foreground: "#222222", fontStyle: "italic bold" } },
      { scope: ["comment", "punctuation.definition.comment"], settings: { foreground: "#333333", fontStyle: "italic" } },
      { scope: "markup.strikethrough", settings: { fontStyle: "strikethrough" } },
    ]);
    const find = (tag: unknown) => styles.find((s) => s.tag === tag);
    expect(find(t.keyword)?.color).toBe("#111111");
    expect(find(t.controlKeyword)).toMatchObject({ color: "#222222", fontStyle: "italic", fontWeight: "bold" });
    expect(find(t.lineComment)).toMatchObject({ color: "#333333", fontStyle: "italic" });
    expect(find(t.strikethrough)?.textDecoration).toBe("line-through");
  });

  it("accepts comma-separated scope strings and descendant selectors", () => {
    const styles = tagStyles([
      { scope: "string, constant.numeric", settings: { foreground: "#444444" } },
      { scope: "source.js entity.name.function", settings: { foreground: "#555555" } },
    ]);
    expect(styles.find((s) => s.tag === t.number)?.color).toBe("#444444");
    expect(styles.find((s) => s.tag === t.string)?.color).toBe("#444444");
  });
});

describe("semanticTokenColors → highlight tags", () => {
  const base = [
    { scope: "variable", settings: { foreground: "#101010" } },
    { scope: "entity.name.function", settings: { foreground: "#202020", fontStyle: "italic" } },
  ];
  const find = (styles: ReturnType<typeof tagStyles>, tag: unknown) => styles.find((s) => s.tag === tag);

  it("layers semantic colours over TextMate per field", () => {
    const styles = tagStyles(base, { function: "#303030", stringLiteral: "#404040" });
    expect(find(styles, t.function(t.variableName))).toMatchObject({ color: "#303030", fontStyle: "italic" });
    expect(find(styles, t.string)?.color).toBe("#404040");
  });

  it("lets modifier selectors beat plain ones, whatever the key order", () => {
    const styles = tagStyles(base, { "variable.readonly": "#505050", variable: "#606060" });
    expect(find(styles, t.constant(t.variableName))?.color).toBe("#505050");
    expect(find(styles, t.variableName)?.color).toBe("#606060");
  });

  it("honours object values and an explicit empty fontStyle", () => {
    const styles = tagStyles(base, { function: { fontStyle: "" }, method: { foreground: "#707070", bold: true } });
    expect(find(styles, t.function(t.variableName))).toEqual({ tag: t.function(t.variableName), color: "#202020", fontStyle: undefined, fontWeight: undefined, textDecoration: undefined });
    expect(find(styles, t.function(t.propertyName))).toMatchObject({ color: "#707070", fontWeight: "bold" });
  });

  it("documents every semantic selector in docs/theme-mapping.md", () => {
    const doc = readFileSync(new URL("../../../docs/theme-mapping.md", import.meta.url), "utf8");
    const missing = Object.keys(SEMANTIC_TAGS).filter((sel) => !doc.includes("`" + sel + "`"));
    expect(missing).toEqual([]);
  });

  it("skips modifiers and language qualifiers it can't tell apart", () => {
    const styles = tagStyles(base, { "*.deprecated": { strikethrough: true }, "type:typescript": "#808080" });
    expect(styles.some((s) => s.textDecoration)).toBe(false);
    expect(styles.some((s) => s.color === "#808080")).toBe(false);
  });
});

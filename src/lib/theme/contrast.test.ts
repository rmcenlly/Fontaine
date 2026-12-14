/**
 * M7 accessibility: contrast of every foreground/background pair the UI actually draws, in each
 * shipped theme (Fontaine Light and Dark, and VS Code's Dark and Light Modern, which most imported
 * setups resemble). Text pairs need WCAG AA (4.5:1); non-text marks (focus ring, inactive icons,
 * gutter bars) need 3:1. Set FONTAINE_CONTRAST_REPORT=1 to print the full table.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { contrast, flatten } from "./color";
import { resolveTheme } from "./resolve";
import { ansiColors, terminalTheme } from "../terminal/theme";
import light from "./themes/fontaine-light.json";
import dark from "./themes/fontaine-dark.json";
import type { VsTheme } from "./types";

const here = dirname(fileURLToPath(import.meta.url));
const vscodeDir = join(here, "../../../src-tauri/themes/vscode");

/** JSONC with `include` chains, as Rust loads them (comments, trailing commas). */
function loadVscode(file: string): VsTheme {
  const src = readFileSync(join(vscodeDir, file), "utf8");
  let raw = "";
  for (let i = 0, inStr = false; i < src.length; i++) {
    const c = src[i];
    if (inStr) {
      raw += c;
      if (c === "\\") raw += src[++i];
      else if (c === '"') inStr = false;
    } else if (c === '"') {
      inStr = true;
      raw += c;
    } else if (c === "/" && src[i + 1] === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      raw += "\n";
    } else if (c === "/" && src[i + 1] === "*") {
      i = src.indexOf("*/", i + 2) + 1;
    } else raw += c;
  }
  raw = raw.replace(/,(\s*[}\]])/g, "$1");
  const json = JSON.parse(raw) as VsTheme & { include?: string };
  if (!json.include) return json;
  const base = loadVscode(json.include.replace(/^\.\//, ""));
  return { ...base, ...json, colors: { ...base.colors, ...json.colors }, tokenColors: [...(base.tokenColors ?? []), ...(json.tokenColors ?? [])] };
}

const themes: [string, VsTheme][] = [
  ["Fontaine Light", light as VsTheme],
  ["Fontaine Dark", dark as VsTheme],
  ["Dark Modern", { ...loadVscode("dark_modern.json"), type: "dark" } as VsTheme],
  ["Light Modern", { ...loadVscode("light_modern.json"), type: "light" } as VsTheme],
];

type Pair = [fg: string, bg: string, min: number, role: string];
const PAIRS: Pair[] = [
  ["text", "paper", 4.5, "editor text"],
  ["secondary", "paper", 4.5, "paths and hints on cards"],
  ["placeholder", "paper", 4.5, "input placeholder"],
  ["secondary", "md-code-bg", 4.5, "collapsed-lines band, code blocks"],
  ["side-fg", "chrome-2", 4.5, "sidebar rows"],
  ["chrome-dim", "chrome-2", 4.5, "sidebar paths, counts and hints"],
  ["label", "chrome-2", 4.5, "section labels"],
  ["chrome-fg", "chrome", 4.5, "title bar, menus"],
  ["chrome-dim", "chrome", 3, "inactive rail icons"],
  ["tab-fg", "tab-bg", 4.5, "inactive tab"],
  ["tab-active-fg", "tab-active-bg", 4.5, "active tab"],
  ["status-fg", "status-bg", 4.5, "status bar"],
  ["select-fg", "select-bg", 4.5, "selected row"],
  ["select-signal", "select-bg", 4.5, "git letter on a selected row"],
  ["signal-text", "paper", 4.5, "matched letters, list numbers, invalid input"],
  ["badge-fg", "badge-bg", 4.5, "rail badge"],
  ["overlay-fg", "overlay-bg", 4.5, "overlay shell"],
  ["menu-fg", "menu-bg", 4.5, "context menu"],
  ["focus-chrome", "chrome-2", 3, "focus ring on the drawer"],
  ["focus", "paper", 3, "focus ring on paper"],
  ["focus-select", "select-bg", 3, "focus ring on a selected row"],
  ["focus-status", "status-bg", 3, "focus ring in the status bar"],
  ["git-mod", "chrome-2", 4.5, "modified name and letter"],
  ["git-add", "chrome-2", 4.5, "added name and letter"],
  ["git-del", "chrome-2", 4.5, "deleted name and letter"],
  ["git-untracked", "chrome-2", 4.5, "untracked letter"],
  ["git-conflict", "chrome-2", 4.5, "conflict name and letter"],
  ["gutter-mod", "paper", 3, "gutter bar (modified)"],
  ["gutter-add", "paper", 3, "gutter bar (added)"],
  ["gutter-del", "paper", 3, "gutter wedge (deleted)"],
  ["link", "paper", 4.5, "links in previews"],
  ["error", "paper", 4.5, "inline errors"],
  ["line-active", "paper", 4.5, "current line number"],
];

/**
 * Colours a VS Code theme sets itself and Fontaine shows as given (imported themes keep their
 * look). Fontaine's own themes have no exceptions.
 */
const THEIRS = new Set([
  "Dark Modern: git-del on chrome-2", // #C74E39 on #181818: 3.9
  "Light Modern: error on paper", // #F85149 on #FFFFFF: 3.4
]);

function ratio(tokens: Record<string, string>, fg: string, bg: string): number {
  const ground = tokens[bg];
  return contrast(flatten(tokens[fg], ground), ground);
}

describe("contrast in every shipped theme", () => {
  const rows: { theme: string; pair: string; role: string; ratio: string; min: number; ok: string }[] = [];
  for (const [name, theme] of themes) {
    const tokens = resolveTheme(theme).tokens;
    for (const [fg, bg, min, role] of PAIRS) {
      const r = ratio(tokens, fg, bg);
      rows.push({ theme: name, pair: `${fg} on ${bg}`, role, ratio: r.toFixed(2), min, ok: r >= min ? "" : "FAIL" });
    }
  }
  if (process.env.FONTAINE_CONTRAST_REPORT) console.table(rows);

  it.each(themes.map(([n]) => n))("%s meets AA for text and 3:1 for marks", (name) => {
    const failing = rows
      .filter((r) => r.theme === name && r.ok && !THEIRS.has(`${name}: ${r.pair}`))
      .map((r) => `${r.pair} ${r.ratio} < ${r.min} (${r.role})`);
    expect(failing).toEqual([]);
  });
});

/**
 * Terminal colours. Fontaine's own palettes are tuned to pass as drawn; any theme's colours are
 * also raised to 4.5:1 at runtime by xterm.js (`minimumContrastRatio`), which is what keeps VS
 * Code's saturated defaults readable. ANSI black in a dark theme is a ground colour (programs use
 * it as a background), so it's exempt there.
 */
describe("terminal colours in Fontaine's themes", () => {
  it.each(themes.filter(([n]) => n.startsWith("Fontaine")))("%s: every ANSI foreground meets AA", (_name, theme) => {
    const resolved = resolveTheme(theme);
    const term = terminalTheme(resolved);
    const bg = term.background!;
    const light = resolved.type === "light";
    const failing = [{ name: "foreground", color: term.foreground! }, ...ansiColors(resolved)]
      .filter((c) => light || c.name !== "black")
      .map((c) => ({ ...c, r: contrast(flatten(c.color, bg), bg) }))
      .filter((c) => c.r < 4.5)
      .map((c) => `${c.name} ${c.color} ${c.r.toFixed(2)}`);
    expect(failing).toEqual([]);
  });
});

/**
 * Code colours: every token foreground in Fontaine's themes reads at AA on the editor paper.
 * Markdown and diff rules are left out: they follow the preview, and some light ones are below.
 */
const MARKUP_RULES = new Set(["Heading", "Bold", "Italic", "Strike", "Link", "Quote", "Inline code", "Inserted", "Deleted", "Changed", "Invalid"]);
describe("syntax colours in Fontaine's themes", () => {
  it.each(themes.filter(([n]) => n.startsWith("Fontaine")))("%s: every code colour meets AA on paper", (_name, theme) => {
    const paper = theme.colors!["editor.background"];
    const colours = [
      ...(theme.tokenColors ?? []).filter((r) => !MARKUP_RULES.has(r.name ?? "")).map((r) => [r.name ?? String(r.scope), r.settings.foreground] as const),
      ...Object.entries(theme.semanticTokenColors ?? {}).map(([k, v]) => [k, typeof v === "string" ? v : v.foreground] as const),
    ];
    const failing = colours
      .filter(([, c]) => c)
      .map(([n, c]) => ({ n, c, r: contrast(flatten(c!, paper), paper) }))
      .filter((x) => x.r < 4.5)
      .map((x) => `${x.n} ${x.c} ${x.r.toFixed(2)}`);
    expect(failing).toEqual([]);
  });
});

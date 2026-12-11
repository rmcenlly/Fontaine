/**
 * Terminal colours from the active theme: VS Code's `terminal.*` keys, falling back to VS Code's
 * own terminal defaults for the theme type, and to the editor's paper, text, caret and selection.
 * xterm.js then raises any colour below 4.5:1 against its background (`minimumContrastRatio`), so
 * third-party palettes stay readable without being restyled.
 */
import type { ITheme } from "@xterm/xterm";
import type { ResolvedTheme } from "../theme/resolve";

const ANSI = [
  "black",
  "red",
  "green",
  "yellow",
  "blue",
  "magenta",
  "cyan",
  "white",
  "brightBlack",
  "brightRed",
  "brightGreen",
  "brightYellow",
  "brightBlue",
  "brightMagenta",
  "brightCyan",
  "brightWhite",
] as const;

/** VS Code's defaults (terminalColorRegistry), same order as ANSI. */
const DEFAULT_DARK = ["#000000", "#cd3131", "#0dbc79", "#e5e510", "#2472c8", "#bc3fbc", "#11a8cd", "#e5e5e5", "#666666", "#f14c4c", "#23d18b", "#f5f543", "#3b8eea", "#d670d6", "#29b8db", "#e5e5e5"];
const DEFAULT_LIGHT = ["#000000", "#cd3131", "#00bc00", "#949800", "#0451a5", "#bc05bc", "#0598bc", "#555555", "#666666", "#cd3131", "#14ce14", "#b5ba00", "#0451a5", "#bc05bc", "#0598bc", "#a5a5a5"];

const cap = (s: string) => s[0].toUpperCase() + s.slice(1);

export function terminalTheme(t: ResolvedTheme): ITheme {
  const light = t.type === "light" || t.type === "hcLight";
  const defaults = light ? DEFAULT_LIGHT : DEFAULT_DARK;
  const c = t.colors;
  const out: ITheme = {
    background: c["terminal.background"] ?? t.tokens.paper,
    foreground: c["terminal.foreground"] ?? t.tokens.text,
    cursor: c["terminalCursor.foreground"] ?? t.tokens.caret,
    cursorAccent: c["terminalCursor.background"] ?? c["terminal.background"] ?? t.tokens.paper,
    selectionBackground: c["terminal.selectionBackground"] ?? t.tokens.selection,
    selectionInactiveBackground: c["terminal.inactiveSelectionBackground"] ?? t.tokens["selection-inactive"],
    scrollbarSliderBackground: t.tokens["scroll-thumb"],
    scrollbarSliderHoverBackground: t.tokens["scroll-thumb-hover"],
    scrollbarSliderActiveBackground: t.tokens["scroll-thumb-active"],
  };
  ANSI.forEach((name, i) => {
    (out as Record<string, string>)[name] = c[`terminal.ansi${cap(name)}`] ?? defaults[i];
  });
  return out;
}

/** For the contrast audit: the ANSI foregrounds a theme defines, with their names. */
export function ansiColors(t: ResolvedTheme): { name: string; color: string }[] {
  const th = terminalTheme(t) as Record<string, string>;
  return ANSI.map((name) => ({ name, color: th[name] }));
}

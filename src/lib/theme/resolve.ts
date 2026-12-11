import { defaultColor } from "./defaults";
import { ensureContrast, flatten, mix, withAlpha } from "./color";
import { themeType, type ColorOverrides, type ThemeType, type TokenColorRule, type VsTheme } from "./types";

/**
 * Semantic UI tokens and the VS Code keys they read, in fallback order. A `derive` function is the
 * last resort when neither the theme nor VS Code's defaults provide a value.
 * DESIGN.md section 3 documents this table; keep the two in sync.
 */
type Get = (key: string) => string | undefined;
interface TokenSpec {
  keys: string[];
  derive?: (get: Get, t: Record<string, string>) => string;
}

export const TOKENS: Record<string, TokenSpec> = {
  chrome: { keys: ["titleBar.activeBackground", "activityBar.background"] },
  "chrome-fg": { keys: ["titleBar.activeForeground", "activityBar.foreground", "foreground"] },
  "chrome-dim": { keys: ["activityBar.inactiveForeground", "titleBar.inactiveForeground"] },
  "chrome-2": { keys: ["sideBar.background", "titleBar.activeBackground"] },
  "chrome-edge": { keys: ["sideBar.border", "contrastBorder"], derive: (_, t) => mix(t["chrome-2"], t["chrome-fg"], 0.14) },
  "side-fg": { keys: ["sideBar.foreground", "foreground"] },
  label: { keys: ["fontaine.labelForeground", "sideBarSectionHeader.foreground", "sideBar.foreground"] },
  "select-bg": { keys: ["list.activeSelectionBackground"] },
  "select-fg": { keys: ["list.activeSelectionForeground", "foreground"] },
  "select-inactive-bg": { keys: ["list.inactiveSelectionBackground"] },
  "select-inactive-fg": { keys: ["list.inactiveSelectionForeground", "foreground"] },
  "hover-bg": { keys: ["list.hoverBackground"] },
  signal: { keys: ["tab.activeBorderTop", "activityBar.activeBorder", "focusBorder"] },
  focus: { keys: ["focusBorder"] },
  paper: { keys: ["editor.background"] },
  text: { keys: ["editor.foreground", "foreground"] },
  "tab-bg": { keys: ["tab.inactiveBackground", "editorGroupHeader.tabsBackground"] },
  "tab-fg": { keys: ["tab.inactiveForeground", "foreground"] },
  "tab-active-bg": { keys: ["tab.activeBackground", "editor.background"] },
  "tab-active-fg": { keys: ["tab.activeForeground", "editor.foreground"] },
  "tabs-ground": { keys: ["editorGroupHeader.tabsBackground", "titleBar.activeBackground"] },
  "card-edge": { keys: ["fontaine.cardEdge"], derive: (_, t) => mix(t.paper, t.text, 0.12) },
  muted: { keys: ["editorLineNumber.foreground", "descriptionForeground"] },
  /** Secondary text that must stay readable (paths, hints, key labels): AA on paper. */
  secondary: { keys: ["descriptionForeground"], derive: (_, t) => mix(t.paper, t.text, 0.62) },
  "line-active": { keys: ["editorLineNumber.activeForeground", "editor.foreground"] },
  "current-line": { keys: ["editor.lineHighlightBackground"] },
  selection: { keys: ["editor.selectionBackground"] },
  "selection-inactive": { keys: ["editor.inactiveSelectionBackground"] },
  "find-match": { keys: ["editor.findMatchBackground"] },
  "find-match-other": { keys: ["editor.findMatchHighlightBackground"] },
  caret: { keys: ["editorCursor.foreground", "editor.foreground"] },
  whitespace: { keys: ["editorWhitespace.foreground"] },
  "indent-guide": { keys: ["editorIndentGuide.background1", "editorIndentGuide.background"] },
  "bracket-bg": { keys: ["editorBracketMatch.background"] },
  "bracket-border": { keys: ["editorBracketMatch.border"] },
  "widget-bg": { keys: ["editorWidget.background"] },
  "widget-fg": { keys: ["editorWidget.foreground", "foreground"] },
  "widget-border": { keys: ["editorWidget.border", "contrastBorder"] },
  "input-bg": { keys: ["input.background"] },
  "input-fg": { keys: ["input.foreground", "foreground"] },
  "input-border": { keys: ["input.border"] },
  placeholder: { keys: ["input.placeholderForeground"] },
  "status-bg": { keys: ["statusBar.background"] },
  "status-fg": { keys: ["statusBar.foreground"] },
  "status-divider": { keys: ["statusBar.border"], derive: (_, t) => withAlpha(t["status-fg"], 0.28) },
  "badge-bg": { keys: ["activityBarBadge.background", "badge.background"] },
  "badge-fg": { keys: ["activityBarBadge.foreground", "badge.foreground"] },
  "overlay-bg": { keys: ["quickInput.background", "editorWidget.background"] },
  "overlay-fg": { keys: ["quickInput.foreground", "foreground"] },
  "menu-bg": { keys: ["menu.background"] },
  "menu-fg": { keys: ["menu.foreground"] },
  "menu-select-bg": { keys: ["menu.selectionBackground", "list.activeSelectionBackground"] },
  "menu-select-fg": { keys: ["menu.selectionForeground", "list.activeSelectionForeground"] },
  "menu-border": { keys: ["menu.border", "contrastBorder"] },
  shadow: { keys: ["widget.shadow"] },
  "scroll-thumb": { keys: ["scrollbarSlider.background"] },
  "scroll-thumb-hover": { keys: ["scrollbarSlider.hoverBackground"] },
  "scroll-thumb-active": { keys: ["scrollbarSlider.activeBackground"] },
  "git-mod": { keys: ["gitDecoration.modifiedResourceForeground"] },
  "git-add": { keys: ["gitDecoration.addedResourceForeground"] },
  "git-del": { keys: ["gitDecoration.deletedResourceForeground"] },
  "git-untracked": { keys: ["gitDecoration.untrackedResourceForeground"] },
  "git-conflict": { keys: ["gitDecoration.conflictingResourceForeground"] },
  "gutter-mod": { keys: ["editorGutter.modifiedBackground"] },
  "gutter-add": { keys: ["editorGutter.addedBackground"] },
  "gutter-del": { keys: ["editorGutter.deletedBackground"] },
  error: { keys: ["errorForeground"] },
  link: { keys: ["textLink.foreground"] },
  /** Markdown live view and preview: code ground, rules and quote bars. */
  "md-code-bg": { keys: ["textCodeBlock.background"], derive: (_, t) => mix(t.paper, t.text, 0.06) },
  "md-rule": { keys: ["textSeparator.foreground", "textBlockQuote.border"], derive: (_, t) => mix(t.paper, t.text, 0.2) },
  "md-quote": { keys: ["textBlockQuote.border"], derive: (_, t) => mix(t.paper, t.signal, 0.6) },
  /**
   * The focus colour where it lands on the drawer (title bar, rail, sidebar), on a selected row
   * and on the status bar. A light theme's focus blue suits the paper but can vanish on a dark drawer, and a dark
   * theme's light blue vanishes on light card stock; these are nudged to 3:1 only when needed.
   */
  "focus-chrome": { keys: [], derive: (_, t) => ensureContrast(t.focus, t["chrome-2"], 3) },
  "focus-select": { keys: [], derive: (_, t) => ensureContrast(t.focus, t["select-bg"], 3) },
  "focus-status": { keys: [], derive: (_, t) => ensureContrast(t.focus, t["status-bg"], 3) },
  /** The signal colour as text on paper (matched letters, list numbers): AA on paper. */
  "signal-text": { keys: [], derive: (_, t) => ensureContrast(t.signal, t.paper, 4.5) },
  /** The signal colour as text on a selected row (the git letter): AA on the selection. */
  "select-signal": { keys: [], derive: (_, t) => ensureContrast(t.signal, t["select-bg"], 4.5) },
};

/** Keys whose values may be translucent but must render as solid fills on chrome. */
const FLATTEN_OVER: Record<string, string> = {
  "select-bg": "chrome-2",
  "hover-bg": "chrome-2",
  "tab-bg": "chrome",
  "current-line": "paper",
};

export interface ResolvedTheme {
  name: string;
  type: ThemeType;
  /** Effective workbench colours after overrides (theme colours + colors.json). */
  colors: Record<string, string>;
  /** Semantic tokens, without the `--f-` prefix. */
  tokens: Record<string, string>;
  tokenColors: TokenColorRule[];
  semanticTokenColors: VsTheme["semanticTokenColors"];
}

/** Applies `colors.json`-style overrides to a theme's workbench colours. */
export function mergeColors(theme: VsTheme, overrides?: ColorOverrides | null): {
  colors: Record<string, string>;
  tokenColors: TokenColorRule[];
} {
  const colors: Record<string, string> = { ...(theme.colors ?? {}) };
  const tokenColors = [...(theme.tokenColors ?? [])];
  if (overrides) {
    const scoped = overrides[`[${theme.name}]`];
    for (const layer of [overrides, scoped]) {
      if (!layer || typeof layer !== "object" || Array.isArray(layer)) continue;
      for (const [k, v] of Object.entries(layer)) {
        if (k === "tokenColors") {
          if (Array.isArray(v)) tokenColors.push(...(v as TokenColorRule[]));
        } else if (typeof v === "string" && !k.startsWith("[")) {
          colors[k] = v;
        }
      }
    }
  }
  return { colors, tokenColors };
}

export function resolveTheme(theme: VsTheme, overrides?: ColorOverrides | null): ResolvedTheme {
  const type = themeType(theme);
  const { colors, tokenColors } = mergeColors(theme, overrides);
  const get: Get = (key) => colors[key] ?? defaultColor(key, type);
  const tokens: Record<string, string> = {};
  for (const [name, spec] of Object.entries(TOKENS)) {
    let value: string | undefined;
    for (const key of spec.keys) {
      // Theme/override values win over VS Code defaults across the whole chain…
      if (colors[key]) {
        value = colors[key];
        break;
      }
    }
    // …then derivation, then defaults for the first key that has one.
    if (!value && spec.derive) value = spec.derive(get, tokens);
    if (!value) for (const key of spec.keys) if ((value = defaultColor(key, type))) break;
    tokens[name] = value ?? "#FF00FF";
  }
  for (const [name, over] of Object.entries(FLATTEN_OVER)) tokens[name] = flatten(tokens[name], tokens[over]);
  // Against the solid selection, now that it's flattened (themes often make it translucent).
  tokens["focus-select"] = ensureContrast(tokens.focus, tokens["select-bg"], 3);
  tokens["select-signal"] = ensureContrast(tokens.signal, tokens["select-bg"], 4.5);
  return { name: theme.name, type, colors, tokens, tokenColors, semanticTokenColors: theme.semanticTokenColors };
}

/** CSS custom-property text for a resolved theme (`--f-*`), applied on `:root`. */
export function cssVariables(t: ResolvedTheme): string {
  const lines = Object.entries(t.tokens).map(([k, v]) => `--f-${k}: ${v};`);
  lines.push(`color-scheme: ${t.type === "light" || t.type === "hcLight" ? "light" : "dark"};`);
  return `:root{${lines.join("")}}`;
}

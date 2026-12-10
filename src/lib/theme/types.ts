export type ThemeType = "dark" | "light" | "hcDark" | "hcLight";

export interface TokenColorRule {
  name?: string;
  scope?: string | string[];
  settings: { foreground?: string; background?: string; fontStyle?: string };
}

/** A VS Code colour theme after JSONC parsing and `include` resolution (done in Rust from M3). */
export interface VsTheme {
  name: string;
  type?: string;
  colors?: Record<string, string>;
  tokenColors?: TokenColorRule[];
  semanticTokenColors?: Record<string, string | { foreground?: string; fontStyle?: string }>;
}

/**
 * User colour overrides (`colors.json`), shaped like VS Code's `workbench.colorCustomizations`:
 * top-level keys apply to every theme; `"[Theme Name]"` objects apply to that theme only; an
 * optional `tokenColors` array is appended after the theme's own rules.
 */
export interface ColorOverrides {
  [key: string]: string | Record<string, string> | TokenColorRule[] | undefined;
  tokenColors?: TokenColorRule[];
}

export function themeType(t: VsTheme): ThemeType {
  switch ((t.type ?? "dark").toLowerCase()) {
    case "light":
    case "vs":
      return "light";
    case "hc":
    case "hc-black":
    case "hcdark":
      return "hcDark";
    case "hc-light":
    case "hclight":
      return "hcLight";
    default:
      return "dark";
  }
}

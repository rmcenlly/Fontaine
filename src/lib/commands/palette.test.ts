import { describe, expect, it } from "vitest";
import { paletteKeywords, type Command } from "./registry.svelte";
import { rankItems } from "../ui/overlays.svelte";
import { MD_VIEWS } from "../markdown/views.svelte";

// Mirrors the commands in app.svelte.ts that people search for by other names. app.svelte.ts can't
// be imported here (it starts the app), so MD_VIEWS supplies the view titles and keywords, and
// THEME_KEYWORDS is repeated below; keep it in step.
const THEME_KEYWORDS = "colour change switch select set dark light mode appearance";
const commands: Command[] = [
  ...MD_VIEWS.map((v) => ({ id: `markdown.${v.id}`, title: v.command, category: v.id === "live" ? "Markdown" : "Preview", keywords: v.keywords, run() {} })),
  { id: "markdown.cycle", title: "Cycle View (Text, Live, Split, Preview)", category: "Preview", keywords: "markdown md html toggle", run() {} },
  { id: "html.live", title: "Open Live Preview Window", category: "Preview", keywords: "html browser scripts", run() {} },
  { id: "view.theme", title: "Color Theme…", category: "Preferences", keywords: THEME_KEYWORDS, run() {} },
  { id: "theme.import", title: "Import Color Theme…", category: "Preferences", keywords: "colour vs code", run() {} },
  { id: "theme.remove", title: "Remove Imported Color Theme…", category: "Preferences", keywords: "colour delete", run() {} },
  { id: "view.terminal", title: "Toggle Terminal", category: "View", run() {} },
  { id: "status.language", title: "Change Language Mode…", category: "File", run() {} },
  { id: "status.encoding", title: "Change File Encoding", category: "File", run() {} },
  { id: "status.eol", title: "Change End of Line Sequence", category: "File", run() {} },
  { id: "view.density", title: "Toggle Density", category: "View", run() {} },
];

/** The palette's first result for a query, ranked exactly as QuickPick ranks it. */
const best = (query: string) =>
  rankItems(query, commands.map((c) => ({ id: c.id, label: c.title, keywords: paletteKeywords(c) })))[0]?.item.id;

describe("command palette search", () => {
  it("finds the Markdown preview the way people search for it", () => {
    for (const q of ["preview", "open preview", "markdown preview", "markdown: open preview", "md preview", "html preview", "preview markdown"]) {
      expect(best(q), q).toBe("markdown.preview");
    }
  });

  it("finds the other views", () => {
    expect(best("preview to the side")).toBe("markdown.split");
    expect(best("markdown split")).toBe("markdown.split");
    expect(best("show source")).toBe("markdown.text");
    expect(best("markdown live")).toBe("markdown.live");
    expect(best("live preview window")).toBe("html.live");
  });

  it("finds the theme picker the way people search for it", () => {
    for (const q of ["theme", "color theme", "colour theme", "change theme", "change color theme", "switch theme", "select theme", "dark mode", "light mode", "theme dark", "preferences: color theme"]) {
      expect(best(q), q).toBe("view.theme");
    }
  });

  it("still ranks a title match above a keyword match", () => {
    expect(best("change language")).toBe("status.language");
    expect(best("encoding")).toBe("status.encoding");
    expect(best("import theme")).toBe("theme.import");
  });
});

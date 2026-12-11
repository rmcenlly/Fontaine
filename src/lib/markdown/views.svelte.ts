/**
 * Which view each previewable file shows. Markdown has text, live (rendered while you edit),
 * split (editor and synced preview) and preview; HTML has text, split and preview. The last view
 * is remembered per file (most recent 300) in `state.json`; a Markdown file seen for the first
 * time uses the `markdownDefaultView` setting, an HTML file opens as text.
 */
import type { MdView, Tab } from "../tabs/tabs.svelte";
import { settings } from "../settings.svelte";

/** `command` is the palette title (VS Code's name where it has one); `keywords` also match there. */
export const MD_VIEWS: { id: MdView; label: string; detail: string; command: string; keywords: string }[] = [
  { id: "text", label: "Text", detail: "the source", command: "Show Source", keywords: "markdown md html text view" },
  { id: "live", label: "Live", detail: "rendered as you edit; the line you're on shows its syntax", command: "Show Live View", keywords: "markdown md view" },
  { id: "split", label: "Split", detail: "source beside a preview that scrolls with it", command: "Open Preview to the Side (Split)", keywords: "markdown md html split view" },
  { id: "preview", label: "Preview", detail: "rendered page only", command: "Open Preview", keywords: "markdown md html view" },
];

const MAX = 300;
/** Path (lower case) → view, oldest first. */
let remembered = new Map<string, MdView>();

export function isMarkdown(tab: Tab | null | undefined): tab is Tab {
  return !!tab && tab.languageId === "markdown" && !tab.large && !tab.binary;
}

export function isHtml(tab: Tab | null | undefined): tab is Tab {
  return !!tab && tab.languageId === "html" && !tab.large && !tab.binary;
}

/** Views a tab offers; none for files that have no preview. */
export function viewsFor(tab: Tab | null | undefined): MdView[] {
  if (isMarkdown(tab)) return ["text", "live", "split", "preview"];
  if (isHtml(tab)) return ["text", "split", "preview"];
  return [];
}

export function hasViews(tab: Tab | null | undefined): tab is Tab {
  return viewsFor(tab).length > 0;
}

/** The view to show for a tab. Anything without a preview is text. */
export function viewOf(tab: Tab | null | undefined): MdView {
  const allowed = viewsFor(tab);
  if (!allowed.length) return "text";
  const ok = (v: MdView | null | undefined) => (v && allowed.includes(v) ? v : null);
  const saved = tab!.path ? remembered.get(tab!.path.toLowerCase()) : undefined;
  return ok(tab!.mdView) ?? ok(saved) ?? (isMarkdown(tab) ? settings.markdownDefaultView : "text");
}

export function setView(tab: Tab, view: MdView) {
  tab.mdView = view;
  if (!tab.path) return;
  const key = tab.path.toLowerCase();
  remembered.delete(key);
  remembered.set(key, view);
  while (remembered.size > MAX) remembered.delete(remembered.keys().next().value!);
  viewsChanged?.();
}

/** Ctrl+Shift+V: Text → Live → Split → Preview → Text (HTML skips Live). */
export function cycleView(tab: Tab) {
  const order = viewsFor(tab);
  if (!order.length) return;
  setView(tab, order[(order.indexOf(viewOf(tab)) + 1) % order.length]);
}

export const viewLabel = (v: MdView) => MD_VIEWS.find((x) => x.id === v)!.label;

export function rememberedViews(): [string, MdView][] {
  return [...remembered];
}

export function restoreRememberedViews(list: unknown) {
  if (!Array.isArray(list)) return;
  const ok = new Set(MD_VIEWS.map((v) => v.id));
  remembered = new Map(list.filter((e): e is [string, MdView] => Array.isArray(e) && typeof e[0] === "string" && ok.has(e[1])).slice(-MAX));
}

let viewsChanged: (() => void) | null = null;
/** app.svelte.ts persists state when a view changes. */
export function onViewsChanged(fn: () => void) {
  viewsChanged = fn;
}

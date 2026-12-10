/**
 * Which view each Markdown file shows: text, live (rendered while you edit), split (editor and
 * synced preview) or preview. The last view is remembered per file (most recent 300) in
 * `state.json`; a file seen for the first time uses the `markdownDefaultView` setting.
 */
import type { MdView, Tab } from "../tabs/tabs.svelte";
import { settings } from "../settings.svelte";

export const MD_VIEWS: { id: MdView; label: string; detail: string }[] = [
  { id: "text", label: "Text", detail: "Markdown source" },
  { id: "live", label: "Live", detail: "rendered as you edit; the line you're on shows its syntax" },
  { id: "split", label: "Split", detail: "source beside a preview that scrolls with it" },
  { id: "preview", label: "Preview", detail: "rendered page only" },
];

const MAX = 300;
/** Path (lower case) → view, oldest first. */
let remembered = new Map<string, MdView>();

export function isMarkdown(tab: Tab | null | undefined): tab is Tab {
  return !!tab && tab.languageId === "markdown" && !tab.large && !tab.binary;
}

/** The view to show for a tab. Anything that isn't Markdown is text. */
export function viewOf(tab: Tab | null | undefined): MdView {
  if (!isMarkdown(tab)) return "text";
  if (tab.mdView) return tab.mdView;
  const saved = tab.path ? remembered.get(tab.path.toLowerCase()) : undefined;
  return saved ?? settings.markdownDefaultView;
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

/** Ctrl+Shift+V: Text → Live → Split → Preview → Text. */
export function cycleView(tab: Tab) {
  const order = MD_VIEWS.map((v) => v.id);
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

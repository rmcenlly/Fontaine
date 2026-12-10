import { dirname } from "../ipc/files";
import { openExternal, resolveLocal } from "../ipc/markdown";
import { openPath, type Tab } from "../tabs/tabs.svelte";
import { notify } from "../ui/overlays.svelte";

/** GitHub's heading id: lower case, punctuation dropped, spaces to hyphens. */
export function slug(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/**
 * Follows a link from a Markdown document: `#anchor` goes to the heading (through `onAnchor`),
 * web and mail links open outside, and anything else is a file opened as a tab.
 */
export async function followLink(href: string, tab: Tab | null, onAnchor: (id: string) => void) {
  const h = href.trim();
  if (!h) return;
  if (h.startsWith("#")) return onAnchor(decodeURIComponent(h.slice(1)));
  if (/^(https?:|mailto:)/i.test(h)) {
    await openExternal(h).catch((e) => notify(String(e), "error"));
    return;
  }
  const path = resolveLocal(h, tab?.path ? dirname(tab.path) : null);
  if (!path) return notify(`Can't follow ${h}.`);
  await openPath(path);
}

/** The line (0-based) of the heading whose slug is `id`, or -1. Skips fenced code. */
export function findHeadingLine(lines: string[], id: string): number {
  const want = id.toLowerCase();
  let fence: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(l);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      continue;
    }
    if (fence) continue;
    const m = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(l);
    if (m && slug(m[1]) === want) return i;
  }
  return -1;
}

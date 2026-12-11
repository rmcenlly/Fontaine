import { convertFileSrc, invoke } from "@tauri-apps/api/core";

/** GFM to sanitised HTML with `data-sourcepos` on every block (src-tauri/src/markdown.rs). */
export const markdownRender = (text: string) => invoke<string>("markdown_render", { text });
export const openExternal = (url: string) => invoke<void>("open_external", { url });
/** Sanitised HTML (no scripts), local stylesheets inlined, `html`/`body` selectors re-pointed. */
export const htmlRender = (text: string, path: string | null) => invoke<string>("html_render", { text, path });
export const liveHtmlPreview = (path: string) => invoke<void>("live_preview_open", { path });
export const reloadLiveHtmlPreview = (path: string) => invoke<void>("live_preview_reload", { path });

const allowed = new Set<string>();
/** Lets local images under `dir` load in the preview (once per folder per run). */
export async function allowPreviewDir(dir: string) {
  const key = dir.toLowerCase();
  if (allowed.has(key)) return;
  allowed.add(key);
  await invoke("preview_allow_dir", { dir }).catch(() => allowed.delete(key));
}

/**
 * Resolves an image or link target against the document's folder. Returns an absolute Windows
 * path, or null for web URLs, anchors and anything that can't be a local file.
 */
export function resolveLocal(target: string, baseDir: string | null): string | null {
  let t = target.trim().replace(/^<|>$/g, "");
  if (!t || t.startsWith("#") || /^[a-z][a-z0-9+.-]*:\/\//i.test(t) && !/^file:/i.test(t)) return null;
  if (/^(mailto|data|javascript):/i.test(t)) return null;
  t = t.replace(/[?#].*$/, "");
  try {
    t = decodeURIComponent(t);
  } catch {
    /* keep as typed */
  }
  if (/^file:\/\/\/?/i.test(t)) t = t.replace(/^file:\/\/\/?/i, "");
  t = t.replace(/\//g, "\\");
  let abs: string;
  if (/^[a-z]:\\/i.test(t) || t.startsWith("\\\\")) abs = t;
  else if (!baseDir) return null;
  else abs = `${baseDir}\\${t}`;
  // Normalise `.` and `..` segments.
  const parts: string[] = [];
  for (const seg of abs.split("\\")) {
    if (seg === "." || (seg === "" && parts.length > 0)) continue;
    if (seg === "..") {
      if (parts.length > 1) parts.pop();
    } else parts.push(seg);
  }
  return parts.join("\\");
}

/** A URL the webview can load for a local image, or null (remote images are never fetched). */
export function imageUrl(src: string, baseDir: string | null): string | null {
  const path = resolveLocal(src, baseDir);
  if (!path) return null;
  const dir = path.slice(0, path.lastIndexOf("\\"));
  if (dir) void allowPreviewDir(baseDir && path.toLowerCase().startsWith(baseDir.toLowerCase()) ? baseDir : dir);
  return convertFileSrc(path);
}

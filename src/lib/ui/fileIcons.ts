/**
 * File-type icons for the explorer: a Lucide shape that says what kind of file it is, and a tone
 * that colours it. Tones are a few hue families (code, markup, style, data, docs, ...), mixed toward
 * the sidebar text colour in CSS so they read on any theme's sidebar, light or dark.
 */
import type { IconName } from "./icons";

export type FileTone = "code" | "markup" | "style" | "data" | "doc" | "config" | "image" | "media" | "archive" | "shell" | "folder" | "plain";

export interface FileIcon {
  icon: IconName;
  tone: FileTone;
}

const BY_EXT: Record<string, FileIcon> = {};
const add = (exts: string, icon: IconName, tone: FileTone) => {
  for (const e of exts.split(" ")) BY_EXT[e] = { icon, tone };
};
add("ts tsx mts cts js jsx mjs cjs rs py go c h cpp hpp cc cs java kt swift rb php lua dart scala zig r pl", "fileCode", "code");
add("html htm xhtml svelte vue astro xml xaml svg", "fileCode", "markup");
add("css scss sass less styl", "fileCode", "style");
add("json jsonc json5 yaml yml toml ini cfg conf properties env", "fileJson", "data");
add("csv tsv xls xlsx ods", "fileSheet", "data");
add("sql sqlite db", "fileDatabase", "data");
add("md markdown mdx txt rst adoc org rtf log", "fileText", "doc");
add("pdf doc docx", "fileText", "doc");
add("png jpg jpeg gif webp bmp ico tif tiff avif heic psd", "fileImage", "image");
add("mp3 wav flac ogg m4a aac", "fileMusic", "media");
add("mp4 mov mkv webm avi", "fileVideo", "media");
add("zip 7z rar tar gz tgz bz2 xz zst msix exe dll", "fileArchive", "archive");
add("ps1 psm1 psd1 sh bash zsh fish bat cmd nsh", "fileShell", "shell");
add("ttf otf woff woff2", "fileFont", "plain");
add("pem crt cer key pfx p12 pub", "fileKey", "config");
add("lock", "fileLock", "config");
add("diff patch", "fileDiff", "code");

/** Whole names that say more than their extension. Lower case. */
const BY_NAME: Record<string, FileIcon> = {
  "package.json": { icon: "package", tone: "data" },
  "cargo.toml": { icon: "package", tone: "data" },
  "package-lock.json": { icon: "fileLock", tone: "config" },
  "cargo.lock": { icon: "fileLock", tone: "config" },
  "yarn.lock": { icon: "fileLock", tone: "config" },
  "pnpm-lock.yaml": { icon: "fileLock", tone: "config" },
  ".gitignore": { icon: "branch", tone: "config" },
  ".gitattributes": { icon: "branch", tone: "config" },
  ".gitmodules": { icon: "branch", tone: "config" },
  ".npmrc": { icon: "fileCog", tone: "config" },
  ".editorconfig": { icon: "fileCog", tone: "config" },
  ".env": { icon: "fileKey", tone: "config" },
  dockerfile: { icon: "fileCog", tone: "config" },
  makefile: { icon: "fileShell", tone: "shell" },
  license: { icon: "fileText", tone: "doc" },
};

const PLAIN: FileIcon = { icon: "file", tone: "plain" };

export function fileIcon(name: string, isDir = false, expanded = false): FileIcon {
  if (isDir) return { icon: expanded ? "folderOpen" : "folder", tone: "folder" };
  const lower = name.toLowerCase();
  const exact = BY_NAME[lower];
  if (exact) return exact;
  // Tool configs (vite.config.ts, tsconfig.json, svelte.config.js, .prettierrc, ...).
  if (/(^|[.-])(config|rc)(\.[a-z0-9]+)?$/.test(lower) || /^tsconfig.*\.json$/.test(lower) || /^\.[a-z0-9-]+rc$/.test(lower)) return { icon: "fileCog", tone: "config" };
  const dot = lower.lastIndexOf(".");
  return dot > 0 ? (BY_EXT[lower.slice(dot + 1)] ?? PLAIN) : PLAIN;
}

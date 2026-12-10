/**
 * Language detection: file name first, then extension, then the shebang or a first-line marker.
 * Pure and synchronous; the language packages themselves load lazily (see PLAN.md M3).
 */

export interface LanguageInfo {
  id: string;
  /** Status bar label. */
  label: string;
}

const LANGS: Record<string, string> = {
  plaintext: "Plain Text",
  markdown: "Markdown",
  javascript: "JavaScript",
  jsx: "JavaScript JSX",
  typescript: "TypeScript",
  tsx: "TypeScript JSX",
  json: "JSON",
  jsonc: "JSON with Comments",
  rust: "Rust",
  python: "Python",
  html: "HTML",
  css: "CSS",
  scss: "SCSS",
  less: "Less",
  svelte: "Svelte",
  vue: "Vue",
  xml: "XML",
  yaml: "YAML",
  toml: "TOML",
  ini: "INI",
  sql: "SQL",
  shell: "Shell Script",
  powershell: "PowerShell",
  bat: "Batch",
  csharp: "C#",
  c: "C",
  cpp: "C++",
  java: "Java",
  go: "Go",
  php: "PHP",
  ruby: "Ruby",
  dockerfile: "Dockerfile",
  makefile: "Makefile",
  diff: "Diff",
};

const EXT: Record<string, string> = {
  txt: "plaintext", text: "plaintext", log: "plaintext",
  md: "markdown", markdown: "markdown", mdx: "markdown",
  js: "javascript", mjs: "javascript", cjs: "javascript", jsx: "jsx",
  ts: "typescript", mts: "typescript", cts: "typescript", tsx: "tsx",
  json: "json", jsonc: "jsonc", json5: "jsonc", code_workspace: "jsonc",
  rs: "rust",
  py: "python", pyw: "python", pyi: "python",
  html: "html", htm: "html", xhtml: "html",
  css: "css", scss: "scss", less: "less",
  svelte: "svelte", vue: "vue",
  xml: "xml", xaml: "xml", csproj: "xml", props: "xml", targets: "xml", svg: "xml", resx: "xml", config: "xml",
  yml: "yaml", yaml: "yaml",
  toml: "toml",
  ini: "ini", cfg: "ini", editorconfig: "ini",
  sql: "sql",
  sh: "shell", bash: "shell", zsh: "shell",
  ps1: "powershell", psm1: "powershell", psd1: "powershell",
  bat: "bat", cmd: "bat",
  cs: "csharp", csx: "csharp",
  c: "c", h: "c",
  cpp: "cpp", cc: "cpp", cxx: "cpp", hpp: "cpp", hh: "cpp", hxx: "cpp",
  java: "java",
  go: "go",
  php: "php",
  rb: "ruby",
  diff: "diff", patch: "diff",
};

/** Whole file names, lower case. These win over the extension (`tsconfig.json` is JSONC). */
const NAMES: Record<string, string> = {
  dockerfile: "dockerfile",
  makefile: "makefile",
  gnumakefile: "makefile",
  "cargo.lock": "toml",
  "tsconfig.json": "jsonc",
  "jsconfig.json": "jsonc",
  ".eslintrc.json": "jsonc",
  "settings.json": "jsonc",
  "colors.json": "jsonc",
  "keybindings.json": "jsonc",
  ".gitignore": "ini",
  ".gitattributes": "ini",
  ".npmrc": "ini",
  ".env": "ini",
  ".bashrc": "shell",
  ".zshrc": "shell",
  ".profile": "shell",
};

/** Interpreters named on a `#!` line. */
const SHEBANG: Record<string, string> = {
  sh: "shell", bash: "shell", zsh: "shell", dash: "shell", ksh: "shell",
  node: "javascript", deno: "typescript", bun: "javascript", "ts-node": "typescript", tsx: "typescript",
  python: "python", python3: "python", python2: "python",
  pwsh: "powershell", powershell: "powershell",
  ruby: "ruby", php: "php",
};

function info(id: string): LanguageInfo {
  return { id, label: LANGS[id] ?? LANGS.plaintext };
}

function fromFirstLine(line: string): string | null {
  if (line.startsWith("#!")) {
    // `#!/usr/bin/env python3` and `#!/usr/bin/env -S node --flag` name the interpreter later.
    const words = line.slice(2).trim().split(/\s+/);
    let prog = words[0].split("/").pop()!;
    if (prog === "env") prog = (words[1] === "-S" ? words[2] : words[1]) ?? "";
    prog = prog.toLowerCase();
    // `python3.12` falls back to `python`.
    return SHEBANG[prog] ?? SHEBANG[prog.replace(/[\d.]+$/, "")] ?? null;
  }
  if (/^<\?xml\b/.test(line)) return "xml";
  if (/^<!doctype html/i.test(line) || /^<html[\s>]/i.test(line)) return "html";
  if (/^(diff --git |--- \S)/.test(line)) return "diff";
  return null;
}

/** Detects a document's language from its path and (optionally) its first line. */
export function detectLanguage(path: string | null, firstLine = ""): LanguageInfo {
  const name = (path ?? "").split(/[\\/]/).pop()!.toLowerCase();
  if (name) {
    if (NAMES[name]) return info(NAMES[name]);
    if (name.startsWith("dockerfile.") || name.endsWith(".dockerfile")) return info("dockerfile");
    const dot = name.lastIndexOf(".");
    const ext = dot > 0 ? name.slice(dot + 1) : dot === 0 ? name.slice(1) : "";
    const byExt = EXT[ext.replace(/-/g, "_")];
    if (byExt) return info(byExt);
  }
  const byLine = fromFirstLine(firstLine.replace(/^﻿/, ""));
  return info(byLine ?? "plaintext");
}

export function languageLabel(id: string): string {
  return LANGS[id] ?? LANGS.plaintext;
}

/** Every known language, for a "Change Language Mode" picker. */
export function allLanguages(): LanguageInfo[] {
  return Object.keys(LANGS).map(info);
}

/** A short hint of what a language covers, e.g. `.ts .mts .cts` or `Dockerfile`. */
export function languageHint(id: string, max = 4): string {
  const exts = Object.entries(EXT)
    .filter(([, v]) => v === id)
    .map(([e]) => "." + e.replace(/_/g, "-"));
  const names = Object.entries(NAMES)
    .filter(([n, v]) => v === id && !n.startsWith("."))
    .map(([n]) => n[0].toUpperCase() + n.slice(1));
  const all = [...exts, ...names];
  return all.length > max ? all.slice(0, max).join(" ") + " …" : all.join(" ");
}

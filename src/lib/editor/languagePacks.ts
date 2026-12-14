import type { Extension } from "@codemirror/state";
import type { LanguageSupport } from "@codemirror/language";
import { detectLanguage } from "./languages";

/**
 * Language support, loaded on first use with dynamic imports so none of it is in the startup
 * bundle. Ids come from `detectLanguage`; an id with no entry stays plain text.
 */
const PACKS: Record<string, () => Promise<Extension>> = {
  javascript: async () => (await import("@codemirror/lang-javascript")).javascript(),
  jsx: async () => (await import("@codemirror/lang-javascript")).javascript({ jsx: true }),
  typescript: async () => (await import("@codemirror/lang-javascript")).javascript({ typescript: true }),
  tsx: async () => (await import("@codemirror/lang-javascript")).javascript({ jsx: true, typescript: true }),
  // The JSON grammar marks comments as errors but still highlights the rest, which is enough for JSONC.
  json: async () => (await import("@codemirror/lang-json")).json(),
  jsonc: async () => (await import("@codemirror/lang-json")).json(),
  rust: async () => (await import("@codemirror/lang-rust")).rust(),
  // GitHub-flavoured (tables, task lists, strikethrough); fenced code uses the packs below, lazily.
  markdown: async () => {
    const [{ markdown, markdownLanguage }, { LanguageDescription }] = await Promise.all([import("@codemirror/lang-markdown"), import("@codemirror/language")]);
    const descs = new Map<string, ReturnType<typeof LanguageDescription.of>>();
    return markdown({
      base: markdownLanguage,
      codeLanguages: (info) => {
        const id = codeLanguageId(info);
        if (!id || id === "markdown") return null;
        let d = descs.get(id);
        if (!d) {
          d = LanguageDescription.of({ name: id, load: () => loadLanguageSupport(id).then((x) => x ?? Promise.reject(new Error(`no pack for ${id}`))) });
          descs.set(id, d);
        }
        return d;
      },
    });
  },
  css: async () => (await import("@codemirror/lang-css")).css(),
  scss: async () => (await import("@codemirror/lang-css")).css(),
  less: async () => (await import("@codemirror/lang-css")).css(),
  html: async () => (await import("@codemirror/lang-html")).html(),
  // Close enough until dedicated grammars arrive: markup with script and style blocks.
  svelte: async () => (await import("@codemirror/lang-html")).html(),
  vue: async () => (await import("@codemirror/lang-html")).html(),
  python: async () => (await import("@codemirror/lang-python")).python(),
  xml: async () => (await import("@codemirror/lang-xml")).xml(),
  // Plain values (`port: 8080`, `name: web`) are strings, as in VS Code's YAML grammar; Lezer
  // tags them as untyped content, which themes leave in the text colour, so keys and values blur.
  yaml: async () => {
    const [{ yaml, yamlLanguage }, { LanguageSupport }, { styleTags, tags }] = await Promise.all([
      import("@codemirror/lang-yaml"),
      import("@codemirror/language"),
      import("@lezer/highlight"),
    ]);
    const lang = yamlLanguage.configure({ props: [styleTags({ Literal: tags.string, BlockLiteralContent: tags.string })] });
    return new LanguageSupport(lang, yaml().support);
  },
  c: async () => (await import("@codemirror/lang-cpp")).cpp(),
  cpp: async () => (await import("@codemirror/lang-cpp")).cpp(),
  java: async () => (await import("@codemirror/lang-java")).java(),
  php: async () => (await import("@codemirror/lang-php")).php(),
  sql: async () => (await import("@codemirror/lang-sql")).sql(),
  go: async () => (await import("@codemirror/lang-go")).go(),
  // No Lezer grammar exists for these; CodeMirror's legacy stream modes are the closest.
  csharp: () => legacy(import("@codemirror/legacy-modes/mode/clike").then((m) => m.csharp)),
  ruby: () => legacy(import("@codemirror/legacy-modes/mode/ruby").then((m) => m.ruby)),
  dockerfile: () => legacy(import("@codemirror/legacy-modes/mode/dockerfile").then((m) => m.dockerFile)),
  ini: () => legacy(import("@codemirror/legacy-modes/mode/properties").then((m) => m.properties)),
  diff: () => legacy(import("@codemirror/legacy-modes/mode/diff").then((m) => m.diff)),
  shell: () => legacy(import("@codemirror/legacy-modes/mode/shell").then((m) => m.shell)),
  powershell: () => legacy(import("@codemirror/legacy-modes/mode/powershell").then((m) => m.powerShell)),
  toml: () => legacy(import("@codemirror/legacy-modes/mode/toml").then((m) => m.toml)),
};

async function legacy(mode: Promise<Parameters<typeof import("@codemirror/language").StreamLanguage.define>[0]>): Promise<Extension> {
  const [{ StreamLanguage }, m] = await Promise.all([import("@codemirror/language"), mode]);
  return StreamLanguage.define(m);
}

const cache = new Map<string, Promise<Extension | null>>();

/** The language extension for `id`, or null for plain text. Loads once; failures stay plain. */
export function loadLanguage(id: string): Promise<Extension | null> {
  let p = cache.get(id);
  if (!p) {
    const pack = PACKS[id];
    p = pack
      ? pack().catch((e) => {
          console.error(`language ${id}:`, e);
          return null;
        })
      : Promise.resolve(null);
    cache.set(id, p);
  }
  return p;
}

const INFO_ALIASES: Record<string, string> = {
  js: "javascript", node: "javascript", ts: "typescript", py: "python", py3: "python", rs: "rust",
  cs: "csharp", "c#": "csharp", "c++": "cpp", rb: "ruby", sh: "shell", bash: "shell", zsh: "shell",
  console: "shell", shellsession: "shell", ps: "powershell", ps1: "powershell", pwsh: "powershell",
  yml: "yaml", md: "markdown", htm: "html", svg: "xml", golang: "go", docker: "dockerfile",
  patch: "diff", cfg: "ini", conf: "ini", jsonc: "jsonc", json5: "jsonc",
};

/** The pack id for a fenced code block's info string (`ts`, `python`, `c++ {.line-numbers}`). */
export function codeLanguageId(info: string): string | null {
  const word = info.trim().split(/[\s{,]/)[0].toLowerCase();
  if (!word) return null;
  if (PACKS[word]) return word;
  if (INFO_ALIASES[word]) return INFO_ALIASES[word];
  const byExt = detectLanguage(`x.${word}`).id;
  return PACKS[byExt] ? byExt : null;
}

/** Like `loadLanguage`, but always a LanguageSupport (legacy stream modes get wrapped). */
export async function loadLanguageSupport(id: string): Promise<LanguageSupport | null> {
  const ext = await loadLanguage(id);
  if (!ext) return null;
  const { LanguageSupport, Language } = await import("@codemirror/language");
  if (ext instanceof LanguageSupport) return ext;
  if (ext instanceof Language) return new LanguageSupport(ext);
  return null;
}

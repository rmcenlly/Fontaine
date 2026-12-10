import type { Extension } from "@codemirror/state";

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
  markdown: async () => (await import("@codemirror/lang-markdown")).markdown(),
  css: async () => (await import("@codemirror/lang-css")).css(),
  scss: async () => (await import("@codemirror/lang-css")).css(),
  less: async () => (await import("@codemirror/lang-css")).css(),
  html: async () => (await import("@codemirror/lang-html")).html(),
  // Close enough until dedicated grammars arrive: markup with script and style blocks.
  svelte: async () => (await import("@codemirror/lang-html")).html(),
  vue: async () => (await import("@codemirror/lang-html")).html(),
  python: async () => (await import("@codemirror/lang-python")).python(),
  xml: async () => (await import("@codemirror/lang-xml")).xml(),
  yaml: async () => (await import("@codemirror/lang-yaml")).yaml(),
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

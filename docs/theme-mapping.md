# Theme mapping

How a VS Code colour theme becomes Fontaine's UI and syntax colours, and where it falls short.
The code is the source of truth. This doc explains it and lists the gaps.

| Stage | Code |
|---|---|
| Load: JSONC, `include`, import | `src-tauri/src/theme.rs` |
| Workbench colours → `--f-*` CSS variables | `src/lib/theme/resolve.ts` (`TOKENS`), table in DESIGN.md §3 |
| `tokenColors` → CodeMirror highlight tags | `src/lib/theme/highlight.ts` (`TAG_SCOPES`) |
| `semanticTokenColors` → highlight tags | `src/lib/theme/highlight.ts` (`SEMANTIC_TAGS`) |
| Which theme is active, loading on demand | `src/lib/theme/runtime.svelte.ts` |

## 1. Loading

A theme file is JSONC: comments, trailing commas and a BOM are all accepted. `include` follows
VS Code:

- The included file loads first, and the including file layers on top. Paths are relative to the
  including file. Includes may nest, up to 16 levels; a cycle is an error.
- `colors` and `semanticTokenColors` merge key by key, and the including file wins.
- `tokenColors` concatenate, with the included rules first. Later rules win ties, so the including
  file's rules take precedence.
- `tokenColors` may be a path. A JSON file is inlined: either an array, or an object with
  `tokenColors` or `settings`. A `.tmTheme` (plist) is **dropped**, so the workbench colours still
  apply but syntax colours fall back to Fontaine's defaults.

**Light or dark.** VS Code theme files often carry no `type`, because VS Code reads it from the
extension's `package.json` (`contributes.themes[].uiTheme`). Fontaine decides in this order:

1. The manifest entry whose `path` points at the imported file, searching up to three folders up.
   Its `label` is also used as the theme name.
2. The theme's own `type`.
3. The luminance of `colors["editor.background"]`: below 0.4 is dark.
4. Dark.

**Where themes come from.**

- **Fontaine Light and Dark** ship in the JS bundle, so the default theme needs no IPC call at
  startup.
- **Dark Modern and Light Modern** (VS Code's defaults, MIT) are compiled into the binary from
  `src-tauri/themes/vscode/`, and loaded the first time they're chosen.
- **Imported themes** (`Import Color Theme…`) are resolved once and stored as a single flattened
  JSON file in the app data `themes` folder. Re-importing a theme with the same name replaces it.
  `Remove Imported Color Theme…` deletes it, and any setting that named it falls back to the
  Fontaine theme.

## 2. Workbench colours

Each `--f-*` token reads a list of VS Code colour keys in order. The first key the theme (or
`colors.json`) defines wins. Failing that, an optional derivation from other tokens applies, and
then VS Code's default for the theme type. The table, with every key, is in DESIGN.md §3 and
`TOKENS` in `resolve.ts`. Translucent values on four tokens (`select-bg`, `hover-bg`, `tab-bg`,
`current-line`) are flattened onto their backdrop, so the chrome never shows through twice.

`colors.json` overrides use VS Code's `workbench.colorCustomizations` shape. Top-level keys apply to
every theme, and `"[Theme Name]": { … }` applies to one theme. A `tokenColors` array is appended
after the theme's own rules, so its rules win.

## 3. Syntax colours: TextMate scopes → Lezer tags

VS Code colours text by TextMate *scopes* that a grammar assigns, such as
`entity.name.function.ts`. CodeMirror colours text by a fixed set of Lezer *tags*, such as
`function(variableName)`, which each language's grammar emits. Fontaine can't run TextMate
grammars, so the mapping goes the other way. For each Lezer tag, `TAG_SCOPES` lists the scopes a
theme would use for the same construct, most specific first. The first scope that any theme rule
matches gives the tag its style.

A rule matches a scope when its selector is a dot-prefix of it: `keyword.control` matches
`keyword.control.flow`. More matched segments win, and among equal matches the later rule wins.
These are VS Code's rules, simplified.

| Lezer tag | Scopes tried, in order |
|---|---|
| `comment`, `lineComment`, `blockComment`, `docComment` | `comment.line` / `comment.block` / `comment.block.documentation`, then `comment` |
| `keyword` | `keyword`, `storage` |
| `controlKeyword` | `keyword.control`, `keyword` |
| `operatorKeyword` | `keyword.operator.expression`, `keyword.operator`, `keyword` |
| `definitionKeyword` | `storage.type`, `storage`, `keyword` |
| `moduleKeyword` | `keyword.control.import`, `keyword.control`, `keyword` |
| `modifier` | `storage.modifier`, `storage`, `keyword` |
| `self` | `variable.language.this`, `variable.language`, `keyword` |
| `string`, `special(string)` | `string.template` (special only), `string` |
| `character`, `regexp`, `escape` | `constant.character` / `string.regexp` / `constant.character.escape`, then `string` |
| `number`, `bool`, `null`, `atom`, `unit` | `constant.numeric` / `constant.language.boolean` / `constant.language.null` / `constant.language` / `keyword.other.unit`, then `constant` |
| `constant(variableName)` | `variable.other.constant`, `constant.other`, `constant`, `variable` |
| `standard(variableName)` | `support.variable`, `support`, `variable` |
| `variableName`, `definition(…)`, `local(…)`, `special(…)` | `variable.other` / `variable.other.readwrite` / `variable.other.local` / `variable.language`, then `variable` |
| `function(variableName)`, `function(definition(…))` | `entity.name.function`, `support.function` (calls also `meta.function-call`) |
| `function(propertyName)` | `entity.name.function.member`, `entity.name.function`, `support.function` |
| `propertyName`, `definition(propertyName)` | `variable.other.property`, `support.type.property-name`, `meta.object-literal.key`, `variable` |
| `labelName` | `entity.name.label`, `variable` |
| `typeName` | `entity.name.type`, `support.type`, `storage.type` |
| `className` | `entity.name.class`, `entity.name.type`, `support.class` |
| `namespace` | `entity.name.namespace`, `entity.name.type.module`, `entity.name.type` |
| `macroName` | `entity.name.function.macro`, `entity.name.function`, `support.function` |
| `tagName`, `attributeName`, `attributeValue` | `entity.name.tag` / `entity.other.attribute-name` / `string.quoted`, `string` |
| `operator`, `punctuation`, `bracket`, `angleBracket`, `separator` | `keyword.operator` / `punctuation.section`, `meta.brace` / `punctuation.definition.tag` / `punctuation.separator`, then `punctuation` |
| `meta`, `processingInstruction` | `meta.preprocessor`, `keyword.other` (meta only), `meta` |
| Markdown: `heading`, `emphasis`, `strong`, `strikethrough`, `link`, `url`, `quote`, `monospace`, `list`, `contentSeparator` | `markup.heading` (or `entity.name.section`), `markup.italic`, `markup.bold`, `markup.strikethrough`, `markup.underline.link` (or `string.other.link`), `markup.quote`, `markup.inline.raw` (or `markup.raw`), `markup.list`, `meta.separator` |
| Diff: `inserted`, `deleted`, `changed` | `markup.inserted`, `markup.deleted`, `markup.changed` |
| `invalid` | `invalid` |

`fontStyle` carries over: `italic`, `bold`, `underline` and `strikethrough`.

## 4. Semantic token colours

Fontaine has no language servers, so "semantic" can only mean what a Lezer grammar can tell apart.
A theme's `semanticTokenColors` apply to the closest tag. They layer over the TextMate result field
by field: a semantic foreground keeps a TextMate italic unless the semantic rule sets
`fontStyle`, and an explicit `"fontStyle": ""` clears it, as in VS Code. Selectors with a modifier
(`variable.readonly`) are applied after plain ones, so they win regardless of key order.

| Selector | Lezer tags |
|---|---|
| `namespace` | `namespace` |
| `type`, `enum`, `interface`, `struct`, `typeParameter` | `typeName` |
| `class` | `className` |
| `parameter` | `local(variableName)` |
| `variable` | `variableName`, `definition(variableName)` |
| `variable.readonly`, `enumMember` | `constant(variableName)` |
| `property` | `propertyName`, `definition(propertyName)` |
| `function` | `function(variableName)` |
| `function.declaration` | `function(definition(variableName))` |
| `method` | `function(propertyName)` |
| `macro`, `label` | `macroName`, `labelName` |
| `comment` | `comment`, `lineComment`, `blockComment` |
| `string`, `stringLiteral` | `string` |
| `keyword` | `keyword` |
| `number`, `numberLiteral` | `number` |
| `regexp`, `operator` | `regexp`, `operator` |
| `newOperator` | `operatorKeyword` |

## 5. Known gaps

- **Descendant selectors** (`source.js entity.name.function`) are reduced to their last scope, so a
  rule meant for one language applies to all of them. Exclusions (`-comment`) are ignored.
- **Language-specific colours** can't be told apart: Lezer tags carry no language, so
  `entity.name.function.ts` and `entity.name.function.py` get the same colour. The same applies to
  language-qualified semantic selectors (`type:typescript`), which are skipped.
- **Semantic modifiers** other than `readonly` and `declaration` (`deprecated`, `static`, `async`,
  `defaultLibrary` and so on) are skipped, because no grammar reports them.
- **Grammar granularity differs.** Each Lezer grammar decides which tags it emits, and they classify
  differently from TextMate grammars. For example, VS Code's JavaScript grammar scopes a parameter
  as `variable.parameter`, but the Lezer grammar tags it `definition(variableName)`, the same as a
  `let` binding, so a theme's parameter colour never shows. Colours will be close to VS Code's, not
  identical.
- **`.tmTheme` token colours** are dropped on import (see §1).
- **Per-token backgrounds** (`settings.background`) are ignored, as in VS Code's editor.
- **Svelte and Vue** use the HTML grammar until dedicated grammars are added, so script blocks are
  coloured as JavaScript and template expressions as plain text.

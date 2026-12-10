import { HighlightStyle, type TagStyle } from "@codemirror/language";
import { tags as t, type Tag } from "@lezer/highlight";
import type { TokenColorRule } from "./types";

/**
 * TextMate scope → Lezer tag mapping. Each Lezer tag lists the TextMate scopes a VS Code theme would
 * colour for the same construct, most specific first; the first scope any theme rule matches wins.
 * Exact parity is impossible (TextMate grammars and Lezer grammars classify differently), so this
 * aims for "close". The full mapping and its known gaps are documented in docs/theme-mapping.md.
 */
export const TAG_SCOPES: [Tag, string[]][] = [
  [t.comment, ["comment"]],
  [t.lineComment, ["comment.line", "comment"]],
  [t.blockComment, ["comment.block", "comment"]],
  [t.docComment, ["comment.block.documentation", "comment.block", "comment"]],
  [t.keyword, ["keyword", "storage"]],
  [t.controlKeyword, ["keyword.control", "keyword"]],
  [t.operatorKeyword, ["keyword.operator.expression", "keyword.operator", "keyword"]],
  [t.definitionKeyword, ["storage.type", "storage", "keyword"]],
  [t.moduleKeyword, ["keyword.control.import", "keyword.control", "keyword"]],
  [t.modifier, ["storage.modifier", "storage", "keyword"]],
  [t.self, ["variable.language.this", "variable.language", "keyword"]],
  [t.string, ["string"]],
  [t.special(t.string), ["string.template", "string"]],
  [t.character, ["constant.character", "string"]],
  [t.regexp, ["string.regexp", "string"]],
  [t.escape, ["constant.character.escape", "constant.character", "string"]],
  [t.number, ["constant.numeric", "constant"]],
  [t.bool, ["constant.language.boolean", "constant.language", "constant"]],
  [t.null, ["constant.language.null", "constant.language", "constant"]],
  [t.atom, ["constant.language", "constant"]],
  [t.unit, ["keyword.other.unit", "constant.numeric"]],
  [t.constant(t.variableName), ["variable.other.constant", "constant.other", "constant", "variable"]],
  [t.standard(t.variableName), ["support.variable", "support", "variable"]],
  [t.variableName, ["variable.other", "variable"]],
  [t.definition(t.variableName), ["variable.other.readwrite", "meta.definition.variable", "variable"]],
  [t.local(t.variableName), ["variable.other.local", "variable"]],
  [t.special(t.variableName), ["variable.language", "variable"]],
  [t.function(t.variableName), ["entity.name.function", "support.function", "meta.function-call"]],
  [t.function(t.definition(t.variableName)), ["entity.name.function", "support.function"]],
  [t.function(t.propertyName), ["entity.name.function.member", "entity.name.function", "support.function"]],
  [t.propertyName, ["variable.other.property", "support.type.property-name", "meta.object-literal.key", "variable"]],
  [t.definition(t.propertyName), ["variable.other.property", "meta.object-literal.key", "variable"]],
  [t.labelName, ["entity.name.label", "variable"]],
  [t.typeName, ["entity.name.type", "support.type", "storage.type"]],
  [t.className, ["entity.name.class", "entity.name.type", "support.class"]],
  [t.namespace, ["entity.name.namespace", "entity.name.type.module", "entity.name.type"]],
  [t.macroName, ["entity.name.function.macro", "entity.name.function", "support.function"]],
  [t.tagName, ["entity.name.tag"]],
  [t.attributeName, ["entity.other.attribute-name"]],
  [t.attributeValue, ["string.quoted", "string"]],
  [t.operator, ["keyword.operator"]],
  [t.punctuation, ["punctuation"]],
  [t.bracket, ["punctuation.section", "meta.brace", "punctuation"]],
  [t.angleBracket, ["punctuation.definition.tag", "punctuation"]],
  [t.separator, ["punctuation.separator", "punctuation"]],
  [t.meta, ["meta.preprocessor", "keyword.other", "meta"]],
  [t.processingInstruction, ["meta.preprocessor", "meta"]],
  [t.heading, ["markup.heading", "entity.name.section"]],
  [t.emphasis, ["markup.italic"]],
  [t.strong, ["markup.bold"]],
  [t.strikethrough, ["markup.strikethrough"]],
  [t.link, ["markup.underline.link", "string.other.link"]],
  [t.url, ["markup.underline.link", "string.other.link"]],
  [t.quote, ["markup.quote"]],
  [t.monospace, ["markup.inline.raw", "markup.raw"]],
  [t.list, ["markup.list", "punctuation.definition.list"]],
  [t.contentSeparator, ["meta.separator", "punctuation"]],
  [t.inserted, ["markup.inserted"]],
  [t.deleted, ["markup.deleted"]],
  [t.changed, ["markup.changed"]],
  [t.invalid, ["invalid"]],
];

interface FlatRule {
  selector: string[]; // dot segments of the last scope in the selector
  settings: TokenColorRule["settings"];
  order: number;
}

/** Flattens rules; descendant selectors ("a b") are reduced to their last scope. */
function flatten(rules: TokenColorRule[]): FlatRule[] {
  const out: FlatRule[] = [];
  rules.forEach((rule, order) => {
    if (!rule.scope) return;
    const scopes = Array.isArray(rule.scope) ? rule.scope : rule.scope.split(",");
    for (const raw of scopes) {
      const s = raw.trim();
      if (!s || s.startsWith("-")) continue;
      const parts = s.split(/\s+/);
      const last = parts[parts.length - 1];
      out.push({ selector: last.split("."), settings: rule.settings, order: order + (parts.length > 1 ? 0.5 : 0) });
    }
  });
  return out;
}

/** Score of a rule selector against a scope: matched segment count, or -1 when it doesn't match. */
export function scopeScore(selector: string[], scope: string[]): number {
  if (selector.length > scope.length) return -1;
  for (let i = 0; i < selector.length; i++) if (selector[i] !== scope[i]) return -1;
  return selector.length;
}

/** Resolves the effective settings for one scope (most specific rule wins; later rules break ties). */
export function settingsForScope(rules: FlatRule[], scope: string): TokenColorRule["settings"] | null {
  const parts = scope.split(".");
  let best: FlatRule | null = null;
  let bestScore = -1;
  for (const r of rules) {
    const s = scopeScore(r.selector, parts);
    if (s > bestScore || (s === bestScore && s >= 0 && best && r.order >= best.order)) {
      best = r;
      bestScore = s;
    }
  }
  return bestScore > 0 && best ? best.settings : null;
}

/**
 * Semantic token selector → Lezer tags. Fontaine has no language servers, so "semantic" here means
 * whatever the Lezer grammar can tell apart; the theme's semantic colours apply to the closest tag.
 * Only the modifiers listed here are honoured; other modifiers and language-qualified selectors
 * (`type:typescript`) are skipped, as they can't be told apart without a language server.
 */
export const SEMANTIC_TAGS: Record<string, Tag[]> = {
  namespace: [t.namespace],
  type: [t.typeName],
  class: [t.className],
  enum: [t.typeName],
  interface: [t.typeName],
  struct: [t.typeName],
  typeParameter: [t.typeName],
  parameter: [t.local(t.variableName)],
  variable: [t.variableName, t.definition(t.variableName)],
  "variable.readonly": [t.constant(t.variableName)],
  property: [t.propertyName, t.definition(t.propertyName)],
  enumMember: [t.constant(t.variableName)],
  function: [t.function(t.variableName)],
  "function.declaration": [t.function(t.definition(t.variableName))],
  method: [t.function(t.propertyName)],
  macro: [t.macroName],
  label: [t.labelName],
  comment: [t.comment, t.lineComment, t.blockComment],
  string: [t.string],
  stringLiteral: [t.string],
  keyword: [t.keyword],
  number: [t.number],
  numberLiteral: [t.number],
  regexp: [t.regexp],
  operator: [t.operator],
  newOperator: [t.operatorKeyword],
};

type SemanticValue = string | { foreground?: string; fontStyle?: string; bold?: boolean; italic?: boolean; underline?: boolean; strikethrough?: boolean };

function styleFrom(foreground: string | undefined, fontStyle: string, extra: Partial<Record<"bold" | "italic" | "underline" | "strikethrough", boolean>> = {}): Omit<TagStyle, "tag"> {
  const spec: Omit<TagStyle, "tag"> = {};
  if (foreground) spec.color = foreground;
  const has = (k: "bold" | "italic" | "underline" | "strikethrough") => extra[k] ?? fontStyle.includes(k);
  if (has("italic")) spec.fontStyle = "italic";
  if (has("bold")) spec.fontWeight = "bold";
  const deco = [has("underline") && "underline", has("strikethrough") && "line-through"].filter(Boolean);
  if (deco.length) spec.textDecoration = deco.join(" ");
  return spec;
}

export function tagStyles(tokenColors: TokenColorRule[], semantic?: Record<string, SemanticValue> | null): TagStyle[] {
  const rules = flatten(tokenColors);
  const byTag = new Map<Tag, TagStyle>();
  for (const [tag, scopes] of TAG_SCOPES) {
    for (const scope of scopes) {
      const settings = settingsForScope(rules, scope);
      if (!settings) continue;
      byTag.set(tag, { tag, ...styleFrom(settings.foreground, settings.fontStyle ?? "") });
      break;
    }
  }
  // Semantic colours layer over the TextMate result per field, so a semantic foreground keeps the
  // TextMate italic unless the semantic rule says otherwise. Plain selectors go first, then the
  // modifier ones (`variable.readonly`), which are more specific.
  const entries = Object.entries(semantic ?? {}).filter(([sel]) => SEMANTIC_TAGS[sel]);
  entries.sort(([a], [b]) => a.split(".").length - b.split(".").length);
  for (const [sel, value] of entries) {
    const v = typeof value === "string" ? { foreground: value } : value;
    const over = styleFrom(v.foreground, v.fontStyle ?? "", v);
    // An explicit empty fontStyle clears TextMate styling, as in VS Code.
    const clear = v.fontStyle === "" ? { fontStyle: undefined, fontWeight: undefined, textDecoration: undefined } : {};
    for (const tag of SEMANTIC_TAGS[sel]) byTag.set(tag, { ...byTag.get(tag), ...clear, ...over, tag });
  }
  return [...byTag.values()].filter((s) => s.color || s.fontStyle || s.fontWeight || s.textDecoration);
}

export function highlightStyle(tokenColors: TokenColorRule[], semantic?: Record<string, SemanticValue> | null): HighlightStyle {
  return HighlightStyle.define(tagStyles(tokenColors, semantic));
}

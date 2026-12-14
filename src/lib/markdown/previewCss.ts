/**
 * Styles inside the preview's shadow root. Colours come from the theme's `--f-*` variables
 * (custom properties inherit through the shadow boundary), so a theme switch needs no re-render.
 * The page reads like the live view: the UI face for prose, Cascadia for code, one measure.
 */
export const PREVIEW_CSS = `
:host { contain: content; }
.md {
  box-sizing: border-box;
  max-width: var(--f-md-measure, 96rem);
  margin: 0 auto;
  padding: 28px 32px 30vh;
  font: calc(var(--f-code-size) + 2px)/1.65 var(--f-ui-font);
  color: var(--f-text);
  overflow-wrap: break-word;
}
.md > :first-child { margin-top: 0; }
p, ul, ol, dl, table, pre, blockquote, details, .markdown-alert { margin: 0 0 0.9em; }
h1, h2, h3, h4, h5, h6 { font-weight: 650; line-height: 1.3; margin: 1.4em 0 0.5em; }
h1 { font-size: 1.75em; }
h2 { font-size: 1.4em; }
h3 { font-size: 1.18em; }
h4 { font-size: 1.05em; }
h5, h6 { font-size: 1em; color: var(--f-secondary); }
h1, h2 { padding-bottom: 0.25em; border-bottom: 1px solid var(--f-md-rule); }
a { color: var(--f-link); text-decoration: underline; text-decoration-thickness: 1px; text-underline-offset: 2px; }
strong { font-weight: 700; }
del { color: var(--f-secondary); }
hr { border: 0; height: 1px; background: var(--f-md-rule); margin: 1.6em 0; }
ul, ol { padding-left: 1.6em; }
li + li, li > ul, li > ol { margin-top: 0.2em; }
li > ul, li > ol { margin-bottom: 0; }
li::marker { color: var(--f-signal-text); }
ul.contains-task-list { list-style: none; padding-left: 0.4em; }
li.task-list-item > ul { padding-left: 1.6em; }
li.task-list-item:has(> input:checked) { color: var(--f-secondary); text-decoration: line-through; }
input[type=checkbox] { margin: 0 0.45em 0 0; vertical-align: -0.1em; accent-color: var(--f-signal); cursor: pointer; }
code, kbd, pre { font-family: var(--f-code-font); font-variant-ligatures: var(--f-code-ligatures, none); }
:not(pre) > code { font-size: 0.88em; background: var(--f-md-code-bg); border-radius: 3px; padding: 0.1em 0.3em; }
pre {
  font-size: var(--f-code-size);
  line-height: var(--f-code-lh);
  background: var(--f-md-code-bg);
  border-radius: 4px;
  padding: 10px 14px;
  overflow-x: auto;
}
kbd {
  font-size: 0.82em;
  padding: 0.05em 0.4em;
  border: 1px solid var(--f-md-rule);
  border-bottom-width: 2px;
  border-radius: 3px;
}
blockquote { margin-left: 0; padding: 0 0 0 14px; border-left: 3px solid var(--f-md-quote); color: var(--f-secondary); }
blockquote > :last-child { margin-bottom: 0; }
table { border-collapse: collapse; display: block; overflow-x: auto; max-width: 100%; font-size: 0.95em; }
th, td { border: 1px solid var(--f-md-rule); padding: 4px 10px; }
th { font-weight: 650; background: var(--f-md-code-bg); }
th:not([align]), td:not([align]) { text-align: left; }
img { max-width: 100%; border-radius: 3px; }
.missing-image { color: var(--f-secondary); font-style: italic; }
details > summary { cursor: pointer; font-weight: 600; }
.markdown-alert { padding: 2px 0 2px 14px; border-left: 3px solid var(--f-md-quote); }
.markdown-alert-title { font-weight: 650; margin-bottom: 0.3em; }
.markdown-alert-note .markdown-alert-title, .markdown-alert-tip .markdown-alert-title { color: var(--f-link); }
.markdown-alert-important .markdown-alert-title { color: var(--f-signal-text); }
.markdown-alert-warning .markdown-alert-title, .markdown-alert-caution .markdown-alert-title { color: var(--f-error); }
.markdown-alert > :last-child { margin-bottom: 0; }
.footnotes { font-size: 0.9em; color: var(--f-secondary); border-top: 1px solid var(--f-md-rule); margin-top: 2em; padding-top: 0.8em; }
.error { color: var(--f-error); }
::selection { background: var(--f-selection); }
`;

/**
 * HTML preview: the page's own look, not Fontaine's. The wrapper stands in for `<html>` and
 * `<body>` (their selectors are re-pointed in Rust) with the browser's defaults: white page,
 * black serif text, an 8px body margin. The page's own styles come after and win.
 */
export const HTML_PREVIEW_CSS = `
:host { contain: content; }
.html-root { all: initial; display: block; min-height: 100%; background: #fff; color: #000; color-scheme: light; }
.html-body { display: block; margin: 8px; font: 16px "Times New Roman", serif; line-height: normal; }
.error { color: #b00020; font: 13px var(--f-ui-font); }
`;

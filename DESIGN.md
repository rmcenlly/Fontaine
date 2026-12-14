# Fontaine: design system

The owner approved the direction on 2026-12-10, after three steered rounds. This file sets the
visual decisions for all UI code. The impeccable documenter will refresh it from the built app at
the end of M1, and again after the M7 polish pass. The direction contract lives in
`.impeccable/surfaces/src-app-svelte.md`.

Reference sketches (approved): `.impeccable/mocks/decision/catalogue3-light.html` and
`catalogue3-dark.html`, with screenshots alongside.

## 1. World: Card Catalogue

A familiar editor kept like a well-ordered library card catalogue, which is where *Inquire* and
*Acquire* come from:

- **Steel cabinet** chrome: the title bar, icon rail and sidebar are two close steps of steel
  green.
- **Card stock** highlights: the selected row, the active tab, Acquire cards, and the light editor
  ground.
- **Brass** labels: section headings and the status-bar strip.
- **Red signal edge**: marks where you are (active rail view, selected card). The active tab is
  marked by its paper fill, a 4px raise and weight 600, not by a red line (as in the approved comp).

The layout is the standard VS Code arrangement, as the owner chose. The world shows up in type,
palette, density and one signature move: **Acquire opens as a drawer of index cards** over the
editor. It shows up nowhere else. No wood grain, textures, skeuomorphic drawers or ornament.

## 2. Layout

```
┌ title bar 34 ─ FONTAINE  File Edit View Go Git ─── [ project · branch   Ctrl+P ] ──── ─ □ × ┐
├ rail 46 ┬ sidebar 256 (resizable) ┬ tabs 36 ────────────────────────────────────────────────┤
│ Explorer│ DRAWER · PROJECT         │ editor                                                 │
│ Inquire │ tree rows …       count  │                                                        │
│ SCM (4) │                    M/A/U │                                                        │
│ Sessions│                          │                                                        │
│ ……      │                          │                                                        │
│ Themes  │                          │                                                        │
│ Settings│                          │                                                        │
├─────────┴──────────────────────────┴────────────────────────────────────────────────────────┤
└ status 26 (brass) ─ branch ↑↓ · changes · indexing… ───── │Ln,Col│Spaces│UTF-8│LF│Lang│ ────┘
```

- **Title bar** (custom, `decorations: false`, with native window controls drawn by us):
  - On the left, the wordmark `FONTAINE` (11.5px, weight 700, tracking 0.12em) and menus.
  - In the centre, the **project label**: 520×22px, 5px radius, `--f-chrome-2` fill, 1px
    `--f-chrome-edge` border, a 6px brass dot, then `project · branch` and `Ctrl+P` at the right.
    Clicking it opens Acquire. With no workspace it reads "No folder open · <active file>" and the
    dot is hollow. When the active file has unsaved changes, a 6px `--f-signal` CSS dot sits
    before its name.
  - The rest is the drag region.
- **Icon rail** (46px): Explorer, Inquire, Source control (brass count badge), Sessions. Themes and
  Settings sit at the bottom. The active item gets a 3px red signal edge on its left, and its icon
  turns to `--f-chrome-fg`. Clicking the active item collapses the sidebar (same as Ctrl+B).
- **Sidebar** (256px default, resizable 180–480, collapsible with Ctrl+B): a section heading in
  label style, then the view body. Headings are `DRAWER · <PROJECT>` for Explorer, `INQUIRE`,
  `SOURCE CONTROL`, `SESSIONS`.
- **Tabs row** (36px): card tabs on a `--f-chrome` ground (see components). It overflows into
  horizontal scroll with a "more tabs" menu at the end. For a Markdown or HTML file, the right end
  holds the view switch: a segmented control (Text, Live, Split, Preview; HTML has no Live), 22px
  segments on a `--f-chrome-2` well with a 1px `--f-chrome-edge` border, the current view in tab
  card stock at weight 600. HTML adds a separate **Browser** button for the script-running window.
  Files dropped on the window open as tabs (a folder becomes the workspace), with a dashed
  `--f-focus` frame and "Drop to open" over the editor while dragging. Double-clicking the title
  bar maximizes or restores.
- **Editor**: CodeMirror fills the area. The gutter holds line numbers and git markers.
- **Bottom panel: the terminal** (Ctrl+J), under the editor and above the status bar, 260px by
  default, resizable from its top edge (120px to 70% of the window). Hidden, it takes no space;
  its shells keep running.
- **Status bar** (26px): a brass strip. State is on the left, and right-hand items each sit in a
  cell divided by a 1px `--f-status-divider` rule.
- **Overlays** (Acquire, command palette, Inquire quick view, dialogs) drop from 8px below the
  tabs row, centred over the editor area, 640px wide.

## 3. Colour

### Tokens

Every component reads **only** `--f-*` semantic variables. `src/styles/tokens.css` defines each
`--f-*` from a theme variable, `--vsc-<key>` (the VS Code workbench key with dots replaced by
dashes), with a fallback chain. The theme runtime writes `--vsc-*` from whichever theme is active.
Your `colors.json` overrides are merged over the theme first, the way
`workbench.colorCustomizations` works in VS Code.

| Semantic token | Role | VS Code key(s), in fallback order |
|---|---|---|
| `--f-chrome` | Title bar, rail, tabs ground | `titleBar.activeBackground` → `activityBar.background` |
| `--f-chrome-fg` | Text and icons on chrome | `titleBar.activeForeground` |
| `--f-chrome-dim` | Inactive rail icons, menus | `activityBar.inactiveForeground` |
| `--f-chrome-2` | Sidebar, overlay shell, project label | `sideBar.background` |
| `--f-chrome-edge` | Hairlines on chrome | `sideBar.border` → `contrastBorder` → derived |
| `--f-side-fg` | Tree text | `sideBar.foreground` |
| `--f-label` | Brass headings and labels | `fontaine.labelForeground` → `sideBarSectionHeader.foreground` |
| `--f-select-bg` / `--f-select-fg` | Card-stock selection | `list.activeSelectionBackground` / `list.activeSelectionForeground` |
| `--f-hover-bg` | Row hover | `list.hoverBackground` |
| `--f-signal` | Red signal edge, dirty dot, fuzzy-match letters | `tab.activeBorderTop` → `activityBar.activeBorder` → `focusBorder` |
| `--f-focus` | Keyboard focus ring | `focusBorder` |
| `--f-focus-chrome` / `-select` / `-status` | The ring on the drawer (title bar, rail, sidebar), on a selected row, and on the status bar | derived: `--f-focus` moved toward white or black just far enough for 3:1 on that ground, so a theme that already passes is unchanged |
| `--f-paper` / `--f-text` | Editor ground and text, active tab, cards | `editor.background` / `editor.foreground` |
| `--f-tab-bg` / `--f-tab-fg` | Inactive card tab | `tab.inactiveBackground` / `tab.inactiveForeground` |
| `--f-card-edge` | Card top edge (unselected) | `fontaine.cardEdge` → derived from `--f-paper` |
| `--f-muted` | Line numbers and other low-emphasis marks (not for text that must be read) | `editorLineNumber.foreground` → `descriptionForeground` |
| `--f-secondary` | Secondary text on paper that must be read: card paths, key bindings, hints (AA, tested) | `descriptionForeground` → derived 62% text on paper |
| `--f-placeholder` | Input placeholder (AA, tested) | `input.placeholderForeground` → `--f-secondary` |
| `--f-status-bg` / `--f-status-fg` | Brass strip | `statusBar.background` / `statusBar.foreground` |
| `--f-status-divider` | Status cell rules | `statusBar.border` → derived (fg at 28%) |
| `--f-badge-bg` / `--f-badge-fg` | Rail count badge | `activityBarBadge.background` / `activityBarBadge.foreground` |
| `--f-git-mod` / `-add` / `-del` / `-untracked` / `-conflict` | Git state | `gitDecoration.*ResourceForeground`, `editorGutter.*Background` |
| `--f-shadow` | Overlay elevation | `widget.shadow` |
| `--f-md-code-bg` | Markdown code ground, table header | `textCodeBlock.background` → derived (text 6% over paper) |
| `--f-md-rule` | Markdown rules, table lines, h1/h2 underline | `textSeparator.foreground`, `textBlockQuote.border` → derived (text 20%) |
| `--f-md-quote` | Markdown quote bar | `textBlockQuote.border` → derived (signal 60%) |

**`fontaine.*` keys** are extra keys that any theme or `colors.json` may set. Themes that don't
set them fall back to the standard keys above. Missing standard keys fall back to VS Code's
defaults for that theme type (dark, light or high contrast). The defaults table is copied from VS
Code's `colorRegistry` and lives in `src/lib/theme/defaults.ts`.

### Fontaine themes (shipped as ordinary VS Code theme JSON)

**The default theme follows the system.** Fontaine Light when Windows is in light mode, Fontaine
Dark when it's in dark mode, switching live. Choosing another theme turns following off. A
"Follow system" option can pair any light theme with any dark one, and defaults to the two Fontaine
themes.

The chrome is identical in both modes. Only the editor (paper) and the tabs change.

| Role | Fontaine Light | Fontaine Dark |
|---|---|---|
| Chrome (title, rail, tabs ground) | `#1E2B26` | `#1E2B26` |
| Chrome 2 (sidebar, overlay shell) | `#26352F` | `#26352F` |
| Chrome edge | `#3A4C44` | `#3A4C44` |
| Chrome fg / dim | `#E6E1D3` / `#9FA9A2` | `#E6E1D3` / `#9FA9A2` |
| Tree text | `#C9CDBF` | `#C9CDBF` |
| Label (brass) | `#B89B5E` | `#B89B5E` |
| Selection (card stock) | `#E6E1D3` on `#22231F` | `#E6E1D3` on `#22231F` |
| Signal (red) | `#B4432F` | `#D0634C` (lifted for dark paper) |
| Paper / text | `#E6E1D3` / `#22231F` | `#18211D` / `#E1DCCD` |
| Inactive tab bg / fg | `#C9C3B1` / `#22231F` | `#2E3F38` / `#B9BFB3` |
| Card edge | `#D3CCB8` | `#33443C` |
| Muted (line numbers) | `#8A867A` | `#7D8982` |
| Secondary / placeholder | `#5F5B53` (5.2:1 on paper, 4.6:1 on the code and collapsed-lines band; was `#66625A`) | `#8A958E` (5.31:1) |
| Current line | `#DDD7C6` | `#1F2A25` |
| Status bg / fg | `#B89B5E` / `#22231F` | `#B89B5E` / `#22231F` (the same brass, as in the comp) |
| Badge | `#B89B5E` / `#22231F` | `#B89B5E` / `#22231F` |
| Git modified / added / deleted / untracked / conflict | the same as dark: they are drawn on the drawer, which is dark in both themes (changed in M7; the old paper-tuned values were 2–3:1 there) | `#D9A55B` / `#7FB08A` / `#E2826C` / `#989E95` / `#C58AD6` (all ≥ 4.6:1 on `#26352F`) |
| Gutter modified / added | `#937C4B` / `#5C8966` (3:1 on paper) | `#B89B5E` / `#5E8C68` |
| Error text | `#A93F2C` (4.7:1) | `#E07A63` |
| Focus ring | `#3D5A80` on paper; `--f-focus-chrome` (`#687E9C`) on the drawer | `#8FB3E0` |

Terminal (`terminal.ansi*`), drawn from the syntax palette, every foreground at least 4.5:1 on
paper (ANSI black on dark paper is a ground colour and exempt). Other themes keep their own
terminal colours; xterm.js raises any foreground under 4.5:1 at runtime (`minimumContrastRatio`).

| ANSI | Light | Dark |
|---|---|---|
| Black / bright | `#22231F` / `#5F5B53` | `#0F1512` / `#8A958E` |
| Red / bright | `#A93F2C` / `#943523` | `#E07A63` / `#EE9580` |
| Green / bright | `#356B44` / `#2F6B40` | `#9CC79F` / `#B5DBB7` |
| Yellow / bright | `#765710` / `#654A0C` | `#D9C27F` / `#E8D59A` |
| Blue / bright | `#3D5A80` / `#2F4D75` | `#8FB3E0` / `#AECBEF` |
| Magenta / bright | `#8E3FA0` / `#7D3590` | `#C58AD6` / `#D6A6E4` |
| Cyan / bright | `#2A6A66` / `#22605C` | `#86C2BC` / `#A6D7D2` |
| White / bright | `#5F5B53` / `#3A3A33` | `#CFC9BA` / `#F1ECDF` |

On a light page the "bright" colours are darker, not lighter: brightness there means emphasis.

Syntax (`tokenColors`) on paper. The code colours follow Melinoe, a green-led VS Code theme: green
keywords, teal control flow, mint keys and properties (a deeper mint than Melinoe's `#9CE0BB`, which read as white beside cream text), salmon strings, blue types and mauve
comments. Fontaine adds two changes. Variables stay in the cream (or ink) text colour, so the
code still reads as Fontaine. Functions are gold rather than Melinoe's pale yellow, which is too
close to cream. Keys and values must look different: YAML's plain values are strings
(`languagePacks.ts`), as in VS Code, so `name: web` is mint then salmon. Markdown and diff
colours are unchanged, because Live Markdown matches the preview.

| Scope group | Light | Dark |
|---|---|---|
| Keyword, storage, tag, `true`/`null`/`this` | `#2D6B3A` | `#3A9D60` |
| Control flow, import | `#006B80` | `#1ADADA` |
| Function, method | `#7A5A0C` | `#E2C675` |
| Type, class, namespace | `#1F5F92` | `#4FC1FF` |
| Constant, enum member, built-in class | `#1A6E37` | `#3AD970` |
| Property, key, attribute | `#00705A` | `#5FD3A0` |
| String | `#9A4A2C` | `#CE9178` |
| Number | `#4F6B36` | `#B5CEA8` |
| Regexp / escape | `#A8343A` / `#8E3FA0` | `#D16969` / `#D7BA7D` |
| Comment | `#86507F` italic | `#AE77A7` italic |
| Variable, parameter | `#22231F` | `#E1DCCD` |
| Punctuation, operator | `#4A4A42` | `#AEB3A8` |
| Markup heading | `#22231F` bold | `#E1DCCD` bold |
| Markup link | `#3D5A80` underline | `#8FB3E0` underline |

Every code colour reaches 4.5:1 on its paper (`contrast.test.ts`). Some of Fontaine Light's
Markdown and diff colours (quote, inline code, inserted, changed) are below that and still to fix.

All body text pairs must reach 4.5:1 and non-text marks (focus rings, gutter bars, inactive
icons) 3:1. `src/lib/theme/contrast.test.ts` checks every pair the UI draws in both Fontaine
themes and in Dark Modern and Light Modern; Fontaine's themes have no exceptions, and the two
colours VS Code's themes set below the line are listed there and shown as the theme gives them.

### Browser surfaces

Selection uses `editor.selectionBackground`. The caret uses `editorCursor.foreground`. Scrollbars
are 10px thumbs from `scrollbarSlider.*` with no arrows. Focus rings are 1px `--f-focus` inset on
rows and 2px outset on buttons and inputs. Numerals in counts and the status bar are tabular.

## 4. Typography

- **UI:** `"Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif`. Using the system font
  means no download, no memory cost and native rendering on Windows 11.
- **Code and data:** `"Cascadia Code", "Cascadia Mono", Consolas, monospace`. Cascadia ships with
  Windows 11. A bundled Cascadia Mono woff2 (OFL) is used only if the local font is missing. The
  user can change the editor font in settings.
- **Mono outside code** only for data: tree counts and git letters, file-type tags on Acquire
  cards, key hints (`Ctrl+P`).

Scale (chrome stays on two sizes; rank comes from weight and case):

| Use | Size / weight |
|---|---|
| Chrome text, tree, tabs, status | 12px / 400 (tabs active 600, status 600) |
| Labels (brass headings, overlay meta) | 11px / 600, uppercase, tracking 0.12em |
| Wordmark | 11.5px / 700, tracking 0.12em |
| Overlay input | 14px / 400 |
| Code | 13px / 20px line height (compact), 14px / 22px (comfortable) |
| Mono data | 11px |

## 5. Density (a user setting)

Set `data-density="compact"` (default) or `"comfortable"` on `<html>`. These variables are all
that changes:

| Var | Compact | Comfortable |
|---|---|---|
| `--f-row` (tree, results, SCM) | 22px | 26px |
| `--f-tab-h` / `--f-tab-h-active` | 30 / 34px | 32 / 36px |
| `--f-card-h` (Acquire card) | 38px | 44px |
| `--f-status-h` | 26px | 28px |
| `--f-indent` (tree) | 12px | 14px |

The code size is its own setting since 2026-12-14: `--f-code-size` is `editorFontSize` (13px by
default) and `--f-code-lh` follows `editorLineHeight` (0 means 1.54 × the size, rounded, which
gives 20px at 13px). Comfortable density used to raise code to 14 / 22px.

## 6. Components

- **Card tab:** 3px top radius, a 2px gap between tabs, padding 0 16px. Inactive is
  `--f-tab-bg` at `--f-tab-h`. Active is `--f-paper` at `--f-tab-h-active`, weight 600, and joins
  the editor with no line between them. The dirty state is a 7px `--f-signal` dot that turns into
  a close × on hover. The active tab and dirty tabs reserve an 18px close slot (padding 0 8px 0
  16px); clean background tabs keep symmetric padding and float a 14px close × over the right
  padding on hover. A pinned tab shows a pin icon and no close button, and pinned tabs come
  first. Untitled notes are italic. A preview tab (single-click from the explorer) is italic until
  you edit it or double-click.
- **Tree row:** `--f-row` tall with indent guides. Disclosure chevrons are SVG. Name on the left
  and a mono data column on the right (folder file count, or git letter in its git colour). The
  selected row is `--f-select-bg`/`--f-select-fg` and the git letter turns `--f-signal`. Hover is
  `--f-hover-bg`. Ignored and untracked files show at 60% opacity.
- **Label heading:** 11px uppercase, tracking 0.12em, `--f-label`, padding 10px 14px 8px. Actions
  (new file, collapse all) appear as icon buttons at the right on hover or focus.
- **Index card** (Acquire, palette and Inquire results):
  - `--f-card-h`, `--f-paper` ground, `--f-text`, 2px radius, 3px top edge in `--f-card-edge`.
    The selected card gets a `--f-signal` top edge.
  - Left: a mono tag column sized to the longest tag (file type, command category such as `FILE`,
    or line number for Inquire). Hidden when no row has a tag.
  - Then the name, weight 600, with matched letters in `--f-signal` (a literal substring is
    highlighted as one run), followed directly by the path or description in `--f-secondary`.
    Key bindings, when present, sit right-aligned in `--f-secondary` mono.
  - Cards stack with a 3px gap inside an overlay shell: `--f-chrome-2`, 6px radius, 10px padding,
    shadow `0 18px 40px var(--f-shadow)`.
  - Above the cards is a meta line in label style, e.g. `ACQUIRE · 7 OF 50,000 CARDS`. While the
    index is still building it reads `… OF 31,204 CARDS SO FAR`.
- **Overlay input:** `--f-paper` ground, 34px, 3px radius, 1px `--f-focus` border when focused.
  Key hints sit at the right in `--f-secondary`; the placeholder uses `--f-placeholder`.
- **Status cell:** 0 12px padding, weight 600. Right-hand cells have a 1px left rule in
  `--f-status-divider`. Each cell is a button: clicking encoding, EOL, indentation or language
  opens a picker. Provisional items (indexing, fetching) are italic, weight 400, at 75% opacity.
- **Rail badge:** a 15px-tall pill in `--f-badge-bg`/`--f-badge-fg`, 10px weight 700, tabular
  figures.
- **Terminal panel:**
  - Header (30px) on `--f-tabs-ground`: the label `TERMINAL` (label style) at 14px from the left,
    then one card tab per terminal: a 13px terminal icon and the shell's name (or the title the
    shell sets), 12px, padding 0 12px, 3px top radius, a 2px gap. Inactive is `--f-tab-bg` at
    24px; the active tab is `--f-paper` at 27px, weight 600, joining the terminal below with no
    line, as editor tabs join the page. A terminal whose shell has ended shows its name in italic
    at 75%.
  - Actions at the right on hover or focus, as on label headings: New terminal, New terminal
    with shell…, Close terminal, Hide panel.
  - Body: the terminal on its theme background (`terminal.background`, else paper), padding
    6px 4px 2px 14px, the editor's code font and size, a bar caret that blinks only while focused.
  - A 1px `--f-chrome-edge` rule separates it from the editor. The resize strip is a focusable
    separator like the sidebar's; focused, it shows as a 2px `--f-focus` line.
- **Buttons** (dialogs, source control):
  - Primary: `--f-status-bg` fill (brass), `--f-status-fg` text, 3px radius, 26px tall.
  - Secondary: transparent with a 1px `--f-chrome-edge` border.
  - Danger: the confirmation states the consequence and the button is labelled with the verb
    ("Discard 3 files").
- **Text inputs** (Inquire query, commit message) use the overlay input style. Toggles (regex,
  case, whole word) are 22px icon buttons inside the input. The on state is the inactive-tab card
  (`--f-tab-bg` with `--f-text`), not card stock (`--f-select-bg` matches light paper and would
  vanish) and never blue (blue is focus only).
- **Settings editor** (Ctrl+, or the rail's Settings icon; "Open Settings (JSON)" opens the file).
  A tab on `--f-paper`: an 18px "Settings" title, a search box (every word, any order, over
  titles, help and keywords) and an **Edit settings.json** button. On the left is a 168px list of
  groups, and on the right the settings in a 760px column under brass group headings. Each has
  "Group: **Title**", one sentence of help in `--f-secondary`, and a control (checkbox, select,
  number with unit, or text, mono for font lists). A changed setting carries a 2px `--f-signal`
  edge and a Reset link. Changes save to settings.json at once; themes apply immediately. The list
  is `src/lib/settingsUi.ts`, and a test fails if a setting is missing from it.
  Behaviour worth knowing:
  - *Auto save* (off by default) never saves untitled notes, read-only files or files changed on disk. It
    skips trimming and the final newline, which would remove a space the user has just typed.
  - *Follow .gitignore* (on) and *Files to Hide* (patterns as in .gitignore, comma-separated) are sent
    to the backend's shared walker, so the Explorer, Acquire and Inquire agree. Changing either
    reopens the folder and keeps open folders open. Hidden entries are gone; ignored ones show dimmed.
  - *Mouse Wheel Zoom* (off) zooms the whole window like Ctrl+=.
  - *Confirm Delete* (on) asks before the Explorer deletes.
  - *Auto Close Brackets* (on) and *Scrollback* (5000 lines) apply to open editors and terminals as well.
- **Markdown views** (M5). A Markdown file shows as Text, Live, Split or Preview; the status bar
  names the view and opens a picker, and Ctrl+Shift+V cycles through them. The last view is
  remembered per file; `markdownDefaultView` (default Text) decides the first.
  - *Live and Preview read as one page:* the UI face at code size + 2px, line height 1.65, a column of at
    most 96rem centred on `--f-paper` with 32px side padding, no gutter (`--f-md-measure`). It was
    46rem (about 80 characters), changed 2026-12-11 at the owner's request for less side margin.
    "Toggle Markdown Full Width" (setting `markdownFullWidth`) removes the cap. Live always wraps
    prose to the column (whatever `wordWrap` says) and, like the preview, joins a paragraph's
    hard-wrapped source lines, except next to the cursor's line and at hard breaks. List items hang
    from a 1.6em-per-level marker slot (0.4em for tasks), as in the preview. Fences fold away
    unless the cursor is on them. Code blocks the cursor isn't in are drawn as the preview's
    `<pre>`: fences hidden, highlighted, and a line wider than the column scrolls inside the
    block, never the page. Clicking puts the cursor on the clicked character and shows the
    block's source, whose long lines wrap (anywhere, for a URL) while it's being edited. Blocks
    inside a list or quote stay as shaded lines. Tables keep their line breaks. Headings step 1.75 / 1.4 / 1.18 / 1.05em at
    weight 650; h1 and h2 in the preview carry a 1px `--f-md-rule` underline. Code (inline and
    blocks) is Cascadia on `--f-md-code-bg` with a 3–4px radius. Links are `--f-link`,
    underlined 1px. Bullets and list numbers are `--f-signal`, the one brass touch in the page;
    checkboxes take `accent-color: --f-signal`. Quotes are `--f-secondary` text with a 3px
    `--f-md-quote` bar (typographic convention, not a card accent). Tables use 1px
    `--f-md-rule` hairlines and a `--f-md-code-bg` header row.
  - *Live:* the lines the cursor or selection touch show their raw Markdown in place, so editing
    never jumps into a different mode. Tables draw as tables until the cursor enters them.
  - *Split:* 50/50 with a 1px `--f-chrome-edge` rule; the panes scroll together. Double-clicking
    the preview puts the cursor on that source line.
  - Remote images are never fetched (the CSP allows only the app and local files); they show
    their alt text in `--f-secondary` italic, as do missing local images.
- **HTML preview** (M5b). An HTML file offers Text, Split and Preview. The preview is the page
  as a browser would show it with scripts off, not a Fontaine page: white, black text, the
  browser's default serif and 8px margin, then the page's own and linked styles. So it's the one
  place where the theme stops, the way a document view should. Split shares the Markdown rule and
  scroll link. "Open Live Preview Window" is a plain OS window titled `<file> · Live preview`,
  scripts on, reloading on save.
- **PDF viewer** (M5b). A read-only tab. A 32px toolbar in `--f-chrome-2` with a 1px
  `--f-chrome-edge` rule below: "Page [n] of N" on the left (the field takes a number and jumps),
  then zoom −, the percentage in `--f-chrome-dim` tabular figures, zoom +, and "Fit width" on the
  right, filled with `--f-tab-bg` while it's on. Pages are white sheets on `--f-paper`, 14px
  apart, with a 1px-3px `--f-shadow` lift: the paper metaphor, with no frame or border. Text is
  selectable through an invisible text layer; selection is a translucent blue so it reads on any
  page colour. The status bar shows none of its file cells for a PDF: position, encoding and
  language mean nothing there, and the page count lives in the toolbar.
- **Source control panel** (M6). Under the `SOURCE CONTROL` label (refresh and a ⋯ menu of the
  Git commands at the right):
  - *Commit block:* the branch as a quiet button (branch icon, name, then ↓n ↑n in tabular
    figures when behind or ahead) that opens the branch picker; the message in the text-input
    style, three lines, placeholder `Message (Ctrl+Enter to commit)` (no branch name: it's right
    above, and the longer text wrapped); then the primary brass button `✓ Commit` (`Commit 3 staged` once something is staged, `Amend last commit`
    while amending) beside an `Amend` checkbox, which fills in the last message. Committing with
    nothing staged asks first ("Nothing is staged. Stage all changes and commit them?").
  - *Sections* use the label heading with a count on the right in the data column: Merge
    conflicts, Staged changes, Changes, Stashes. Rows are tree rows: the name, then the folder in
    `--f-secondary`, then the git letter in its colour. Hover or focus shows icon actions (open,
    discard, stage or unstage) over the letter. Clicking a row opens its diff.
  - Remote work (fetch, pull, push) shows as one row under the commit block, "Pushing · Writing
    objects 42%", with a cancel × and a 2px progress line beneath (sliding when git gives no
    percentage); the same text sits in the status bar, where clicking it cancels.
  - *Not a repository:* "No folder open." with Open folder…, or "No repository. <folder> isn't in a
    git repository." with Initialise repository. Never an empty panel.
- **Gutter marks and peek** (M6). A 5px gutter right of the line numbers: a 3px bar per changed
  line (modified `--f-git-mod`, added `--f-git-add`) or a small `--f-git-del` wedge where lines
  went. Marks compare with the staged version, so staging a hunk clears its mark. Clicking a mark
  opens the peek under the change: a strip tinted 7% toward `--f-git-del` on `--f-paper`,
  hairlines above and below, a 12px UI-face bar ("Staged version", then Revert, Stage and ×
  buttons in the secondary style, next to the label so they never scroll out of view), and the
  old lines in mono `--f-secondary`. Escape closes it. Revert is an ordinary undoable edit.
- **Diff view** (M6). A virtual tab titled `<file> (Working tree)` or `(Staged)`, italic like
  other non-file tabs, never saved in the session. A 32px toolbar in `--f-chrome-2`: the sides
  (`Staged → Working tree`), `Change 2 of 4` in tabular figures, previous and next (F5 and
  Alt+F5 as well), `Stage this change` or `Unstage this change`, then at the right `Stage file`,
  open the file, and the side-by-side and inline layout toggles (the current one filled with
  `--f-tab-bg`). Both layouts are read-only, collapse unchanged runs to a `⁝ 6 unchanged lines ⁝`
  band (`--f-md-code-bg`, a shade of the paper, in `--f-secondary`), and colour from the git tokens so every theme agrees with the gutter: removed lines 10%
  `--f-git-del` over the ground, added 10% `--f-git-add`, and the changed characters inside a
  line 28% of the same.
  Side by side keeps both line-number columns; inline shows removed lines without numbers above
  their replacement.
- **Inquire file rows** carry their match count in the same mono data column as tree rows
  (`--f-chrome-dim`, tabular), not a badge: brass pills belong to the rail.

## 7. State language

| State | How it reads |
|---|---|
| Where you are | `--f-signal`: rail edge, selected card edge, selected-row git letter. The active tab is shown by fill, raise and weight |
| Keyboard focus | `--f-focus` ring, never removed |
| Dirty | A 7px signal dot in the tab's close slot (the close × replaces it on hover) and in the Open editors row; the name doesn't change. The title bar shows a 6px CSS dot before the file name |
| Provisional (indexing, partial results, fetching, untitled) | Italic and lower emphasis, with counts saying "so far" |
| Git | Explorer letter plus colour (folders take the colour of the strongest change inside). The gutter shows a 3px bar (modified brass, added green) or a deleted wedge. The rail badge counts changed files |
| Error | Inline message in the view with the problem and the recovery. Toasts are only for background jobs (push failed: "Authentication failed for origin. Check your credential helper, then retry.") |
| Empty | One line of plain direction plus the shortcut, e.g. "No folder open. Open folder (Ctrl+K Ctrl+O) or Acquire a recent one (Ctrl+R)." |
| Large file mode | Status cell `Large file: highlighting off` |
| Binary refused | Editor area message naming the file and the reason, with "Open anyway as text" (read-only) |

## 8. Iconography

- **Library: [Lucide](https://lucide.dev)** (ISC licence). Individual SVGs are imported at build
  time, so there's no icon font. Settings: 24px grid shown at 18–21px, stroke 1.6, round caps and
  joins, `currentColor`.
- **Custom icons** (same grid and stroke): **source control**, a squarer branch with nodes at
  (8,6), (8,18) and (16,8), approved in round 3; and **Sessions**, two stacked cards.
- **File types in the explorer** (`src/lib/ui/fileIcons.ts`): a Lucide file shape per kind (code,
  braces for data, text for docs, cog for tool configs, lock, image, terminal, archive, package
  for package.json and Cargo.toml, the branch for git files; folder or open folder), 15px at
  stroke 1.7, after the chevron. Colour is a hue family (code blue, markup orange, style violet,
  data amber, docs sage, config slate, images rose, shell green, archives tan) mixed 72% with
  `--f-side-fg` in OKLCH, so it reads on light and dark sidebars; folders use `--f-label`. On the
  selected row the icon takes the row's text colour.
- No unicode glyphs or emoji as icons (chevrons, branch symbols, pins and arrows are all SVG). The
  `↑2 ↓0` ahead/behind arrows are SVG too.

## 9. Motion

Motion is minimal and only marks state changes. Nothing waits on an animation.

- **The one authored moment:** Acquire and the palette drop open with 6px of travel and an
  opacity change from 0.6 to 1 over 110ms, `cubic-bezier(.16,1,.3,1)`. They close instantly.
- Sidebar collapse, tab open and tab close are instant. Hover and selection change instantly.
- The provisional indexing count updates in place. There are no spinners; a progress figure in
  text is used instead.
- `prefers-reduced-motion: reduce` removes the drop travel, so overlays appear instantly.

## 10. Accessibility

- Everything works from the keyboard: the rail, tree, tabs, cards and status cells are all
  focusable with roving tabindex inside each group. F6 cycles between regions.
- ARIA: the tree uses `role=tree`, tabs use `role=tablist`, overlays use `role=dialog` with
  `aria-activedescendant` on a listbox, and status cells are buttons with full labels ("Encoding:
  UTF-8. Change encoding").
- Contrast checks run against all shipped themes in M7. In high-contrast themes the
  `contrastBorder` and `contrastActiveBorder` keys are honoured.

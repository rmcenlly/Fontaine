# Fontaine: build brief

You are building **Fontaine**, a fast, lightweight, good-looking desktop text editor for Windows 11
(cross-platform is a bonus, not a requirement). Read this whole brief before writing any code.

## Why it exists

VS Code takes too long to launch, and longer still before you can search a workspace. The search
engine isn't the problem (VS Code uses ripgrep); the window, extension host and workspace loading
are. Fontaine should open near-instantly and be ready to search the moment it opens, while keeping
the parts of VS Code worth keeping: tabs, workspaces, VS Code themes, Markdown views and git.

The name combines a fountain pen and a font. Inside the app, the search panel is called
**Inquire** and the quick file opener is called **Acquire**. Use those names in the UI.

## Design: use the impeccable skill

**Use the `impeccable` skill for all UI and visual design work.** Invoke it before writing any UI
code, so the design direction (layout, typography, colour, motion, iconography) is settled first and
recorded in a `DESIGN.md`. Use it again to critique and polish each milestone's UI before calling
the milestone done.

Design goals:
- Calm, refined and fast-feeling. It should look deliberately designed, not like a VS Code clone
  with the serial numbers filed off.
- Keyboard-first. Support the common VS Code shortcuts (Ctrl+P, Ctrl+Shift+F, Ctrl+Tab, Ctrl+W,
  Ctrl+S, Ctrl+B, Ctrl+`\`, Ctrl+Shift+P command palette and so on) so muscle memory carries over.
- The active VS Code theme drives the whole UI, not just the editor, so every component must read
  its colours from theme-driven CSS variables.

## Technology

Verify current stable versions yourself; don't trust version numbers from memory.

- **Shell:** Tauri 2 (Rust backend, WebView2 on Windows).
- **Frontend:** TypeScript + Vite with a small, fast framework (Svelte 5 or SolidJS; pick one and
  say why). No heavyweight UI kits.
- **Editor:** CodeMirror 6. Not Monaco; it's too heavy for the memory budget.
- **Rust crates (suggested):** `ignore` + `grep-searcher`/`grep-regex` (ripgrep's own crates) for
  Inquire; `nucleo` or similar for Acquire fuzzy matching; `notify` for file watching; `comrak` for
  Markdown rendering; `gix` or `git2` for git status/diff; `encoding_rs` for encodings.
- **Git writes and network:** run the system `git` CLI for commit, push, pull, fetch and stash so
  the user's existing credential helpers, SSH keys and hooks work unchanged.

Architecture rules:
- Rust does all file system, search, git and parsing work. The webview only renders.
- Stream large results (search hits, file tree entries, git status) to the UI incrementally, and
  make every long-running operation cancellable.
- Lazy-load everything not needed for first paint: language packages, the Markdown live editor,
  the diff view, the git panel, the theme importer.
- Virtualise long lists (file tree, search results, tab overflow).
- Keep Tauri capabilities and permissions minimal and set a strict CSP. Sanitise HTML in the
  Markdown preview.

## Performance budgets (these are requirements)

Measure on Windows 11 with a release build. Memory means the total across *all* Fontaine processes,
including the WebView2 browser, renderer and GPU processes.

| Metric | Budget |
|---|---|
| Cold start to an interactive window | < 500 ms |
| Idle memory, empty window | < 120 MB |
| Memory with a 50,000-file workspace and 10 open tabs | < 250 MB |
| Open a 10 MB text file | < 300 ms to first paint, editing stays smooth |
| First Inquire results in a 50,000-file repo | < 150 ms |
| Acquire (quick open) results per keystroke | < 16 ms |
| Installer size | < 10 MB |

Build a small benchmark script (e.g. `scripts/bench`) that measures these, run it at the end of
every milestone, and report the numbers. If a feature blows a budget, fix it or flag it; don't
quietly accept the regression. Investigate WebView2 tuning (browser arguments, process model) if
idle memory is over budget.

## Features

### 1. Tabs and files
- Open, create, save, save as, close, reorder (drag) and pin tabs. Mark unsaved tabs ("dirty").
- Untitled notes that persist across restarts without being saved to disk.
- Detect and preserve encoding (UTF-8 with or without BOM, UTF-16, common legacy encodings) and
  line endings (LF/CRLF). Show both in the status bar and allow changing them.
- Detect binary files and refuse to open them as text, with a clear message.
- Reload files changed on disk; warn when a dirty tab's file changes underneath it.
- Restore open tabs, scroll positions and cursor positions on restart.

### 2. Sessions
- A session is a named group of open files and notes (plus the workspace folder, if any) that can
  be saved, switched, renamed and deleted.
- Switching sessions swaps the tab set instantly. Store sessions as JSON in the app data folder.

### 3. Workspaces
- Open a folder as a workspace with a file explorer tree that respects `.gitignore`, updates live
  via file watching, and supports create, rename, delete and move.
- Remember recently opened workspaces.

### 4. Inquire (search) and Acquire (quick open)
- **Inquire** (Ctrl+Shift+F): workspace text search with regex, case and whole-word toggles,
  include/exclude globs and replace-across-files with a preview. Results stream in as they're found.
- **Acquire** (Ctrl+P): fuzzy file finder across the workspace, ready the moment a workspace opens
  (index in the background, never block typing).
- Ctrl+F / Ctrl+H in-file find and replace via CodeMirror.

### 5. VS Code themes
- Import VS Code colour theme JSON files. The format is JSONC (comments and trailing commas), and
  themes can `include` other theme files; handle both.
- Map the theme's `colors` (workbench colours) to CSS variables that drive the whole UI.
- Map `tokenColors` (TextMate scopes) onto CodeMirror/Lezer highlight tags. Exact parity isn't
  possible; aim for close, and document the mapping. Support `semanticTokenColors` where it maps
  cleanly.
- Ship VS Code's default Dark Modern and Light Modern themes (MIT licensed) and a polished
  Fontaine theme of your own. Follow the OS light/dark setting by default.

### 6. File types
- Open any text file. Detect the language by extension, filename (e.g. `Dockerfile`, `.gitignore`)
  and shebang line.
- Syntax highlighting for at least the languages VS Code supports out of the box that CodeMirror
  has packages for (JS/TS/JSX/TSX, JSON/JSONC, HTML, CSS/SCSS/Less, Markdown, Python, Rust, Go,
  Java, C/C++, C#, PHP, Ruby, SQL, YAML, TOML, XML, shell/PowerShell, Dockerfile, INI, diff and so
  on). Load each language package only when a file needs it.
- Large files (tens of MB+) must degrade gracefully, e.g. by turning off highlighting above a size
  threshold, rather than freezing.

### 7. Markdown: three views per Markdown tab
- **Text editor:** plain CodeMirror source editing.
- **Preview:** rendered with `comrak` (GitHub-Flavoured Markdown: tables, task lists, footnotes,
  strikethrough), with highlighted code blocks, themed by the active theme, and an optional
  side-by-side split with synchronised scrolling.
- **Markdown editor:** an Obsidian-style live-preview editor built on CodeMirror (formatting renders
  inline and the raw syntax appears on the line being edited). **It must never rewrite the user's
  Markdown** (no swapping `*` for `-`, no table reflowing). Saving a file that wasn't edited must
  produce byte-identical output; add a test for this.
- Switch views with a toolbar toggle and a keyboard shortcut. Remember the last view per file.

### 8. Git
- Detect repositories, show the current branch and ahead/behind counts in the status bar, and show
  file status (modified, added, untracked, conflicted) in the explorer.
- Gutter markers for changed lines, with a hover or inline peek at the original text.
- Side-by-side and inline diff views (`@codemirror/merge`) for working tree vs index vs HEAD.
- Source control panel: stage and unstage files and individual hunks, discard changes (with
  confirmation), write a commit message, commit, amend.
- Push, pull and fetch with visible progress and readable errors (including auth failures).
- Stash: list, create (with message, optionally including untracked files), apply, pop, drop and
  view a stash's diff.
- Switch and create branches.

## Out of scope (for now)

Extensions/plugins, language servers/IntelliSense, a debugger and remote development. Design the
code so language servers could be added later without a rewrite, but don't build them.

*Changed 2026-12-11, at the owner's request:* an integrated terminal (Ctrl+J) moved into scope
after M7. See PLAN.md, Terminal row.

## How to work

1. **Plan first.** Before scaffolding, write `PLAN.md` with the architecture, folder layout, the
   framework choice and why, the milestone breakdown below and the main technical risks (theme
   mapping, the Markdown live editor, WebView2 memory). Show me the plan and wait for my go-ahead.
2. **Design next.** Run the impeccable skill to set the design direction and produce `DESIGN.md`
   before any UI code.
3. **Build in milestones.** At the end of each, show the app running, report the benchmark numbers
   against the budgets, and list anything deferred.
   - M1: Shell, tabs, open/save, encoding and line endings, Fontaine theme, startup budget met.
   - M2: Workspaces, explorer, file watching, Acquire, Inquire.
   - M3: VS Code theme import and mapping, language detection, lazy-loaded languages.
   - M4: Sessions and untitled-note persistence.
   - M5: Markdown preview and live-preview editor.
   - M6: Git (status, gutter, diff, stage/commit, push/pull, stash, branches).
   - M7: Polish pass with the impeccable skill, accessibility check, installer and final
     benchmarks.
4. **Test.** Rust unit tests for search, encoding, git parsing and theme conversion; frontend unit
   tests for theme mapping and Markdown round-tripping; at least one end-to-end smoke test of the
   built app.
5. **Git.** Initialise a repository in this folder. Don't commit or push unless I ask, and treat
   each request as covering that one commit only.

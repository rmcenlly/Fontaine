# Fontaine: plan

Status: **approved 2026-12-10** (all defaults in section 9 accepted). Next: run the
`impeccable` skill to produce `DESIGN.md`, then start M1.

## 1. Versions (checked 2026-12-10, not from memory)

| Piece | Version | Notes |
|---|---|---|
| Rust toolchain (installed) | 1.100.1 stable, MSVC | |
| Node / npm (installed) | 24.18.1 / 11.19.0 | |
| WebView2 runtime (installed) | 158.0.4370.61 | Evergreen, ships with Windows 11 |
| `tauri` / `@tauri-apps/cli` / `@tauri-apps/api` | 2.13.0 | |
| `svelte` | 5.60.2 | |
| `@sveltejs/vite-plugin-svelte` | 7.3.3 | |
| `vite` | 8.4.2 | |
| `typescript` | **6.0.3 (pinned)** | 7.0.2 is latest, but `svelte-check` 4.7.9 only accepts TS ^5 or ^6 |
| `vitest` | 5.1.2 | |
| `@codemirror/view` / `state` / `merge` / `lang-markdown` | 6.44.2 / 6.7.6 / 6.13.0 / 6.5.3 | |
| `@lezer/markdown` | 1.8.3 | |
| `ignore` / `grep-searcher` / `grep-regex` | 0.4.35 / 0.1.18 / 0.1.15 | ripgrep's crates |
| `nucleo` | 0.5.0 | |
| `notify` / `notify-debouncer-full` | 9.0.0 / 0.8.0 | |
| `comrak` | 1.4.0 | |
| `ammonia` | 4.2.6 | HTML sanitiser for the preview |
| `encoding_rs` / `chardetng` | 0.8.44 / 1.0.0 | |
| `jsonc-parser` | 0.34.2 | VS Code theme JSONC |
| `tokio` | 1.54.1 | |

I'll re-check versions when scaffolding and lock them with `Cargo.lock` and `package-lock.json`.

## 2. Framework choice: Svelte 5

**Svelte 5**, not SolidJS:

- **No runtime to speak of.** Svelte compiles components to direct DOM updates. The startup bundle
  is mostly CodeMirror and our own code, which keeps the < 500 ms cold-start budget achievable.
- **Fine-grained reactivity.** Runes (`$state`, `$derived`, `$effect`) update only the DOM nodes
  that changed, like Solid's signals. This is what keeps per-keystroke updates (Acquire, status bar,
  tab dirty markers) cheap.
- **Mature and stable.** Svelte 5 has been stable for two years. Solid 2.0 is a recent major
  release (2.0.5) and its ecosystem is still catching up.
- **Scoped CSS** matches the "every colour from a theme CSS variable" rule. Components carry their
  own styles and only reference `var(--…)`.

No SvelteKit (we don't need a router or SSR), and no UI kit. The few primitives we need (virtual
list, split pane, menu, toggle, icon) are small and written in-house.

## 3. Architecture

```
┌──────────────────────── WebView2 (renders only) ────────────────────────┐
│ Svelte 5 UI ─ command registry ─ keybindings ─ CodeMirror 6 editors     │
│ theme → CSS variables + HighlightStyle          lazy chunks (langs, md,  │
│                                                  merge, scm, importer)   │
└───────────────▲──────────────────────────────────────┬──────────────────┘
                │ events / Channel<T> streams          │ invoke(cmd, args)
┌───────────────┴──────────────── Rust core ───────────▼──────────────────┐
│ ipc layer (thin #[tauri::command] wrappers, typed DTOs)                 │
│ jobs: id → CancellationToken registry, every long op is cancellable      │
│ fs: read/write, encoding + EOL detection, binary sniffing, atomic save   │
│ watch: notify + debouncer → change events                                │
│ workspace: parallel walk (ignore) → tree + file index                    │
│ acquire: nucleo matcher over the index                                   │
│ inquire: ignore::WalkParallel + grep-searcher, replace engine            │
│ themes: JSONC parse, `include` resolution, normalisation, cache          │
│ markdown: comrak (GFM, sourcepos) + ammonia                              │
│ git: git CLI runner, porcelain v2 parser, cat-file --batch, hunk patches │
│ state: app state, sessions, untitled notes (JSON in app data)            │
└──────────────────────────────────────────────────────────────────────────┘
```

### Key decisions

- **IPC.** Plain commands for request/response. Tauri 2 `Channel<T>` for streams (search hits,
  tree entries, git status, push/pull progress). Rust batches stream items about every 16 ms or
  every N items, so the UI gets few large messages, not many small ones. File contents go over the
  raw IPC path (`tauri::ipc::Response` with bytes, then `TextDecoder`), not JSON, so a 10 MB file
  is not JSON-escaped.
- **Cancellation.** Every long job takes a `jobId`. Starting a new Inquire query or typing in
  Acquire cancels the previous job. Workers check the token between files.
- **Encoding.** Look for a BOM first, then a UTF-8 validity check, then `chardetng` for legacy
  encodings. UTF-16 without a BOM is detected by a NUL-byte pattern heuristic. A file is binary if
  it has NUL bytes in the first 8 KB that UTF-16 doesn't explain. Rust decodes to UTF-8 for the
  editor and re-encodes on save with the original encoding, BOM and line ending.
- **Line endings and byte fidelity.** CodeMirror normalises line breaks inside the document, so
  each tab remembers its detected EOL and sets `EditorState.lineSeparator`. Each tab also keeps a
  hash of the text it loaded. Saving a tab that hasn't changed since load writes the original bytes
  back unchanged. Files with mixed line endings get a status-bar warning, and are only normalised
  if the user edits them and confirms.
- **Acquire.** The workspace walker fills a path index in the background as soon as a folder
  opens. Each keystroke sends the query to Rust, and nucleo returns the top 50 with match
  positions for highlighting. Partial results show while indexing is still running. The UI never
  waits on the index.
- **Inquire.** `ignore::WalkParallel` (respecting `.gitignore` and the include/exclude globs) feeds
  `grep-searcher` with a `grep-regex` matcher; options cover regex, case and whole word. Hits
  stream into a virtualised result list. Replace builds a per-file preview in Rust, the user picks
  which files or matches to apply, and Rust writes them preserving each file's encoding and EOL.
  *Changed in M7:* once the index walk finishes, files up to 256 KB are read into an in-memory
  content cache (64 MB cap, `src-tauri/src/workspace/cache.rs`), and Inquire searches those bytes
  instead of opening each file. Opening a small file on Windows costs about 40 µs however many
  threads share the work (antivirus filters sit on every open), so 50k files take ~2 s from disk
  and a rare match thousands of files in can't arrive inside 150 ms. The watcher invalidates
  entries as events arrive (not after its 75 ms coalescing), a watcher error or overflow clears the
  cache, and a read that overlaps an invalidation is never stored. UTF-16 files stay on disk (only
  the reader path transcodes) and UTF-8 BOMs are stripped, so cached results equal disk results.
  The fill uses two threads at background CPU and I/O priority, so typing isn't starved while it
  runs; a search that reaches an unfilled file reads and stores it itself.
- **Themes.** Rust handles loading: JSONC parsing, recursive `include` resolution with cycle
  detection, and normalisation to `{type, colors, tokenColors, semanticTokenColors}`. TypeScript
  handles mapping: workbench `colors` become CSS variables, with VS Code's default fallbacks per
  theme type for missing keys, and `tokenColors` become a CodeMirror `HighlightStyle`. The resolved
  CSS for the active theme is cached on disk and injected with Tauri's `initialization_script`
  before first paint, so there is no flash of the wrong theme and no work at startup.
  *Changed in M3:* no CSS cache. The window stays hidden until first paint, Fontaine's own themes
  ship in the JS bundle (no IPC), and a bundled or imported theme costs one IPC round trip
  (~1–3 ms) before the first frame. That is cheaper than keeping a cache in step with
  `colors.json` and theme edits, and startup stayed within budget. Details in
  `docs/theme-mapping.md`.
- **Markdown preview.** comrak renders GFM with `sourcepos` (for synced scrolling) and ammonia
  sanitises the HTML. Code blocks are highlighted in the webview with the same lazily loaded Lezer
  parsers and theme `HighlightStyle` the editor uses. Code blocks then match the editor's colours,
  and we avoid bundling `syntect` and its syntax set, which would cost several MB of the installer
  budget. The preview renders into a shadow root, not an iframe, so it doesn't start another
  renderer process.
- **Git: CLI only, no `gix` or `git2`.** This is a deliberate change from the brief's suggestion.
  Reads use `git status --porcelain=v2 -z --branch` (parsed in Rust, unit-tested) and a long-lived
  `git cat-file --batch` process for HEAD and index blobs (the gutter and diff base). Writes use
  plain git commands. Hunk staging writes the new index text directly (`git hash-object -w
  --no-filters --stdin`, then `git update-index --cacheinfo` with the file's existing mode). This
  replaces the planned `git apply --cached` with a generated patch, because a patch can fail on
  whitespace and context, while the composed text can't. Reasons for the CLI:
  - Behaviour matches the user's git exactly: fsmonitor, sparse checkout, hooks, credential
    helpers and `safe.directory`.
  - The installer stays small. gix or libgit2 would add MBs.
  - The brief already requires the CLI for writes.

  At startup we read `.git/HEAD` directly to show the branch without spawning a process. Spawns use
  `CREATE_NO_WINDOW` and `GIT_TERMINAL_PROMPT=0`, so nothing flashes a console or hangs on a
  prompt. Credential Manager can still show its own GUI. If spawn latency proves too slow, `gix`
  for status is the fallback.
- **Persistence.** Everything lives in the app data folder: `state.json` (open tabs, cursors,
  scroll, layout, recent workspaces), `sessions/<id>.json`, and `notes/<id>.txt` for untitled
  notes. Writes are atomic (temp file then rename) and debounced. Dirty tabs of real files also get
  a backup ("hot exit"), so unsaved edits survive a restart. See question 3.
- **Commands and keybindings.** One registry of `{id, title, keybinding, when, run}` drives the
  shortcuts, the command palette (Ctrl+Shift+P) and menus. The default keymap follows VS Code.
- **Lazy loading.** The startup chunk holds the shell, tabs, the CodeMirror core, plain-text mode
  and the theme runtime. Dynamic imports load each language package (from detection by extension,
  filename or shebang), the Markdown live editor, the preview, `@codemirror/merge`, the SCM panel,
  Inquire's replace UI and the theme importer.
- **Large files.** At or above 2 MB, or with very long lines, highlighting, bracket matching and
  word wrap turn off and a status-bar badge says so. At or above 50 MB, the file opens read-only
  with a prompt.
- **Room for later.** Rust gets a generic `process` service (spawn, stream stdio, kill) that a
  terminal or language server could reuse. On the editor side, CodeMirror compartments leave slots
  for completion, diagnostics and hover. Neither is built now.
- **Security.** Capabilities are limited to our own commands plus the dialog, window and OS-theme
  plugins. There is no generic `fs` or `shell` plugin: Rust does all file access through our
  commands. The CSP is `default-src 'self'` with no `unsafe-eval`. `style-src` allows inline styles
  only because CodeMirror needs them.

## 4. Folder layout

```
Fontaine/
├─ BUILD_BRIEF.md  PLAN.md  DESIGN.md  README.md
├─ package.json  vite.config.ts  tsconfig.json  index.html
├─ src/                          # frontend (renders only)
│  ├─ main.ts  App.svelte
│  ├─ lib/
│  │  ├─ ipc/                    # typed invoke/Channel wrappers, DTO types
│  │  ├─ commands/               # registry, keymap, palette
│  │  ├─ ui/                     # VirtualList, SplitPane, Menu, Icon, Toggle…
│  │  ├─ tabs/  statusbar/  workspace/  acquire/  inquire/  sessions/
│  │  ├─ editor/
│  │  │  ├─ setup.ts  large-file.ts
│  │  │  ├─ languages/           # detection + lazy registry
│  │  │  ├─ markdown/            # live-preview editor, preview view, scroll sync
│  │  │  └─ git/                 # gutter, peek, merge views
│  │  ├─ scm/                    # source control panel (lazy)
│  │  └─ theme/                  # CSS var mapping, scope→tag mapping, runtime
│  └─ styles/                    # tokens.css, base.css
├─ src-tauri/
│  ├─ Cargo.toml  tauri.conf.json  capabilities/default.json
│  ├─ themes/                    # Dark Modern, Light Modern (MIT, with licence), Fontaine
│  └─ src/
│     ├─ main.rs  lib.rs  jobs.rs
│     ├─ ipc/  fs/  watch/  workspace/  acquire/  inquire/
│     ├─ themes/  markdown/  git/  state/  process/
├─ tests/
│  ├─ fixtures/                  # encodings, EOLs, markdown round-trip, themes
│  └─ e2e/                       # WebdriverIO + tauri-driver smoke test
└─ scripts/
   └─ bench/                     # bench.ps1, workspace generator, results/*.json
```

## 5. Benchmarking (`scripts/bench/bench.ps1`)

The script runs against the release build and writes a JSON result plus a table that compares each
number with its budget:

- **Cold start.** Launch with `--bench startup`. The app records the moment the UI can take input
  (first paint done and the editor focused) and writes a timestamp. We report the median of 10
  runs, measured from process creation.
  **Re-baselined after M1 (approved 2026-12-10):** on the reference laptop (i7-1360P with
  CrowdStrike Falcon and Defender for Endpoint), WebView2 takes ~700 ms to create its environment
  and processes before any Fontaine code runs, so the total is ~950 ms. No browser flag moved it.
  The pass/fail budget is now **Fontaine's share < 250 ms**: webview navigation start to
  interactive (Rust setup, JS parse, settings, theme, mount, first paint). The total is still
  reported every run against the ~950 ms baseline so regressions in either part show up.
- **Memory.** The sum of the private working set (Task Manager's "Memory" column) across
  `fontaine.exe` and all of its `msedgewebview2.exe` descendants, found by walking the process
  tree. Measured idle (empty window, after 10 s settle) and with a workspace (50k files, 10 tabs).
- **Synthetic workspace.** A deterministic generator creates 50,000 files of mixed types in a temp
  folder, with a `.gitignore` and a git repo, plus a 10 MB text file.
- **10 MB open, first Inquire results, and Acquire per keystroke.** These run as in-app scenarios
  (`--bench open-large`, `--bench inquire`, `--bench acquire`). They time the full round trip,
  including IPC and render, using `performance.now()`. Acquire reports the p50, p95 and max of a
  scripted typing sequence.
- **Installer size.** The size of the NSIS `.exe`. It uses the WebView2 *download bootstrapper*,
  not the embedded runtime, because Windows 11 already has WebView2. Release profile: `opt-level =
  "s"`, `lto = "fat"`, `codegen-units = 1`, `panic = "abort"`, `strip = true`.

The bench runs at the end of every milestone, and I'll report the numbers next to the budgets.

## 6. Milestones

Before M1: **design.** I'll run `impeccable` to produce `DESIGN.md` (layout, type, colour, motion,
icons, the Fontaine theme) before writing any UI code.

| # | Scope | Done when |
|---|---|---|
| **M1** | Tauri + Svelte scaffold, strict CSP and capabilities, window shown only after first paint. Tabs (open, new, save, save as, close, drag reorder, pin, dirty). Encoding and EOL detection, preservation, and changing them from the status bar. Binary refusal. Reload on external change and dirty-conflict warning (single-file watch). Restore tabs, cursor and scroll. Command registry, palette and core shortcuts. Fontaine theme through CSS variables. Bench script v1 | Cold start < 500 ms and idle memory measured. **First task of M1 is a spike: an empty Tauri window's memory, to learn the WebView2 floor early** |
| **M2** | Open folder, virtualised explorer (create, rename, delete, move), live watching, recent workspaces. Acquire with background index. Inquire with streaming, toggles, globs, and replace with preview | 50k-file budgets met (Inquire < 150 ms, Acquire < 16 ms, memory < 250 MB) |
| **Icon** | App icon, between M2 and M3: a few directions to choose from, then the chosen mark as a full Windows set (`.ico` 16–256 px, taskbar, tray, installer, Store tiles) generated with `tauri icon`, checked at 16 and 24 px against light and dark taskbars | The icon shows in the taskbar and tray of a dev build, so it can be judged in place |
| **M3** | Theme importer (JSONC, includes), workbench colours to CSS variables, tokenColors and semanticTokenColors to highlight tags, documented mapping. Bundled Dark Modern and Light Modern. Follow OS light/dark. Language detection (extension, filename, shebang) and lazy language packages. Large-file degradation. *Added:* Import and Remove Color Theme commands, Change Language Mode (Ctrl+K M, status bar) | Theme conversion tests pass; the mapping doc is written |
| **Shell** | Added scope, after M3. Explorer integration through registry keys the NSIS installer writes under `HKCU\Software\Classes` (a per-user install, no admin): "Open with Fontaine" on every file (`*\shell`), "Open folder in Fontaine" on folders and folder backgrounds (`Directory\shell`, `Directory\Background\shell`), and an `Applications\fontaine.exe` entry so Fontaine appears in "Open with". The uninstaller removes them all. A single running instance (`tauri-plugin-single-instance`): a second launch hands its paths to the open window, which adds them as tabs, and exits. This builds on the existing `launch_paths`. Windows 11's top-level context menu needs an `IExplorerCommand` handler and package identity (sparse MSIX), so it's deferred; the classic entries appear under "Show more options". Performance: no runtime cost beyond the instance check at launch. *As built:* hooks in `src-tauri/windows/hooks.nsh` (an update's `/UPDATE` uninstall keeps the keys, as Tauri keeps shortcuts), `src-tauri/src/launch.rs`. A folder argument opens it as the workspace. Hand-offs that arrive while the window is still starting are queued in Rust and taken by the frontend after its restore: selecting several files and choosing "Open with Fontaine" starts one process per file at once, and without the queue all but the first file were lost. Single instance is off for bench, smoke and isolated profiles (`FONTAINE_DATA_DIR`), so a bench can't be swallowed by the user's window. `npm run test:shell` installs silently, checks the keys, runs Explorer's exact command lines (a 4-file burst, a later file, a folder), checks they land in one window, then uninstalls and checks nothing is left; it refuses to run if Fontaine is installed or running. *Changed after M7 (top-level menu, at the user's request):* `src-tauri/shell-ext` is a 115 KB Rust DLL implementing `IExplorerCommand` ("Open in Fontaine", the app's icon, every selected path in one launch of the `fontaine.exe` beside it, quoted for `CommandLineToArgvW`). A sparse package (`src-tauri/windows/package/AppxManifest.xml`, identity `Fontaine.ExplorerMenu`, `AllowExternalContent`, no Start menu entry) registers it as a surrogate COM server for files, folders and folder backgrounds; `scripts/shell/package.ps1` builds the DLL, packs with `makeappx` and signs with `signtool` before every build. **Signing is self-signed** (`CN=Fontaine`, created in CurrentUser\My by the script; the private key never leaves it). Windows installs the package only where that certificate is trusted: `npm run shell:trust` adds it to LocalMachine\TrustedPeople (one UAC prompt per machine; `-Remove -DeleteKey` undoes it). A paid certificate would replace this step without code changes. On Windows 11 the installer runs `Add-AppxPackage -ExternalLocation <install folder>`; if that succeeds the classic file and folder verbs are left out (or "Show more options" would list Fontaine twice), otherwise (untrusted, Windows 10) they're written as before. Explorer's surrogate keeps the DLL loaded, so install and uninstall stop the surrogates holding it and rename it aside before replacing or deleting it. Uninstall removes the package. `npm run test:shell` covers both modes: with the package it activates the real handler through COM and calls `Invoke` with shell item arrays (4 files, 1 file, a folder), checks they land in one window, and that the handler loads from the install folder; `-RequirePackage` fails a run that fell back. Installer 3.12 → 3.16 MiB. | Right-clicking a file opens it as a tab in the running window; installing and then uninstalling leaves no registry entries behind |
| **M4** | Sessions (save, switch, rename, delete; instant swap). Untitled notes that persist. Hot-exit backups. *As built:* there is always one active session ("Default" at first, migrated from the old single `state.json`), saved as you work to `<data>/sessions/<id>.json` (tabs, notes, folder, expanded tree), so "save" is Save Session As (a copy, notes duplicated). Switching stashes the current session and restores the other like a restart: only the active tab loads (about 20–40 ms per switch). An untitled tab is a note in `<data>/notes/`; a dirty file's text, encoding and line endings go to `<data>/backups/<hash of path>.json` with the mtime and size it was based on, so quitting never asks. On restore a backup goes over the disk text; a file changed meanwhile shows the "changed" conflict, a deleted one keeps its text flagged "deleted". Backups no session refers to are pruned at startup. Sessions view in the sidebar, Switch Session (Ctrl+Alt+S), New, Save As, Rename, Delete. `npm run test:restart` runs two launches on one profile through the normal startup restore and the real quit path (21 checks) | Restart restores everything |
| **M5** | Markdown: text, preview (comrak, synced split) and live-preview editor. View toggle and shortcut, last view remembered per file. *As built:* four views (Text, Live, Split, Preview), picked from the status bar or cycled with Ctrl+Shift+V, remembered per file (last 300) with `markdownDefaultView` (Text) for new files. `src-tauri/src/markdown.rs` renders GFM (tables, tasks, strikethrough, footnotes, alerts, front matter skipped) with `sourcepos` and sanitises with ammonia. The preview (`MarkdownPreview.svelte`) renders into a shadow root, highlights code with the editor's packs and theme, scrolls with the editor through the source positions, ticks tasks in the source, follows `#anchors`, relative files (as tabs) and web links (in the browser). The live view (`markdownLive.ts`) is decorations only; lines the selection touches show raw Markdown, tables draw as tables until entered, and an audit filter blocks any change of its own except a one-character task swap. Fenced code is highlighted in all views through the same lazy packs. Local images load through Tauri's asset protocol, scoped at run time to the folders of previewed documents; remote images are never fetched (CSP unchanged). Tests: 10 unit tests (decorations, audit, tables, links, paths), 5 Rust tests, and smoke round trips of 5 fixtures (CRLF with BOM, `*`/`-`/`+` and ordered lists, ragged tables, trailing spaces, no final newline, front matter, raw HTML, unicode) through live with the cursor on every line, a task ticked and unticked, split and preview, compared byte for byte | Byte-identical round-trip test passes on all fixtures |
| **M5b** | Added scope: previews, reusing M5's split view. **HTML:** a static preview by default, sanitised with ammonia (scripts stripped), rendered into a shadow root like the Markdown preview, so it starts no extra process. Relative CSS and images load through a scoped asset protocol limited to the file's folder. An explicit "Open live preview" command opens a separate child webview with scripts on and reload on save, for pages that need JavaScript; it costs a second renderer (~30–60 MB), freed when it closes. **PDF:** a half-day spike comparing WebView2's built-in viewer (+0 installer, its own process at ~40–80 MB while open, Edge's look, unclear support for the asset protocol) with pdf.js loaded lazily (≈ +0.5 MB installer, no new process, themeable, search and selection through its text layer). Pick on memory with a large PDF, fidelity and look; PDFium is ruled out on installer size (+5–6 MB). PDFs open in a read-only viewer tab instead of the binary refusal. Performance: neither preview loads at startup or while closed. The idle budget is measured with nothing open; the bench adds rows for memory with an HTML preview open and with a 100-page PDF open. The PDF is generated by `scripts/bench/` like the other fixtures (no library: PDF is text plus an offset table). It mixes dense text pages in the standard fonts, vector pages (tables, line art) and a large embedded image about every tenth page, so it's deterministic, offline and licence-free. A couple of real PDFs are checked by hand, outside the bench. *As built:* **HTML** views are Text, Split and Preview (no Live). `src-tauri/src/html.rs` inlines local `<link rel=stylesheet>` files (1 MB cap each), points local `url()` at the asset protocol and blanks remote ones, re-points `html`/`body`/`:root` selectors at the wrapper, then sanitises with ammonia (scripts, handlers, `javascript:` URLs and the `<title>` text removed; `<style>`, forms and semantic tags kept). The preview (`Preview.svelte`, shared with Markdown) shows the page on white with browser-like defaults inside a shadow root, scrolls proportionally with the editor, and blocks form submits. "Open Live Preview Window" (Preview commands, or the view picker) opens one `live-preview` window on the asset URL with scripts on and no IPC capabilities; saving the file reloads it. **PDF spike** (100-page bench file, 2.4 MB; private working set summed over the process tree; idle 78 MB): pdf.js with page 1 showing **124 MB** (+46, no new process, first page painted in 130–220 ms); after paging through all 100 pages **255 MB** (218 MB after a forced main-thread GC: the rest is the worker's heap and allocator slack, not live pages); WebView2's built-in viewer **162 MB** (+84, three more processes), and it needed `frame-src` in the CSP and shows Edge's toolbar (print, save, settings) in a dark grey that ignores the theme. Text fidelity was the same in both (the standard 14 fonts fall back to Arial, Times New Roman and Courier New; pdf.js's 820 KB of Foxit fonts aren't shipped). **Chosen: pdf.js**, on memory at open, no extra processes, the theme, and no CSP change; the WebView2 mode and its CSP entry were removed after the spike. `PdfView.svelte` loads pdf.js and its worker on first use, reads bytes through `pdf_read` (IPC, 512 MB cap), lays out every page as an empty box of the right size, and renders canvases plus a text layer only for visible pages and one either side. A page that leaves that window is cancelled, its canvas zeroed and `page.cleanup()` called (without that, paging held 332 MB); after 1.5 s idle the document's caches are dropped. Toolbar: page number (type to jump), zoom out and in, Fit width (default, follows the pane), Ctrl+wheel zoom. pdf.js's wasm decoders (JPX, JBIG2) stay blocked by the CSP, so those rare image types won't draw. Bench rows (final run): HTML preview open **108 MB** (300 KB styled page, first paint 80 ms), PDF first page **111 MB**, PDF after paging **257 MB**. Installer 2.58 → **3.05 MiB** (pdf.js and its worker). The paging row sits at the 250 MB document-view budget and is flagged for M7. Smoke: a sanitiser and stylesheet check on a page with scripts, handlers and a linked CSS file, and a 3-page PDF opened read-only with its text layer checked. | Static HTML preview and PDF viewer work; the spike's numbers and choice are recorded here; bench rows for both are reported |
| **M6** | Git: status in the status bar and explorer, gutter and peek, inline and side-by-side diff (working tree, index, HEAD), stage and unstage files and hunks, discard, commit and amend, push, pull and fetch with progress, stash, branches. *As built:* `src-tauri/src/git/` runs the git CLI only (no window, `GIT_TERMINAL_PROMPT=0`, `LC_ALL=C`, `core.quotepath=false`). **Status** is `status --porcelain=v2 -z --branch --show-stash --untracked-files=all` without optional locks, parsed in Rust (renames, conflicts, submodules, spaces and Unicode; capped at 5,000 entries) and refreshed on watcher events (`.lock`-only events skipped), saves and window focus. The repository's top level is derived from the opened folder with `--show-prefix`, not taken from git's long-form path, so 8.3 short paths still match. **Base texts** (HEAD and index) come from one long-lived `cat-file --batch`, restarted when the index, HEAD or refs change. **Gutter:** `@codemirror/merge` chunks against the index, updated incrementally as you type; a click opens a peek with the staged lines, Revert (an undoable edit) and Stage. **Hunk staging** composes the new index text in the file's own EOL and BOM and writes it with `hash-object -w --stdin` and `update-index --cacheinfo` (see §3). **Diff view:** a virtual tab (never persisted) with side-by-side or inline layout (remembered), unchanged runs collapsed, change navigation (F5 / Alt+F5), and stage or unstage per change or per file; the working-tree side follows unsaved edits. The merge views' default diff limit (`scanLimit: 500`) merged nearby hunks once an edit added about 30 lines, so the gutter and the view share a higher limit bounded by a 200 ms timeout. **Panel:** commit block (branch picker, message, Commit N staged, Amend with the last message), Merge conflicts, Staged changes, Changes and Stashes sections with hover actions. Discard asks first and sends untracked files to the Recycle Bin. **Remote:** fetch (`--prune`), pull (refused without an upstream) and push (`--set-upstream` on first push) stream progress over a channel and can be cancelled; the upstream comes from `branch.<name>.remote` (`@{u}` fails before the first fetch and the fetch silently went elsewhere). Errors are reduced to one line (auth, unreachable, rejected, divergent). Auto-fetch every 3 minutes is opt-in (`gitAutoFetch`, off) because a fetch can open a credential prompt. **Stash:** push (message, optional untracked), apply, pop, drop and view (as a read-only patch tab). **Branches:** switch, and create from HEAD or another ref. Tests: Rust porcelain, progress and error mapping, index staging against a real repository, the top-level derivation; Vitest round trips for revert and stage over 300 random edits plus the real diff that exposed the limit. Smoke (now 60 checks) drives a real repository with a bare remote: status, gutter and explorer letter, staging one of two hunks through the peek, commit and push (git confirms only that hunk landed), the diff view, stash and pop, branch create and discard, a missing remote, and an HTTP remote that answers 401 with the credential helper cleared, which must read exactly "Authentication failed for locked. Check your credential helper or SSH key, then retry." Bench (final run): startup share 179 ms, idle 77 MB, 50k workspace 118 MB, Acquire p95 15.6 ms, PDF after paging 243 MB (under the 250 MB budget this run; it varies by about 15 MB); Inquire's rare query (20 matches in 50k files) took 362 ms to its first result, over the 150 ms budget, and was already over before M6 (227 ms that morning), so it is flagged for M7. The idle bench opens no folder; with a repository open, the one long-lived `git cat-file --batch` (the git.exe launcher plus its child) holds about 4 MB private, and every other git call exits when done. Installer 3.05 → **3.12 MiB** (`@codemirror/merge`). | Porcelain parser tests pass; auth-failure message checked (automated in smoke) |
| **M7** | `impeccable` polish pass, accessibility check (keyboard reachability, focus rings, contrast against each theme, screen-reader labels), NSIS installer, final bench, E2E smoke test. *As built:* **Inquire** gets the content cache described in §3: the rare query that took 362 ms at M6 now shows its first result in 24–34 ms; only a search in the first ~2 s after a folder opens, while the fill runs, still reads from disk. **Contrast:** `src/lib/theme/contrast.test.ts` resolves Fontaine Light and Dark and VS Code's Dark and Light Modern (their JSONC include chains loaded as shipped) and checks every pair the UI draws: 4.5:1 for text, 3:1 for marks, focus rings and gutter bars. That found failing git and gutter colours, the light theme's error and secondary text, and focus rings that vanished on the drawer, the status bar and selected rows. Theme JSON was fixed where the colour is Fontaine's; elsewhere `ensureContrast` (`color.ts`) derives the token (`focus-chrome`, `focus-select`, `focus-status`, `signal-text`, `select-signal`), moving the colour just far enough to pass and leaving passing colours unchanged, so third-party themes are corrected without being restyled. Two pairs in the VS Code themes fail as shipped and stay as their authors made them (Dark Modern's deleted-file letter on the sidebar, Light Modern's error colour on the page); the test lists them as known exceptions. **Keyboard:** every `svelte-ignore` a11y suppression was reviewed against a key path; the sidebar's resize handle became a focusable `separator` (arrows 16 px, Shift 48, Home and End to the limits). **Screen-reader names:** a new smoke step computes an accessible name for every control in the explorer, Inquire, source control, sessions, the diff view, Acquire and the palette; only the palette input had none, and now takes its title. **Polish:** light-theme diff view (the side labels were invisible, collapsed runs drew dark bands), the peek's close button (an icon with a label instead of a glyph), the conflicts heading separated from the sections below, commit placeholder wording. Clippy is clean. **Installer:** NSIS, per-user, **3.12 MiB**. Bench (final run): startup share 181 ms, idle 76.9 MB, 10 MB open 144 ms, 50k workspace 139.3 MB, Inquire 26.6 ms, Acquire p95 14.1 ms, HTML preview 110.5 MB, PDF first page 113.4 MB. **Flagged:** PDF after paging read **254.2 MB** against the 250 MB budget (239–257 MB over the last four runs; the rest is the pdf.js worker's heap, which shrinks only on GC, and waiting past the 1.5 s idle cleanup didn't change it). Acquire's p95 is close to its budget and moves with machine load: 11–13 ms in quiet isolated runs, 15–20 ms when the machine was busy (with and without the cache fill, so the fill isn't the cause). Smoke: 61 checks. | Every budget met or explicitly flagged |
| **Terminal** | Added scope after M7, at the owner's request (BUILD_BRIEF had it out of scope): an integrated terminal toggled by Ctrl+J. *As built:* **Rust** (`src-tauri/src/terminal.rs`): shells on Windows' pseudo-console through `portable-pty`; output is read on a thread and sent as raw bytes over a `Channel` (xterm.js decodes UTF-8, including sequences split across reads); keystrokes and resizes come back as commands. On Windows the pty's output pipe stays open after the shell exits, so a waiter thread closes the pty when the child ends and the reader then drains and reports the exit code; the pty is always dropped outside the terminals lock, because closing it can block until the reader has drained. Shells found: PowerShell 7, Windows PowerShell, Command Prompt, Git Bash, WSL (`terminalShell` picks one by id or path; empty means the first found). `FONTAINE_*` variables are stripped from the shell's environment; `TERM_PROGRAM=Fontaine` and `COLORTERM=truecolor` are set. Every shell joins a kill-on-close job object that Fontaine holds until it exits, so quitting, crashing or being killed ends the shells and what they started (before this, smoke and bench runs left `cmd.exe` running and holding their folders). `portable-pty` loads any `conpty.dll` it finds on the DLL search path in preference to Windows' own ConPTY, and it was loading WezTerm's; `run()` now limits default DLL loading to the app folder and System32 (`SetDefaultDllDirectories`), which also closes PATH DLL planting for the whole app. **Frontend:** `src/lib/terminal/terminals.svelte.ts` (panel state and commands, always loaded) and `xterm.ts` plus `TerminalPanel.svelte`, loaded the first time the panel opens and then kept mounted while hidden so shells keep running. Commands: Toggle Terminal (Ctrl+J), Focus Terminal (Ctrl+`), New Terminal (Ctrl+Shift+`), New Terminal with Shell…, Close Terminal, Select Default Shell…. While a terminal has focus only a short list of app keys passes through (`TERMINAL_PASSTHROUGH`: the panel and view toggles, palette, Acquire, zoom); Ctrl+C copies when there's a selection and interrupts otherwise, Ctrl+V pastes (bracketed). `exit` with code 0 closes the tab; any other exit stays with a note until a key is pressed. Terminals aren't restored across restarts. Colours come from the theme's `terminal.*` keys, else VS Code's terminal defaults for its type, and xterm raises anything under 4.5:1 (`minimumContrastRatio`); both Fontaine themes got ANSI palettes from their syntax colours (DESIGN.md §3), checked by `contrast.test.ts`. The font is the editor's with common Nerd Font Mono families before its generic, so prompt icons render when one is installed (`terminalFontFamily` overrides). Layout fixes found in use: xterm is opened in an unpadded box (the fit addon ignores its parent's padding, which made the grid a row too tall), refits after fonts load, its black viewport is made transparent, and the panel and main column clip. Tests: Rust round trip through ConPTY (answering its opening cursor query, as xterm does), resize, exit codes, kill, kill before the cursor query, job membership. Smoke (now 64 checks): Ctrl+J opens a terminal, cmd round trip, Ctrl+N stays in the shell, exit code kept, closing hides the panel, accessible names in the panel, and no shell outlives the app. Bench: idle unchanged (78.3 MB), startup share 166 ms; with a PowerShell 7 terminal open **125.5 MB** across 7 processes (shell and console host counted), first output 1.4 s (PowerShell's own startup). Installer 3.16 → **3.27 MiB** (xterm.js). | Ctrl+J opens a working shell; it ends with the app; budgets hold |

At the end of each milestone: a screenshot or recording of the app running, the bench table, a
list of what I deferred, and an `impeccable` critique of that milestone's UI.

## 7. Tests

- **Rust (`cargo test`):** encoding and EOL detection and round trips (fixtures for UTF-8 with and
  without BOM, UTF-16 LE and BE, Windows-1252, Shift-JIS, mixed EOL, binary); search (regex, case,
  word, globs, gitignore, cancellation, replace); porcelain v2 parsing (renames, conflicts,
  submodules, paths with spaces or Unicode); theme JSONC, includes and cycles; comrak sanitisation.
- **Frontend (Vitest):** workbench-to-CSS-variable mapping and fallbacks; TextMate scope to
  highlight-tag mapping; Markdown round trip (open in the live editor, save with no edits, compare
  bytes); language detection; git hunk staging and revert round trips; and (M7) contrast of
  every foreground and background pair the UI draws, in both Fontaine themes and VS Code's Dark
  and Light Modern (`src/lib/theme/contrast.test.ts`).
- **E2E (`npm run smoke`, changed in M1):** an in-app scenario rather than WebdriverIO. The runner
  (`scripts/test/smoke.ps1`) writes fixtures, launches the release build with
  `FONTAINE_BENCH=smoke`, and the app drives itself through the real code paths (tabs store, the
  live EditorView, save, watcher) via `src/lib/bench/smoke.ts`, then exits. The runner checks each
  step's result and the exact bytes on disk. Reason: `msedgedriver` must match the installed
  WebView2 build exactly, which breaks on every runtime update; this needs no extra tooling. M1
  covers edit and save across CRLF, BOM, Windows-1252, EOL change, encoding change, no-op save,
  binary refusal, external reload and dirty conflict. M2 adds opening a folder, Acquire and Inquire.
  Later milestones add sessions, Markdown and HTML round trips, a PDF, a real git repository with a
  bare remote and a 401 HTTP remote (M6), and an accessible-name audit of every control in each
  view and overlay (M7).

## 8. Main technical risks

| Risk | Why it's hard | Plan |
|---|---|---|
| **WebView2 memory (idle < 120 MB)** | WebView2 alone (browser, renderer, GPU and utility processes) commonly idles at 80–150 MB before any app code runs. This is the budget most likely to fail | Measure the floor on day 1 of M1. Levers: `additionalBrowserArgs` (`--renderer-process-limit=1`, `--disable-features=` for unused features, `--disable-background-networking`, `--js-flags` heap caps); the WebView2 `MemoryUsageTargetLevel = Low` when unfocused or idle; one window, no iframes; small JS heap (lazy chunks, no retained ASTs for hidden tabs, editor state disposed for background tabs and kept as text). If the floor alone exceeds the budget, I'll report the numbers and options rather than hide it |
| **Markdown live editor** | Obsidian-style rendering has to come from decorations only (`Decoration.replace`, `mark` and widgets driven by the Lezer Markdown tree), revealing raw syntax on lines with the cursor or selection, and it must never write to the document. Tables, nested lists and task checkboxes are the fiddly parts. Clicking a checkbox is the one edit that changes text, and it changes only the single `[ ]`/`[x]` character | Decorations-only design. Every edit path goes through a single `transactionFilter` audit in tests. The byte-identical round-trip test runs on a fixture set (CRLF, BOM, `*` and `-` lists, ragged tables, trailing spaces, no final newline) |
| **Theme mapping** | TextMate scopes are hierarchical selectors. Lezer has a fixed tag set and each language's grammar emits different tags. Exact parity is impossible | A scope→tag table using best-match selector scoring (VS Code's rules for specificity and parent selectors, simplified). Dark Modern, Light Modern and a few popular themes are used as visual references. The mapping and its known gaps go in `docs/theme-mapping.md` |
| **Cold start** (re-baselined: Fontaine share < 250 ms, total ~950 ms) | Rust init, WebView2 startup, JS parse and the first CodeMirror mount. WebView2 creation alone measured ~700 ms on the reference machine | Small startup chunk; theme CSS injected before load; window hidden until first paint; restored tabs mount only the active editor; nothing at startup waits on the file system |
| **10 MB open < 300 ms** | Decode, IPC and CodeMirror setup | Raw-bytes IPC; highlighting off above the threshold; CodeMirror's viewport rendering does the rest. Measured in M1, not deferred |
| **Installer < 10 MB** | Rust binary plus frontend assets | No syntect, no gix or libgit2; size-optimised profile; download bootstrapper. Checked at every milestone |
| **Byte-identical saves** | CodeMirror line-separator normalisation, and encoding round trips | Unchanged tabs write the original bytes; tests cover each encoding and EOL |
| **Tooling skew** | TS 7 is out but `svelte-check` needs TS ≤ 6; `msedgedriver` must match the WebView2 version | Pin TS 6.0.3; the E2E setup script fetches the matching driver |
| **Watching very large trees** | On Windows, `ReadDirectoryChangesW` can overflow its buffer during big operations such as branch switches | Debounce; on an overflow event, rescan the affected subtree |

## 9. Decisions (approved defaults in brackets)

1. **Git library:** OK to drop `gix`/`git2` and use the git CLI for reads too, as described above?
   [yes]
2. **Cross-platform:** should I keep macOS and Linux building (no extra features, just not
   breaking them), or go Windows-only? [keep building, test only on Windows]
3. **Hot exit:** back up dirty edits to real files, as VS Code does, as well as untitled notes?
   [yes]
4. **Installer format:** NSIS `.exe` only, or MSI as well? [NSIS only]

Housekeeping: I've run `git init` in this folder (brief step 5). Nothing is committed.

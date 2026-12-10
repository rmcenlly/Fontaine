# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(A Tauri 2 desktop app on Windows 11. The UI renders in WebView2, so the design language is web
rather than native iOS or Android. Windows 11 is the reference environment.)

## Stack

Tauri 2 (Rust backend), Svelte 5, TypeScript 6, Vite, CodeMirror 6. Chosen in PLAN.md and approved
on 2026-12-10.

## Users

The primary user is a single developer, the owner, who uses VS Code all day on Windows and works in
large repositories. Fontaine is their personal daily tool. Teammates (developers and QA/test
engineers on Windows) may adopt it later after seeing it in use, but the design is not built around
them or around first-run discovery.

## Product Purpose

A desktop text editor that opens almost instantly and can search a workspace the moment it opens.
It keeps the parts of VS Code worth keeping: tabs, workspaces, VS Code themes, Markdown views and
git. It succeeds when it replaces VS Code for these daily jobs, which are all equally important:

- searching big repositories (Inquire)
- quick edits: open, change, save, close
- notes and Markdown (persistent untitled notes, preview, live editor)
- git chores: reviewing diffs, staging hunks, committing, stashing

## Positioning

Fontaine is the speed VS Code can't offer because of its architecture. VS Code's search engine is
already ripgrep. What makes it slow is the window, the extension host and workspace loading.
Fontaine has no extension host and puts all file, search and git work in a native Rust core, with
hard performance budgets: under 500 ms cold start, under 150 ms to first search results, under
16 ms per Acquire keystroke. Being ready instantly is the product.

## Operating Context

- Used all day alongside or in place of VS Code, and VS Code shortcuts carry over: Ctrl+P,
  Ctrl+Shift+F, Ctrl+Shift+P, Ctrl+Tab, Ctrl+W, Ctrl+S, Ctrl+B and so on.
- Keyboard-first. The mouse is supported but never required.
- Large repositories with tens of thousands of files, and files up to tens of MB.
- The user's chosen VS Code colour theme drives the whole UI, so any surface must look right under
  arbitrary third-party themes, light or dark. The shipped themes are Dark Modern, Light Modern and
  Fontaine's own theme.
- Git runs through the user's own git CLI setup: credential helpers, SSH keys and hooks.

## Capabilities and Constraints

- Terminology, fixed by the brief: the search panel is **Inquire**, the quick file opener is
  **Acquire**. These names appear in the UI. "Command palette" stays as is.
- Features: tabs (pin, dirty, reorder), sessions, workspaces and explorer, Inquire (regex, case,
  word, globs, replace with preview), Acquire, VS Code theme import, language detection and lazily
  loaded highlighting, three Markdown views (text, preview, live editor), git (status, gutter,
  diffs, staging, commit, push/pull, stash, branches).
- Performance budgets are requirements, not goals (see BUILD_BRIEF.md). Idle memory must stay under
  120 MB across all processes, so UI choices must be cheap: no heavy effects, no extra webviews or
  iframes, virtualised lists.
- Every colour comes from theme-driven CSS variables.
- Out of scope: extensions, language servers, debugger, terminal, remote development.

## Brand Commitments

- The name **Fontaine** combines a fountain pen and a font. No logo, colours or typeface are fixed
  yet.
- The UI must look deliberately designed, not like a VS Code clone with the serial numbers filed
  off.
- Layout stays familiar: VS Code's arrangement (explorer left, tabs top, panels, status bar),
  confirmed by the owner on 2026-12-10. Fontaine's own take lives in the form: type, rules,
  density, state language and one signature move. It is not just a recolour, because VS Code
  themes supply the colours.
- Hiding state is the worst failure. Dirty tabs, branch, search and index progress must be
  visible at a glance. Looking like a VS Code clone is the second-worst.
- Density is a user setting (compact or comfortable), not a fixed choice.

## Evidence on Hand

- BUILD_BRIEF.md and PLAN.md. There are no screenshots, logo, users, testimonials or benchmark
  results yet; don't invent any.

## Product Principles

1. **Ready before you are.** Nothing the user does waits on indexing, loading or network. Show
   partial results rather than spinners.
2. **The keyboard is the primary interface.** Every action is a command with a shortcut, and VS
   Code muscle memory works on day one.
3. **Never touch what the user didn't change.** Encodings, line endings and Markdown syntax round
   trip byte for byte.
4. **Calm by default.** The editor text is the subject. Chrome recedes until summoned.
5. **Opinionated where it counts.** Make one good choice instead of adding a setting, except
   where the owner asked for control (density, themes, fonts).

## Accessibility & Inclusion

No product-specific requirements beyond the brief: full keyboard operation, visible focus, and
contrast checks against each shipped theme (planned for M7).

---
version: 1
slug: "src-app-svelte"
primary_target: "src/App.svelte"
related_targets: []
---

# Surface: Fontaine app shell (all windows)

Mode: Operate. Audience: the owner, a developer who works in VS Code all day; possibly teammates later. Task: edit, search (Inquire), quick-open (Acquire), take notes and Markdown, git chores, all keyboard-first. Constraints: a VS Code theme drives every colour; idle memory < 120 MB; < 500 ms cold start; virtualised lists; no unicode glyphs as icons.

Chosen direction: Card Catalogue, steered by the owner over three rounds (2026-12-10). Memorable moment: Acquire drops open over the editor as a drawer of index cards.

## Direction contract

THESIS: A familiar editor kept like a well-ordered library card catalogue. It refuses the neutral-grey VS Code look: the chrome is a steel cabinet, highlights are card stock, and brass labels name every drawer.

OWN-WORLD: Steel-green chrome (title bar, icon rail, sidebar) in two close steps. Card-stock highlight for the selected row and active tab. Card-stock editor in light mode, deep steel-green editor in dark. The status bar is a brass strip with divided right-hand cells. Section headings are brass, letterspaced caps ("DRAWER · FONTAINE-CORE"). A red signal edge marks where you are. Card-shaped tabs have rounded tops. Mono tags are for data only.

STORY: Opening the app, you're instantly in your files. Every state (dirty, branch, index progress, git status) can be read at a glance. Ctrl+P pulls a drawer of cards, Enter opens one, and you're back in the text.

FIRST VIEWPORT: Title bar (34px) with the FONTAINE wordmark and menus on the left, a centred 520×22px project label with 5px radius showing project · branch and Ctrl+P. Icon rail 46px: Explorer, Inquire, Source control (brass count badge), Sessions; Themes and Settings at the bottom. Sidebar 256px "DRAWER · <PROJECT>" tree with a mono right column (counts or git status). Tabs row of card tabs over the editor. Brass status bar, 26px.

FORM: Card Catalogue, fused with the category-standard layout at the owner's request (grounded; the roll's assigned Drafting Sheet was declined in favour of the owner's steer). seed:bf1fd4a4cff181b5

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance

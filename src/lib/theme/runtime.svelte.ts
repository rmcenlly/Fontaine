import type { HighlightStyle } from "@codemirror/language";
import { invoke } from "@tauri-apps/api/core";
import { loadJson } from "../ipc/files";
import { settings } from "../settings.svelte";
import { highlightStyle } from "./highlight";
import { cssVariables, resolveTheme, type ResolvedTheme } from "./resolve";
import type { ColorOverrides, VsTheme } from "./types";
import fontaineLight from "./themes/fontaine-light.json";
import fontaineDark from "./themes/fontaine-dark.json";

/** Fontaine's own themes ship in the JS bundle, so the default needs no IPC at startup. */
const builtIn: VsTheme[] = [fontaineLight as VsTheme, fontaineDark as VsTheme];

/**
 * VS Code's default themes, compiled into the Rust binary and loaded on first use. Their files
 * carry no `type`; VS Code takes it from the extension's `uiTheme`, so it is given here.
 */
const bundled: { name: string; file: string; type: "dark" | "light" }[] = [
  { name: "Dark Modern", file: "dark_modern.json", type: "dark" },
  { name: "Light Modern", file: "light_modern.json", type: "light" },
];

/** A theme the user imported (stored resolved in the app data `themes` folder). */
export interface ImportedTheme {
  name: string;
  type: string;
  file: string;
}

const loaded = new Map<string, VsTheme>(builtIn.map((t) => [t.name, t]));
/** Imported themes; null until first needed (the picker, or an imported theme being active). */
let imported: ImportedTheme[] | null = null;

export type ThemeSource = "fontaine" | "vscode" | "imported";

export function themeList(): { name: string; source: ThemeSource }[] {
  return [
    ...builtIn.map((t) => ({ name: t.name, source: "fontaine" as const })),
    ...bundled.map((b) => ({ name: b.name, source: "vscode" as const })),
    ...(imported ?? []).filter((i) => !isKnown(i.name)).map((i) => ({ name: i.name, source: "imported" as const })),
  ];
}

export function themeNames(): string[] {
  return themeList().map((t) => t.name);
}

function isKnown(name: string): boolean {
  return builtIn.some((t) => t.name === name) || bundled.some((b) => b.name === name);
}

export async function refreshImportedThemes(): Promise<ImportedTheme[]> {
  imported = await invoke<ImportedTheme[]>("theme_list").catch(() => []);
  return imported;
}

export function importedThemes(): ImportedTheme[] {
  return (imported ?? []).filter((i) => !isKnown(i.name));
}

/**
 * Loads a bundled or imported theme if it isn't loaded yet. Fontaine's own themes need nothing, so
 * the default startup path makes no IPC call. A failed load leaves the fallback in place.
 */
export async function ensureTheme(name: string): Promise<void> {
  if (loaded.has(name)) return;
  try {
    const b = bundled.find((x) => x.name === name);
    if (b) {
      const t = await invoke<VsTheme>("theme_load", { path: null, bundled: b.file, user: null });
      loaded.set(name, { ...t, name, type: b.type });
      return;
    }
    const i = (imported ?? (await refreshImportedThemes())).find((x) => x.name === name);
    if (!i) return;
    const t = await invoke<VsTheme>("theme_load", { path: null, bundled: null, user: i.file });
    loaded.set(name, { ...t, name, type: i.type });
  } catch (e) {
    console.error(`theme ${name}:`, e);
  }
}

/** Imports a VS Code theme file and returns its name. Re-importing replaces the stored copy. */
export async function importThemeFile(path: string): Promise<string> {
  const entry = await invoke<ImportedTheme>("theme_import", { path });
  loaded.delete(entry.name);
  await refreshImportedThemes();
  return entry.name;
}

export async function removeImportedTheme(t: ImportedTheme) {
  await invoke("theme_remove", { file: t.file });
  loaded.delete(t.name);
  await refreshImportedThemes();
}

/** A missing theme (removed, or a failed load) falls back to Fontaine's matching light or dark. */
function findTheme(name: string): VsTheme {
  return loaded.get(name) ?? ((themeState.systemDark ? fontaineDark : fontaineLight) as VsTheme);
}

/** Switches theme: loads it first when needed, so the UI never flashes the fallback. */
export async function setActiveTheme() {
  await ensureTheme(activeThemeName());
  applyTheme();
}

const media = typeof matchMedia === "function" ? matchMedia("(prefers-color-scheme: dark)") : null;

export const themeState = $state({
  systemDark: media?.matches ?? true,
  active: null as ResolvedTheme | null,
  /** Bumped whenever the editor highlight style changes. */
  version: 0,
});

let overrides: ColorOverrides | null = null;
let currentHighlight: HighlightStyle | null = null;
let styleEl: HTMLStyleElement | null = null;

export function activeThemeName(): string {
  if (settings.theme === "system") return themeState.systemDark ? settings.themeDark : settings.themeLight;
  return settings.theme;
}

export function editorHighlight(): HighlightStyle {
  if (!currentHighlight) applyTheme();
  return currentHighlight!;
}

export function applyTheme() {
  const resolved = resolveTheme(findTheme(activeThemeName()), overrides);
  if (!styleEl) {
    styleEl = document.createElement("style");
    styleEl.id = "fontaine-theme";
    document.head.appendChild(styleEl);
  }
  styleEl.textContent = cssVariables(resolved);
  currentHighlight = highlightStyle(resolved.tokenColors, resolved.semanticTokenColors);
  themeState.active = resolved;
  themeState.version++;
}

/** Loads `colors.json` overrides (VS Code `workbench.colorCustomizations` format). */
export async function loadColorOverrides() {
  overrides = await loadJson<ColorOverrides>("colors").catch(() => null);
}

export async function reloadColorOverrides() {
  await loadColorOverrides();
  applyTheme();
}

export function initThemeRuntime() {
  media?.addEventListener("change", (e) => {
    themeState.systemDark = e.matches;
    if (settings.theme === "system") setActiveTheme();
  });
}

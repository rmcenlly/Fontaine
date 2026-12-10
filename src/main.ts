import "./styles/base.css";
import { mount } from "svelte";
import App from "./App.svelte";
import { loadSettings, settings } from "./lib/settings.svelte";
import { activeThemeName, applyTheme, ensureTheme, initThemeRuntime, loadColorOverrides } from "./lib/theme/runtime.svelte";
import { registerCommands } from "./lib/app.svelte";
import { mark } from "./lib/ipc/files";

mark("jsStart");

async function start() {
  // Settings and colour overrides are tiny local reads; load both before the first frame so the
  // window never shows the wrong theme or density.
  await Promise.all([loadSettings(), loadColorOverrides()]);
  mark("settingsLoaded");
  document.documentElement.dataset.density = settings.density;
  // A no-op for Fontaine's own themes; a bundled VS Code theme costs one IPC round trip.
  await ensureTheme(activeThemeName());
  applyTheme();
  initThemeRuntime();
  registerCommands();
  mark("themeApplied");
  mount(App, { target: document.getElementById("app")! });
  mark("mounted");
}

start();

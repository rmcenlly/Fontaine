<script lang="ts">
  /**
   * The Settings editor (Ctrl+,): every setting with a control, grouped and searchable, writing
   * settings.json as you change things. "Edit settings.json" opens the file itself.
   */
  import { onMount } from "svelte";
  import Icon from "../lib/ui/Icon.svelte";
  import { DEFAULTS, settings, updateSettings, type Settings } from "../lib/settings.svelte";
  import { GROUPS, filterSettings, fromDisplay, toDisplay, type SettingDef } from "../lib/settingsUi";
  import { refreshImportedThemes, setActiveTheme, themeList } from "../lib/theme/runtime.svelte";
  import { shellsKnown, terminals } from "../lib/terminal/terminals.svelte";
  import { run } from "../lib/commands/registry.svelte";

  let query = $state("");
  let scroller: HTMLDivElement;
  let search: HTMLInputElement;
  let themesVersion = $state(0);

  const shown = $derived(filterSettings(query));
  const groups = $derived(GROUPS.map((g) => ({ name: g, defs: shown.filter((d) => d.group === g) })).filter((g) => g.defs.length));
  const themes = $derived((void themesVersion, themeList()));

  onMount(() => {
    search?.focus();
    void refreshImportedThemes().then(() => themesVersion++);
    void shellsKnown();
  });

  const modified = (k: keyof Settings) => settings[k] !== DEFAULTS[k];

  function set(k: keyof Settings, v: Settings[keyof Settings]) {
    updateSettings({ [k]: v } as Partial<Settings>);
    if (k === "theme" || k === "themeLight" || k === "themeDark") void setActiveTheme();
  }

  function setNumber(d: SettingDef, raw: string) {
    if (d.kind.type !== "number") return;
    const n = Number(raw);
    if (!raw.trim() || !Number.isFinite(n)) return;
    set(d.key, fromDisplay(d.key, Math.min(d.kind.max, Math.max(d.kind.min, n))));
  }

  function jump(group: string) {
    query = "";
    requestAnimationFrame(() => scroller?.querySelector<HTMLElement>(`[data-group="${group}"]`)?.scrollIntoView({ block: "start" }));
  }
</script>

<div class="settings">
  <div class="head">
    <h1>Settings</h1>
    <div class="search">
      <Icon name="inquire" size={14} />
      <input bind:this={search} bind:value={query} placeholder="Search settings" aria-label="Search settings" spellcheck="false" />
    </div>
    <button class="btn" onclick={() => run("pref.settingsJson")} title="Open settings.json in a tab">
      <Icon name="openFile" size={14} />Edit settings.json
    </button>
  </div>
  <div class="body">
    <nav class="toc" aria-label="Setting groups">
      {#each GROUPS as g (g)}
        <button class:dim={!groups.some((x) => x.name === g)} onclick={() => jump(g)}>{g}</button>
      {/each}
    </nav>
    <div class="list" bind:this={scroller}>
      {#if !groups.length}
        <p class="none">No settings match "{query}".</p>
      {/if}
      {#each groups as g (g.name)}
        <section data-group={g.name} aria-labelledby="sg-{g.name}">
          <h2 id="sg-{g.name}" class="label">{g.name}</h2>
          {#each g.defs as d (d.key)}
            {@const id = `set-${d.key}`}
            <div class="item" class:modified={modified(d.key)}>
              <div class="title">
                <label for={id}><span class="group">{d.group}:</span> {d.title}</label>
                {#if modified(d.key)}
                  <button class="reset" onclick={() => set(d.key, DEFAULTS[d.key])} title="Reset to the default">Reset</button>
                {/if}
              </div>
              {#if d.kind.type === "boolean"}
                <label class="check">
                  <input {id} type="checkbox" checked={settings[d.key] as boolean} onchange={(e) => set(d.key, e.currentTarget.checked)} />
                  <span>{d.description}</span>
                </label>
              {:else}
                <p class="desc">{d.description}</p>
                {#if d.kind.type === "enum"}
                  <select {id} value={settings[d.key]} onchange={(e) => set(d.key, e.currentTarget.value)}>
                    {#each d.kind.options as o (o.value)}<option value={o.value}>{o.label}</option>{/each}
                  </select>
                {:else if d.kind.type === "theme"}
                  <select {id} value={settings[d.key]} onchange={(e) => set(d.key, e.currentTarget.value)}>
                    {#if d.kind.system}<option value="system">Follow system</option>{/if}
                    {#each themes as t (t.name)}<option value={t.name}>{t.name}</option>{/each}
                  </select>
                {:else if d.kind.type === "shell"}
                  <select {id} value={settings[d.key]} onchange={(e) => set(d.key, e.currentTarget.value)}>
                    <option value="">First one found{terminals.shells[0] ? ` (${terminals.shells[0].name})` : ""}</option>
                    {#each terminals.shells as s (s.id)}<option value={s.id}>{s.name}</option>{/each}
                    {#if settings.terminalShell && !terminals.shells.some((s) => s.id === settings.terminalShell)}
                      <option value={settings.terminalShell}>{settings.terminalShell}</option>
                    {/if}
                  </select>
                {:else if d.kind.type === "number"}
                  <span class="num">
                    <input
                      {id}
                      type="number"
                      min={d.kind.min}
                      max={d.kind.max}
                      step={d.kind.step ?? 1}
                      value={toDisplay(d.key, settings[d.key] as number)}
                      onchange={(e) => setNumber(d, e.currentTarget.value)}
                    />
                    {#if d.kind.unit}<span class="unit">{d.kind.unit}</span>{/if}
                  </span>
                {:else if d.kind.type === "string"}
                  <input
                    {id}
                    class="text"
                    class:mono={d.kind.mono}
                    type="text"
                    spellcheck="false"
                    placeholder={d.kind.placeholder ?? ""}
                    value={settings[d.key] as string}
                    onchange={(e) => set(d.key, e.currentTarget.value)}
                  />
                {/if}
              {/if}
            </div>
          {/each}
        </section>
      {/each}
    </div>
  </div>
</div>

<style>
  .settings {
    position: absolute;
    inset: 0;
    display: flex;
    flex-direction: column;
    background: var(--f-paper);
    color: var(--f-text);
    font-size: 13px;
  }
  .head {
    display: flex;
    align-items: center;
    gap: 16px;
    padding: 18px 28px 14px;
    border-bottom: 1px solid var(--f-card-edge, var(--f-chrome-edge));
  }
  h1 {
    margin: 0;
    font-size: 18px;
    font-weight: 650;
  }
  .search {
    flex: 1;
    max-width: 520px;
    display: flex;
    align-items: center;
    gap: 8px;
    height: 30px;
    padding: 0 10px;
    border: 1px solid var(--f-card-edge, var(--f-chrome-edge));
    border-radius: 4px;
    color: var(--f-secondary);
  }
  .search:focus-within {
    border-color: var(--f-focus);
  }
  .search input {
    flex: 1;
    min-width: 0;
    border: 0;
    background: none;
    color: var(--f-text);
    font-size: 13px;
    outline: none;
  }
  .btn {
    display: flex;
    align-items: center;
    gap: 6px;
    height: 30px;
    margin-left: auto;
    padding: 0 12px;
    border: 1px solid var(--f-card-edge, var(--f-chrome-edge));
    border-radius: 4px;
    white-space: nowrap;
  }
  .btn:hover {
    background: var(--f-current-line, var(--f-hover-bg));
  }
  .body {
    flex: 1;
    min-height: 0;
    display: flex;
  }
  .toc {
    flex: none;
    width: 168px;
    padding: 16px 0 16px 20px;
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  .toc button {
    text-align: left;
    height: 28px;
    padding: 0 10px;
    border-radius: 3px;
    color: var(--f-text);
  }
  .toc button:hover {
    background: var(--f-current-line, var(--f-hover-bg));
  }
  .toc button.dim {
    color: var(--f-secondary);
    opacity: 0.6;
  }
  .list {
    flex: 1;
    min-width: 0;
    overflow-y: auto;
    padding: 8px 28px 40vh 20px;
  }
  .none {
    color: var(--f-secondary);
  }
  section {
    max-width: 760px;
  }
  h2 {
    margin: 18px 0 4px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--f-card-edge, var(--f-chrome-edge));
  }
  .item {
    position: relative;
    padding: 12px 14px 14px;
    border-radius: 3px;
  }
  .item:hover {
    background: color-mix(in srgb, var(--f-current-line, var(--f-hover-bg)) 60%, transparent);
  }
  /* A changed setting carries the signal edge, as the selected card does. */
  .item.modified::before {
    content: "";
    position: absolute;
    left: 0;
    top: 12px;
    bottom: 14px;
    width: 2px;
    background: var(--f-signal);
  }
  .title {
    display: flex;
    align-items: baseline;
    gap: 10px;
    margin-bottom: 4px;
    font-weight: 600;
  }
  .group {
    color: var(--f-secondary);
    font-weight: 400;
  }
  .reset {
    color: var(--f-link, var(--f-focus));
    font-size: 12px;
    font-weight: 400;
    text-decoration: underline;
    text-underline-offset: 2px;
  }
  .desc {
    margin: 0 0 8px;
    color: var(--f-secondary);
    max-width: 68ch;
  }
  .check {
    display: flex;
    align-items: flex-start;
    gap: 8px;
    color: var(--f-secondary);
    max-width: 68ch;
  }
  .check input {
    margin: 2px 0 0;
    accent-color: var(--f-signal);
  }
  select,
  input[type="number"],
  .text {
    height: 28px;
    padding: 0 8px;
    border: 1px solid var(--f-card-edge, var(--f-chrome-edge));
    border-radius: 3px;
    background: var(--f-paper);
    color: var(--f-text);
    font: inherit;
  }
  select {
    min-width: 240px;
  }
  select option {
    background: var(--f-paper);
    color: var(--f-text);
  }
  input[type="number"] {
    width: 96px;
  }
  .text {
    width: min(520px, 100%);
  }
  .text.mono {
    font-family: var(--f-code-font);
    font-size: 12px;
  }
  .num {
    display: inline-flex;
    align-items: center;
    gap: 6px;
  }
  .unit {
    color: var(--f-secondary);
  }
  select:focus-visible,
  input[type="number"]:focus-visible,
  .text:focus-visible {
    outline-offset: 0;
  }
</style>

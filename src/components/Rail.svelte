<script lang="ts">
  import Icon from "../lib/ui/Icon.svelte";
  import type { IconName } from "../lib/ui/icons";
  import { layout, toggleSidebar, pickTheme, type SideView } from "../lib/app.svelte";
  import { run } from "../lib/commands/registry.svelte";
  import { changeCount, git } from "../lib/git/git.svelte";

  const top: { view: SideView; icon: IconName; label: string; key: string; badge?: number }[] = $derived([
    { view: "explorer", icon: "explorer", label: "Explorer", key: "Ctrl+Shift+E" },
    { view: "inquire", icon: "inquire", label: "Inquire", key: "Ctrl+Shift+F" },
    { view: "scm", icon: "scm", label: "Source control", key: "Ctrl+Shift+G", badge: git.status ? changeCount() : 0 },
    { view: "sessions", icon: "sessions", label: "Sessions", key: "" },
  ]);

  const isActive = (v: SideView) => layout.sidebarVisible && layout.view === v;
</script>

<nav class="rail" aria-label="Views">
  <div role="tablist" aria-orientation="vertical">
    {#each top as item}
      <button
        role="tab"
        aria-selected={isActive(item.view)}
        class:on={isActive(item.view)}
        title={item.key ? `${item.label} (${item.key})` : item.label}
        aria-label={item.badge ? `${item.label}, ${item.badge} changes` : item.label}
        onclick={() => toggleSidebar(item.view)}
      >
        <Icon name={item.icon} size={21} />
        {#if item.badge}<span class="badge tabular">{item.badge}</span>{/if}
      </button>
    {/each}
  </div>
  <div class="bottom">
    <button title="Colour theme (Ctrl+K Ctrl+T)" aria-label="Colour theme" onclick={pickTheme}><Icon name="themes" size={20} /></button>
    <button title="Settings (Ctrl+,)" aria-label="Settings" onclick={() => run("pref.settings")}><Icon name="settings" size={20} /></button>
  </div>
</nav>

<style>
  .rail {
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    width: var(--f-rail-w);
    background: var(--f-chrome);
    padding: 4px 0 6px;
  }
  [role="tablist"],
  .bottom {
    display: flex;
    flex-direction: column;
    gap: 2px;
  }
  button {
    position: relative;
    width: var(--f-rail-w);
    height: 42px;
    display: grid;
    place-items: center;
    color: var(--f-chrome-dim);
  }
  button:hover,
  button.on {
    color: var(--f-chrome-fg);
  }
  button.on::before {
    content: "";
    position: absolute;
    left: 0;
    top: 9px;
    bottom: 9px;
    width: 3px;
    border-radius: 0 2px 2px 0;
    background: var(--f-signal);
  }
  button:focus-visible {
    outline-offset: -3px;
  }
  .badge {
    position: absolute;
    right: 7px;
    top: 7px;
    min-width: 15px;
    height: 15px;
    padding: 0 4px;
    border-radius: 8px;
    background: var(--f-badge-bg);
    color: var(--f-badge-fg);
    font-size: 10px;
    font-weight: 700;
    line-height: 15px;
  }
</style>

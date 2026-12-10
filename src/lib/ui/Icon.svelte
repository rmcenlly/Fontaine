<script lang="ts">
  import { icons, type IconName } from "./icons";

  let { name, size = 18, stroke = 1.6 }: { name: IconName; size?: number; stroke?: number } = $props();
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width={stroke}
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
  focusable="false"
>
  {#each icons[name] as [tag, attrs]}
    <svelte:element this={tag} {...attrs} />
  {/each}
</svg>

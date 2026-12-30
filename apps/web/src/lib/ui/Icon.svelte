<script lang="ts">
  import { type IconName, ICONS } from './icons'

  type Props = { name?: IconName; paths?: string[]; size?: number }

  let { name, paths = [], size = 16 }: Props = $props()
</script>

<svg
  width={size}
  height={size}
  viewBox="0 0 24 24"
  fill="none"
  stroke="currentColor"
  stroke-width="1.8"
  stroke-linecap="round"
  stroke-linejoin="round"
  aria-hidden="true"
>
  {#if name}
    {@html ICONS[name]}
  {:else}
    {#each paths as path, index (index)}<path d={path} />{/each}
  {/if}
</svg>

<style>
  svg {
    flex: none;
    display: block;
  }
</style>

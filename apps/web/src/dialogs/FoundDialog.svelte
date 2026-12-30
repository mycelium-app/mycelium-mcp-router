<script lang="ts">
  import { dialogs } from '../lib/dialogs.svelte'
  import Dialog from '../lib/ui/Dialog.svelte'
  import type { Found } from '../lib/wire'

  let { name, items }: { name: string; items: Found['items'] } = $props()
</script>

<Dialog title="{name} is connected" width={480} onclose={dialogs.close} onsubmit={dialogs.close}>
  <ul>
    {#each items as item, index (index)}
      <li><span>{item.name}</span><span class="mut">{item.note}</span></li>
    {/each}
  </ul>
  {#snippet actions()}<button type="submit" class="button main">Done</button>{/snippet}
</Dialog>

<style>
  ul {
    list-style: none;
    padding: 0;
  }

  li {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 12px;
    align-items: center;
    min-height: 36px;
    overflow-wrap: anywhere;
  }
</style>

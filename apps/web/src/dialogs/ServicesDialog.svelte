<script lang="ts">
  import { dialogs } from '../lib/dialogs.svelte'
  import { home } from '../lib/home.svelte'
  import Dialog from '../lib/ui/Dialog.svelte'
  import Icon from '../lib/ui/Icon.svelte'
</script>

<Dialog title="Add an account" width={480} onclose={dialogs.close} onsubmit={() => undefined}>
  <div class="services">
    {#each home.services as { id, title, icon } (id)}
      <button type="button" onclick={() => dialogs.open({ kind: 'connect', service: id })}>
        <Icon paths={icon.paths} />{title}
      </button>
    {/each}
  </div>
  {#snippet actions()}
    <button type="button" class="button" onclick={dialogs.close}>Cancel</button>
  {/snippet}
</Dialog>

<style>
  .services {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 8px;
  }

  .services button {
    display: flex;
    align-items: center;
    gap: 10px;
    height: 44px;
    padding: 0 12px;
    border-radius: 8px;
    background: var(--control);
  }

  .services button:hover {
    background: var(--control-hover);
  }

  .services :global(svg) {
    color: var(--soft);
  }
</style>

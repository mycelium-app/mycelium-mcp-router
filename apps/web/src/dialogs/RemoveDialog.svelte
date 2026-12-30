<script lang="ts">
  import { untrack } from 'svelte'

  import { remove } from '../lib/actions'
  import { dialogs } from '../lib/dialogs.svelte'
  import { counted } from '../lib/format'
  import { rules } from '../lib/rules.svelte'
  import Dialog from '../lib/ui/Dialog.svelte'
  import type { Account } from '../lib/wire'

  let { account }: { account: Account } = $props()

  const removed = untrack(() => account)
  const count = $derived(account.mentions ? rules.all.length : 0)

  function confirm(): void {
    dialogs.close()
    remove(removed)
  }
</script>

<Dialog title="Remove {removed.name}?" onclose={dialogs.close} onsubmit={confirm}>
  <p>
    {#if count > 0}
      Chats lose its tools, and its login and {counted(count, 'mention rule')} are deleted here.
    {:else}
      Chats lose its tools, and its login is deleted here.
    {/if}
  </p>
  {#snippet actions()}
    <button type="button" class="button" onclick={dialogs.close}>Cancel</button>
    <button type="submit" class="button main">Remove</button>
  {/snippet}
</Dialog>

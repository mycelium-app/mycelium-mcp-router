<script lang="ts">
  import { untrack } from 'svelte'

  import { disconnect } from '../lib/actions'
  import { dialogs } from '../lib/dialogs.svelte'
  import { counted } from '../lib/format'
  import Dialog from '../lib/ui/Dialog.svelte'
  import type { ConnectedApp } from '../lib/wire'

  let { app }: { app: ConnectedApp } = $props()

  const disconnected = untrack(() => app)
  const { name, network, mentionRules: count } = disconnected

  function confirm(): void {
    dialogs.close()
    disconnect(disconnected)
  }
</script>

<Dialog title="Disconnect {name}?" onclose={dialogs.close} onsubmit={confirm}>
  <p>
    {network ? 'Its chats lose' : 'It loses'} all accounts here{count > 0
      ? `, and ${counted(count, 'mention rule stops', 'mention rules stop')}`
      : ''}.
  </p>
  {#snippet actions()}
    <button type="button" class="button" onclick={dialogs.close}>Cancel</button>
    <button type="submit" class="button main">Disconnect</button>
  {/snippet}
</Dialog>

<script lang="ts">
  import { dialogs } from '../lib/dialogs.svelte'
  import { home } from '../lib/home.svelte'
  import AccountDialog from './AccountDialog.svelte'
  import DisconnectDialog from './DisconnectDialog.svelte'
  import FoundDialog from './FoundDialog.svelte'
  import RemoveDialog from './RemoveDialog.svelte'
  import RuleDialog from './RuleDialog.svelte'
  import ServicesDialog from './ServicesDialog.svelte'
</script>

{#if dialogs.current}
  {const dialog = $derived(dialogs.current)}
  {#key dialog}
    {#if dialog.kind === 'choose-service'}
      <ServicesDialog />
    {:else if dialog.kind === 'connect'}
      {const service = $derived(home.service(dialog.service))}
      {#if service}<AccountDialog {service} />{/if}
    {:else if dialog.kind === 'edit'}
      {const account = $derived(home.account(dialog.id))}
      {const service = $derived(home.service(account?.kind ?? ''))}
      {#if service && account}
        <AccountDialog {service} {account} isReplacing={dialog.isReplacing} />
      {/if}
    {:else if dialog.kind === 'found'}
      <FoundDialog name={dialog.name} items={dialog.items} />
    {:else if dialog.kind === 'remove'}
      {const account = $derived(home.account(dialog.id))}
      {#if account}<RemoveDialog {account} />{/if}
    {:else if dialog.kind === 'disconnect'}
      {const app = $derived(home.app(dialog.id))}
      {#if app}<DisconnectDialog {app} />{/if}
    {:else}
      <RuleDialog accountId={dialog.accountId} id={dialog.id} />
    {/if}
  {/key}
{/if}

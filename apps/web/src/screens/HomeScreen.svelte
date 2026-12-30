<script lang="ts">
  import { MCP_PATH } from '../lib/constants'
  import { dialogs } from '../lib/dialogs.svelte'
  import { dayOf, hostOf, usedOf } from '../lib/format'
  import { home } from '../lib/home.svelte'
  import CopyField from '../lib/ui/CopyField.svelte'
  import Icon from '../lib/ui/Icon.svelte'
  import Menu from '../lib/ui/Menu.svelte'
  import type { Account } from '../lib/wire'
  import Column from './Column.svelte'

  function stateOf(account: Account): { text: string; tone: string } {
    const { status, tokenExpiresAt, signedInAs, signedInAt, address } = account
    const expiry = tokenExpiresAt ? dayOf(tokenExpiresAt) : ''

    if (status === 'off') {
      return { text: 'Turned off', tone: 'mut' }
    }

    if (status === 'needs_sign_in') {
      return { text: signedInAt ? 'Sign in again' : 'Not signed in', tone: 'bad' }
    }

    if (status === 'expired') {
      return { text: `Token expired ${expiry}`, tone: 'bad' }
    }

    if (status === 'login_refused') {
      return { text: 'Login refused', tone: 'bad' }
    }

    return status === 'expires_soon'
      ? { text: `Token expires ${expiry}`, tone: 'warn' }
      : { text: signedInAs ?? account.account ?? hostOf(address), tone: 'mut' }
  }
</script>

{#snippet addButton()}
  <button type="button" class="button main" onclick={() => dialogs.open({ kind: 'choose-service' })}>
    <Icon name="add" />Add an account
  </button>
{/snippet}

<svelte:head><title>MCP router</title></svelte:head>

<Column>
  <div class="heading">
    <h1>Accounts</h1>
    {#if home.accounts.length > 0}{@render addButton()}{/if}
  </div>
  {#if home.accounts.length > 0}
    <ul>
      {#each home.accounts as account (account.id)}
        {const service = $derived(home.service(account.kind))}
        {const state = $derived(stateOf(account))}
        <li>
          <a
            class={['row', 'account', { pending: home.accountChanges.isPending(account.id) }]}
            href="/accounts/{account.id}"
          >
            <Icon paths={service?.icon.paths} />
            <span>{account.name}</span>
            <span class="mut service">{service?.title}</span>
            <span class="{state.tone} state">{state.text}</span>
            <Icon name="right" />
          </a>
        </li>
      {/each}
    </ul>
  {:else}
    <div class="first">
      <span class="mut">No accounts yet</span>
      {@render addButton()}
    </div>
  {/if}

  <div class="heading apps"><h1>Connected apps</h1></div>
  {#if home.apps.length > 0}
    <ul>
      {#each home.apps as app (app.id)}
        <li class="row app">
          <Icon name="app" />
          <span class="whole">{app.name}</span>
          <span class="mut service">
            {app.lastUsedAt ? `Used ${usedOf(app.lastUsedAt)}` : 'Not used yet'}
          </span>
          <Menu
            label="More for {app.name}"
            items={[
              {
                label: 'Disconnect',
                icon: 'power',
                isDanger: true,
                run: () => dialogs.open({ kind: 'disconnect', id: app.id }),
              },
            ]}
          >
            <Icon name="more" />
          </Menu>
        </li>
      {/each}
    </ul>
  {:else}
    <p class="mut hint">Add this address as an MCP server in Mycelium Runtime</p>
    <div class="address">
      <CopyField label="Address" hasLabel={false} value="{location.origin}{MCP_PATH}" />
    </div>
  {/if}
</Column>

<style>
  .heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 32px;
    margin-bottom: 4px;
  }

  .apps {
    margin-top: 30px;
  }

  ul {
    list-style: none;
    padding: 0;
  }

  .row {
    display: grid;
    align-items: center;
    gap: 14px;
    min-height: 46px;
    margin: 0 -10px;
    padding: 0 10px;
    border-radius: 8px;
  }

  .row > span {
    min-width: 0;
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .row > .whole {
    white-space: normal;
    overflow-wrap: anywhere;
  }

  .row > :global(svg) {
    color: var(--mut);
  }

  .account {
    grid-template-columns: 18px minmax(0, 1fr) 130px 230px 18px;
  }

  .account:hover {
    background: var(--hover);
  }

  .app {
    grid-template-columns: 18px minmax(0, 1fr) 130px 32px;
  }

  .first {
    display: grid;
    justify-items: start;
    gap: 14px;
    padding: 26px 0 10px;
  }

  .hint {
    padding: 8px 0;
  }

  .address {
    max-width: 460px;
  }

  @media (max-width: 600px) {
    .account,
    .app {
      grid-template-columns: 18px minmax(0, 1fr) 18px;
      row-gap: 0;
      padding-block: 7px;
    }

    .app {
      grid-template-columns: 18px minmax(0, 1fr) 32px;
    }

    .service {
      display: none;
    }

    .state {
      grid-column: 2;
      grid-row: 2;
      font-size: 13px;
    }

    .state:empty {
      display: none;
    }

    .row > :global(:last-child) {
      grid-column: 3;
      grid-row: 1;
    }
  }
</style>

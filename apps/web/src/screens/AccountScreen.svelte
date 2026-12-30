<script lang="ts">
  import { signInTo, turn } from '../lib/actions'
  import { dialogs } from '../lib/dialogs.svelte'
  import { dayOf, daysLeft, momentOf } from '../lib/format'
  import { home } from '../lib/home.svelte'
  import FieldError from '../lib/ui/FieldError.svelte'
  import Icon from '../lib/ui/Icon.svelte'
  import type { IconName } from '../lib/ui/icons'
  import Menu from '../lib/ui/Menu.svelte'
  import type { Account } from '../lib/wire'
  import Column from './Column.svelte'
  import MentionRules from './MentionRules.svelte'

  let { id }: { id: string } = $props()

  const shown = $derived(home.account(id))
  const service = $derived(home.service(shown?.kind ?? ''))
  const secret = $derived(
    service?.rows
      .flat()
      .find((field) => field.kind === 'secret')
      ?.label.toLowerCase()
      .match(/key|password/)?.[0] ?? 'token',
  )
  const isPending = $derived(home.accountChanges.isPending(id))

  function statusOf(account: Account): { text: string; tone: string; icon: IconName } {
    const { status, tokenExpiresAt } = account

    if (status === 'off') {
      return { text: 'Turned off', tone: 'mut', icon: 'power' }
    }

    if (status === 'needs_sign_in') {
      return { text: 'Not signed in', tone: 'bad', icon: 'warning' }
    }

    if (status === 'expired') {
      return { text: 'Expired', tone: 'bad', icon: 'warning' }
    }

    if (status === 'login_refused') {
      return { text: 'Login refused', tone: 'bad', icon: 'warning' }
    }

    return status === 'expires_soon'
      ? { text: `Expires ${daysLeft(tokenExpiresAt ?? '')}`, tone: 'warn', icon: 'warning' }
      : { text: 'Connected', tone: 'ok', icon: 'check' }
  }

  function detailsOf(account: Account): { label: string; value: string }[] {
    const { facts, tokenExpiresAt, lastUsedAt, mentions } = account

    return [
      ...facts,
      ...(tokenExpiresAt ? [{ label: 'Token expires', value: dayOf(tokenExpiresAt) }] : []),
      ...(lastUsedAt ? [{ label: 'Last call', value: momentOf(lastUsedAt) }] : []),
      ...(mentions?.lastAt ? [{ label: 'Last mention', value: momentOf(mentions.lastAt) }] : []),
    ]
  }
</script>

<svelte:head><title>{shown?.name ?? 'MCP router'}</title></svelte:head>

{#if shown}
  {const status = $derived(statusOf(shown))}
  {const problem = $derived(shown.enabled ? (shown.lastError ?? shown.mentions?.error) : null)}
  <Column>
    <a class="back" href="/"><Icon name="left" />Accounts</a>
    <div class={['heading', { pending: isPending }]}>
      <h1>{shown.name}</h1>
      <span class="mut service">{service?.title}</span>
      <span class="{status.tone} status"><Icon name={status.icon} />{status.text}</span>
      {#if shown.action === 'sign_in'}
        <button type="button" class="button main" onclick={() => signInTo(id)}>Sign in</button>
      {:else if shown.action === 'replace_login'}
        <button
          type="button"
          class="button main"
          onclick={() => dialogs.open({ kind: 'edit', id, isReplacing: true })}
        >
          Replace {secret}
        </button>
      {/if}
      <Menu
        label="More for {shown.name}"
        items={[
          { label: 'Edit', icon: 'edit', run: () => dialogs.open({ kind: 'edit', id }) },
          {
            label: shown.enabled ? 'Turn off' : 'Turn on',
            icon: 'power',
            run: () => turn(shown, !shown.enabled),
          },
          {
            label: 'Remove',
            icon: 'trash',
            isDanger: true,
            run: () => dialogs.open({ kind: 'remove', id }),
          },
        ]}
      >
        <Icon name="more" />
      </Menu>
    </div>
    {#if problem}<div class="problem"><FieldError text={problem} /></div>{/if}
    <dl>
      {#each detailsOf(shown) as { label, value } (label)}
        <div>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      {/each}
    </dl>
    {#if shown.mentions}<MentionRules accountId={id} />{/if}
  </Column>
{/if}

<style>
  .back {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    height: 32px;
    margin: -8px 0 6px -6px;
    padding: 0 8px 0 4px;
    border-radius: 7px;
    color: var(--mut);
    font-size: 13px;
  }

  .back:hover {
    background: var(--hover);
    color: var(--fg);
  }

  .heading {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 12px;
  }

  h1 {
    min-width: 0;
    overflow-wrap: anywhere;
  }

  .status {
    display: flex;
    align-items: center;
    gap: 7px;
    margin-left: auto;
    white-space: nowrap;
  }

  .problem {
    margin-top: 12px;
  }

  dl {
    margin-top: 16px;
  }

  dl div {
    display: grid;
    grid-template-columns: 200px minmax(0, 1fr);
    align-items: center;
    min-height: 38px;
  }

  dt {
    color: var(--mut);
  }

  dd {
    margin: 0;
    overflow-wrap: anywhere;
  }

  @media (max-width: 600px) {
    dl div {
      grid-template-columns: 128px minmax(0, 1fr);
    }
  }
</style>

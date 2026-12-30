<script lang="ts">
  import { api, messageOf } from '../lib/api'
  import { router } from '../lib/router.svelte'
  import FieldError from '../lib/ui/FieldError.svelte'
  import type { AuthorizationDetails } from '../lib/wire'
  import Middle from './Middle.svelte'

  let details = $state.raw<AuthorizationDetails>()
  let refusal = $state<string>()
  let error = $state<string>()
  let busy = $state<'allow' | 'cancel'>()

  const request = Object.fromEntries(router.query)

  async function load(): Promise<void> {
    try {
      details = await api.get<AuthorizationDetails>(`/api/oauth/authorization?${router.query}`)
    } catch (problem) {
      refusal = messageOf(problem)
    }
  }

  async function answer(allow: boolean): Promise<void> {
    busy = allow ? 'allow' : 'cancel'
    error = undefined

    try {
      const { address } = await api.post<{ address: string }>('/api/oauth/authorization', { request, allow })
      location.assign(address)
    } catch (problem) {
      error = messageOf(problem)
      busy = undefined
    }
  }

  void load()
</script>

{#if refusal}
  <Middle title="This app cannot connect"><p role="alert">{refusal}</p></Middle>
{:else if details}
  <Middle title="Allow {details.appName}?">
    <div class="about">
      {#if details.isRuntime}
        <p>
          Its chats can read and change things in your accounts here, also in accounts you add later. What
          each group may do is set in Mycelium Runtime.
        </p>
      {:else}
        <p>It can read and change things in your accounts here, also in accounts you add later.</p>
      {/if}
      <dl>
        {#if details.machines.length > 0}
          <dt>{details.machines.length === 1 ? 'Machine' : 'Machines'}</dt>
          <dd>{details.machines.join(', ')}</dd>
        {:else}
          <dt>Returns to</dt>
          <dd>{details.returnsTo}</dd>
        {/if}
      </dl>
    </div>
    {#if error}<FieldError text={error} />{/if}
    <div class="actions">
      <button type="button" class="button" aria-busy={busy === 'cancel'} onclick={() => answer(false)}>
        Cancel
      </button>
      <button type="button" class="button main" aria-busy={busy === 'allow'} onclick={() => answer(true)}>
        Allow
      </button>
    </div>
  </Middle>
{/if}

<style>
  .about {
    display: grid;
    gap: 12px;
    color: var(--soft);
  }

  dl {
    display: grid;
    grid-template-columns: 120px minmax(0, 1fr);
    align-items: center;
    min-height: 38px;
  }

  dt {
    color: var(--mut);
  }

  dd {
    margin: 0;
  }

  .actions {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
  }
</style>

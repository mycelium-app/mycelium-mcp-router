<script lang="ts">
  import { tick, untrack } from 'svelte'

  import { api, ApiError, messageOf } from '../lib/api'
  import { dialogs } from '../lib/dialogs.svelte'
  import { home } from '../lib/home.svelte'
  import { rules } from '../lib/rules.svelte'
  import Dialog from '../lib/ui/Dialog.svelte'
  import FieldError from '../lib/ui/FieldError.svelte'
  import Icon from '../lib/ui/Icon.svelte'
  import Picker from '../lib/ui/Picker.svelte'
  import Segments from '../lib/ui/Segments.svelte'
  import Select from '../lib/ui/Select.svelte'
  import type { Named, Person } from '../lib/wire'

  let { accountId, id }: { accountId: string; id?: string | undefined } = $props()

  const DIRECT = 'direct'
  const edited = untrack(() => rules.all.find((rule) => rule.id === id))
  const runtimes = $derived(home.apps.filter((app) => app.network !== null))
  const path = $derived(`/api/accounts/${accountId}`)

  let servers = $state.raw<Named[]>([])
  let isListed = $state(false)
  let place = $state(edited && (edited.server?.id ?? DIRECT))
  let channels = $state.raw<Named[]>(edited?.channels ?? [])
  let who = $state<'people' | 'anyone'>(edited && !edited.people ? 'anyone' : 'people')
  let people = $state.raw<Person[]>(edited?.people ?? [])
  let appId = $state(edited?.app.id ?? untrack(() => (runtimes.length === 1 ? runtimes[0]?.id : undefined)))
  let groupId = $state(edited?.group.id)
  let errors = $state<Record<string, string>>({})
  let isBusy = $state(false)
  let content = $state<HTMLElement>()
  let channelList: Promise<Named[]> | undefined

  const isDirect = $derived(place === DIRECT)
  const groups = $derived(home.app(appId ?? '')?.groups ?? [])

  function choosePlace(value: string): void {
    place = value
    channels = []
    people = []
    channelList = undefined
  }

  async function findChannels(query: string): Promise<Named[]> {
    channelList ??= api
      .get<{ channels: Named[] }>(`${path}/servers/${encodeURIComponent(place ?? '')}/channels`)
      .then((found) => found.channels.map((channel) => ({ ...channel, name: `#${channel.name}` })))

    try {
      const found = await channelList

      return found.filter(({ name }) => name.toLowerCase().includes(query.toLowerCase()))
    } catch (error) {
      channelList = undefined
      throw error
    }
  }

  async function findPeople(query: string): Promise<(Person & { note: string })[]> {
    if (!query) {
      return people.map((person) => ({ ...person, note: person.username }))
    }

    const from = isDirect || !place ? path : `${path}/servers/${encodeURIComponent(place)}`
    const { people: found } = await api.get<{ people: Person[] }>(
      `${from}/people?query=${encodeURIComponent(query)}`,
    )

    return found.map((person) => ({ ...person, note: person.username }))
  }

  async function load(): Promise<void> {
    try {
      servers = (await api.get<{ servers: Named[] }>(`${path}/servers`)).servers
      isListed = true
    } catch (error) {
      errors = { ...errors, place: messageOf(error) }
    }
  }

  function check(): Record<string, string> {
    const found: Record<string, string> = {}

    if (!place) {
      found['place'] = 'Choose where the mentions come from.'
    }

    if (who === 'people' && people.length === 0) {
      found['people'] = 'Choose at least one person, or Anyone.'
    }

    if (!appId) {
      found['app'] = runtimes.length > 0 ? 'Choose an app.' : 'Connect Mycelium Runtime to this router first.'
    } else if (!groups.some((group) => group.id === groupId)) {
      found['group'] = 'Choose a group.'
    }

    return found
  }

  async function submit(): Promise<void> {
    if (isBusy) {
      return
    }

    errors = check()

    if (Object.keys(errors).length === 0) {
      isBusy = true

      const known = [...servers, ...(edited?.server ? [edited.server] : [])]

      try {
        await rules.save(
          {
            server: isDirect ? null : (known.find((server) => server.id === place) ?? null),
            channels:
              isDirect || channels.length === 0
                ? null
                : channels.map((channel) => ({ id: channel.id, name: channel.name.replace(/^#/, '') })),
            people:
              who === 'anyone'
                ? null
                : people.map(({ id: person, name, username }) => ({ id: person, name, username })),
            appId: appId ?? '',
            groupId: groupId ?? '',
          },
          id,
        )
        dialogs.close()
      } catch (error) {
        errors = { general: messageOf(error) }

        if (error instanceof ApiError && error.code === 'group_missing') {
          errors = { group: error.message }
        }
      } finally {
        isBusy = false
      }
    }

    await tick()
    content?.querySelector<HTMLElement>('button.invalid, .invalid button:last-child')?.focus()
  }

  if (edited?.channels) {
    channels = edited.channels.map((channel) => ({ ...channel, name: `#${channel.name}` }))
  }

  void load()
</script>

<Dialog title="Mention rule" width={480} onclose={dialogs.close} onsubmit={submit}>
  <div bind:this={content} class="fields">
    {#if errors['general']}<FieldError text={errors['general']} />{/if}
    <Select
      label="Where"
      value={place}
      chosen={edited?.server?.name}
      options={[
        ...servers.map((server) => ({ value: server.id, label: server.name })),
        ...(isListed ? [{ value: DIRECT, label: 'Direct messages' }] : []),
      ]}
      empty="Loading"
      error={errors['place']}
      onchange={choosePlace}
    />
    {#if place && !isDirect}
      <Picker
        label="Channels"
        everything="All channels"
        isEverything={channels.length === 0}
        chosen={channels}
        find={findChannels}
        onchange={(chosen) => (channels = chosen)}
      />
    {/if}
    <Segments
      label="Who can start it"
      value={who}
      options={[
        { value: 'people', label: 'Chosen people' },
        { value: 'anyone', label: 'Anyone' },
      ]}
      onchange={(value) => (who = value)}
    />
    {#if who === 'people'}
      <Picker
        label="People"
        prompt="Type a name"
        chosen={people}
        error={errors['people']}
        find={findPeople}
        onchange={(chosen) => (people = chosen as Person[])}
      />
    {:else}
      <p class="warning warn">
        <Icon name="warning" />
        <span>
          {isDirect
            ? 'Everyone who can write to this account can start chats and use up your usage.'
            : 'Everyone in these channels can start chats and use up your usage.'}
        </span>
      </p>
    {/if}
    <div class="two">
      <Select
        label="App"
        value={appId}
        chosen={edited?.app.name}
        options={runtimes.map((app) => ({ value: app.id, label: app.name }))}
        empty="No Runtime is connected"
        error={errors['app']}
        onchange={(value) => {
          appId = value
          groupId = undefined
        }}
      />
      <Select
        label="Starts a chat in"
        value={groupId}
        chosen={edited?.group.name}
        options={groups.map((group) => ({ value: group.id, label: group.name }))}
        empty={appId ? 'This app has not sent its groups yet' : 'Choose an app first'}
        error={errors['group']}
        onchange={(value) => (groupId = value)}
      />
    </div>
  </div>
  {#snippet actions()}
    <button type="button" class="button" onclick={dialogs.close}>Cancel</button>
    <button type="submit" class="button main" aria-busy={isBusy}>{edited ? 'Save' : 'Add rule'}</button>
  {/snippet}
</Dialog>

<style>
  .fields {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }

  .two {
    display: grid;
    grid-template-columns: repeat(2, minmax(0, 1fr));
    gap: 12px;
    align-items: end;
  }

  @media (max-width: 400px) {
    .two {
      grid-template-columns: minmax(0, 1fr);
    }
  }

  .warning {
    display: flex;
    gap: 8px;
  }

  .warning :global(svg) {
    margin-top: 3px;
  }
</style>

<script lang="ts">
  import { tick, untrack } from 'svelte'

  import { signInTo } from '../lib/actions'
  import { api, ApiError, messageOf } from '../lib/api'
  import { dialogs } from '../lib/dialogs.svelte'
  import { home } from '../lib/home.svelte'
  import { notices } from '../lib/notices.svelte'
  import CopyField from '../lib/ui/CopyField.svelte'
  import DateField from '../lib/ui/DateField.svelte'
  import Dialog from '../lib/ui/Dialog.svelte'
  import FieldError from '../lib/ui/FieldError.svelte'
  import Icon from '../lib/ui/Icon.svelte'
  import Select from '../lib/ui/Select.svelte'
  import TextField from '../lib/ui/TextField.svelte'
  import type { Account, CheckedLogin, Field, SavedApps, ServiceDescription } from '../lib/wire'

  type Props = { service: ServiceDescription; account?: Account; isReplacing?: boolean | undefined }

  let { service, account, isReplacing = false }: Props = $props()

  const NEW_APP = 'new'
  const OWN_KEYS = new Set(['name', 'address', 'account', 'secret', 'tokenExpiresAt'])
  const edited = untrack(() => account)
  const canChangeLogin = untrack(() => service.canChangeLogin || !edited)
  const rows = untrack(() =>
    service.rows
      .map((row) => row.filter(({ key }) => canChangeLogin || key === 'name' || key === 'tokenExpiresAt'))
      .filter((row) => row.length > 0),
  )
  const fields = rows.flat()
  const replaced = untrack(() =>
    isReplacing ? fields.find(({ kind }) => kind === 'secret')?.key : undefined,
  )
  const initial = Object.fromEntries(fields.map((field) => [field.key, initialOf(field)]))

  let values = $state({ ...initial })
  let errors = $state<Record<string, string>>({})
  let isBusy = $state(false)
  let saved = $state.raw<SavedApps>()
  let app = $state(NEW_APP)
  let content = $state<HTMLElement>()

  const isReusing = $derived(app !== NEW_APP)
  const general = $derived(
    Object.entries(errors)
      .filter(([key]) => !fields.some((field) => field.key === key))
      .map(([, message]) => message)
      .join(' '),
  )

  function initialOf({ key, kind, default: usual }: Field): string {
    if (!edited || kind === 'secret') {
      return usual ?? ''
    }

    if (key === 'tokenExpiresAt') {
      return isReplacing ? '' : (edited.tokenExpiresAt?.slice(0, 10) ?? '')
    }

    const value = OWN_KEYS.has(key) ? edited[key as 'name' | 'address' | 'account'] : edited.settings[key]

    return value === undefined || value === null ? (usual ?? '') : String(value)
  }

  function labelOf({ key, label, labelWhen, kind }: Field): string {
    const shown = labelWhen?.labels[values[labelWhen.field] ?? ''] ?? label

    return edited && kind === 'secret' && key !== replaced ? `${shown} (leave empty to keep it)` : shown
  }

  function missingIn({ key, kind, missing }: Field): string | undefined {
    if (values[key]?.trim() || (isReusing && key !== 'name')) {
      return undefined
    }

    if (edited && kind === 'secret') {
      return key === replaced ? (missing ?? undefined) : undefined
    }

    return missing ?? (edited && key === 'name' ? 'Enter a name' : undefined)
  }

  function settingsOf(): Record<string, string | number> {
    return Object.fromEntries(
      fields
        .filter(({ key, kind }) => !OWN_KEYS.has(key) && !(kind === 'secret' && !values[key]))
        .map(({ key, kind }) => {
          const value = values[key]?.trim() ?? ''

          return [key, kind === 'port' && /^\d+$/.test(value) ? Number(value) : value]
        }),
    )
  }

  const expiryOf = () => (values['tokenExpiresAt'] ? `${values['tokenExpiresAt']}T00:00:00Z` : null)

  async function add(): Promise<void> {
    const { name, address, account: username, secret } = values
    const created = await api.post<Account & CheckedLogin>('/api/accounts', {
      kind: service.id,
      name,
      tokenExpiresAt: expiryOf(),
      ...(isReusing ? { sameAppAs: app } : { address, account: username, secret, settings: settingsOf() }),
    })

    if (service.signIn) {
      await signInTo(created.id)

      return
    }

    await home.refresh()

    if (created.found && created.found.items.length > 0) {
      dialogs.open({ kind: 'found', name: created.name, items: created.found.items })
    } else {
      dialogs.close()
    }
  }

  async function change(id: string): Promise<void> {
    const isChanged = ({ key }: Field) => values[key] !== initial[key]
    const changesLogin = fields.some(
      (field) => isChanged(field) && field.key !== 'name' && field.key !== 'tokenExpiresAt',
    )
    const { name, address, account: username, secret } = values
    const hasSettings = fields.some(({ key }) => !OWN_KEYS.has(key))

    await api.patch(`/api/accounts/${id}`, {
      name,
      ...(fields.some((field) => field.key === 'tokenExpiresAt' && (isReplacing || isChanged(field))) && {
        tokenExpiresAt: expiryOf(),
      }),
      ...(changesLogin && {
        address: address || undefined,
        account: username || undefined,
        secret: secret || undefined,
        settings: hasSettings ? settingsOf() : undefined,
      }),
    })
    await home.refresh()
    dialogs.close()
  }

  async function submit(): Promise<void> {
    if (isBusy) {
      return
    }

    errors = Object.fromEntries(
      fields.flatMap((field) => {
        const missing = missingIn(field)

        return missing ? [[field.key, `${missing}.`]] : []
      }),
    )

    if (Object.keys(errors).length === 0) {
      isBusy = true

      try {
        await (edited ? change(edited.id) : add())
      } catch (error) {
        const refused = error instanceof ApiError ? error.errors : []

        errors =
          refused.length > 0
            ? Object.fromEntries(refused.map(({ field, message }) => [field, message]))
            : { general: messageOf(error) }
      } finally {
        isBusy = false
      }
    }

    await tick()
    content?.querySelector<HTMLElement>('[aria-invalid], .invalid')?.focus()
  }

  $effect(() => {
    if (service.reusesApps && !edited) {
      api
        .get<SavedApps>(`/api/accounts/apps/${service.id}`)
        .then((found) => (saved = found))
        .catch((error: unknown) => notices.fail(messageOf(error)))
    }
  })
</script>

<Dialog
  title={edited ? `Edit ${edited.name}` : 'Connect'}
  width={480}
  onclose={dialogs.close}
  onsubmit={submit}
>
  {#snippet badge()}
    <span class="service"><Icon paths={service.icon.paths} />{service.title}</span>
  {/snippet}
  <div bind:this={content} class="fields">
    {#if general}<FieldError text={general} />{/if}
    {#each rows as row, index (index)}
      {const shown = $derived(row.filter(({ key }) => key === 'name' || !isReusing))}
      {#if shown.length > 0}
        <div class={['row', { two: row.length === 2, server: row.length === 3 }]}>
          {#each shown as field (field.key)}
            {const label = $derived(labelOf(field))}
            {#if field.kind === 'choice'}
              <Select
                {label}
                spokenLabel={field.spokenLabel}
                value={values[field.key]}
                options={field.options}
                error={errors[field.key]}
                onchange={(value) => (values[field.key] = value)}
              />
            {:else if field.kind === 'date'}
              <DateField
                {label}
                value={values[field.key] ?? ''}
                error={errors[field.key]}
                onchange={(value) => (values[field.key] = value)}
              />
            {:else}
              <TextField
                {label}
                spokenLabel={field.spokenLabel}
                isSecret={field.kind === 'secret'}
                isNumber={field.kind === 'port'}
                error={errors[field.key]}
                bind:value={
                  () => values[field.key] ?? '',
                  (value) => {
                    values[field.key] = value
                  }
                }
              />
            {/if}
          {/each}
        </div>
      {/if}
      {#if index === 0 && service.reusesApps && !edited}
        <Select
          label="OAuth app"
          value={app}
          options={[
            { value: NEW_APP, label: 'New app' },
            ...(saved?.apps ?? []).map(({ accountId, name }) => ({
              value: accountId,
              label: `The app of ${name}`,
            })),
          ]}
          onchange={(value) => (app = value)}
        />
      {/if}
    {/each}
    {#if service.reusesApps && !edited && !isReusing && saved}
      <CopyField label="Redirect address to add to the app" value={saved.callbackAddress} />
    {/if}
  </div>
  {#snippet actions()}
    <button type="button" class="button" onclick={dialogs.close}>Cancel</button>
    <button type="submit" class="button main" aria-busy={isBusy}>
      {edited ? 'Save' : (service.submitLabel ?? 'Check and add')}
    </button>
  {/snippet}
</Dialog>

<style>
  .service {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    height: 24px;
    padding: 0 8px;
    border-radius: 6px;
    background: var(--badge);
    font-size: 12px;
    font-weight: 500;
  }

  .fields {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
  }

  .row {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    align-items: end;
  }

  .two {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .server {
    grid-template-columns: minmax(0, 1fr) 76px 118px;
  }

  @media (max-width: 400px) {
    .server {
      grid-template-columns: repeat(2, minmax(0, 1fr));
    }

    .server > :global(:first-child) {
      grid-column: 1 / -1;
    }
  }
</style>

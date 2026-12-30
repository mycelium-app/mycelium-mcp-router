<script lang="ts">
  import { untrack } from 'svelte'

  import { dialogs } from '../lib/dialogs.svelte'
  import { rules } from '../lib/rules.svelte'
  import FieldError from '../lib/ui/FieldError.svelte'
  import Icon from '../lib/ui/Icon.svelte'
  import Menu from '../lib/ui/Menu.svelte'
  import type { Rule } from '../lib/wire'

  let { accountId }: { accountId: string } = $props()

  const PROBLEMS: Record<NonNullable<Rule['problem']>, string> = {
    group_deleted: 'Starts nothing: this group was deleted',
    mentions_off: 'Starts nothing: mentions are off in this Runtime',
    app_disconnected: 'Starts nothing: this app was disconnected',
  }

  let list = $state<HTMLElement>()
  let dragged = $state<{ id: string; to: number }>()

  const shown = $derived.by(() => {
    const { all } = rules
    const moving = all.find((rule) => rule.id === dragged?.id)

    return moving && dragged ? all.filter((rule) => rule !== moving).toSpliced(dragged.to, 0, moving) : all
  })

  $effect(() => {
    const id = accountId
    untrack(() => rules.open(id))
  })

  function drag(event: PointerEvent): void {
    if (!dragged || !list) {
      return
    }

    const others = [...list.children].filter((_, index) => shown[index]?.id !== dragged?.id)
    const to = others.filter((row) => {
      const { top, height } = row.getBoundingClientRect()

      return top + height / 2 < event.clientY
    }).length

    if (to !== dragged.to) {
      dragged = { ...dragged, to }
    }
  }

  function drop(): void {
    if (dragged && rules.all[dragged.to]?.id !== dragged.id) {
      void rules.move(dragged.id, dragged.to)
    }

    dragged = undefined
  }

  function press(event: KeyboardEvent, id: string, index: number): void {
    const to = { ArrowUp: index - 1, ArrowDown: index + 1 }[event.key]

    if (to !== undefined) {
      event.preventDefault()

      if (to >= 0 && to < rules.all.length) {
        void rules.move(id, to)
      }
    }
  }

  const placeOf = ({ server, channels }: Rule) =>
    server && (channels ? channels.map(({ name }) => `#${name}`).join(', ') : 'All channels')
</script>

<section aria-labelledby="mentions">
  <div class="heading">
    <h2 id="mentions">Mentions</h2>
    <button type="button" class="button" onclick={() => dialogs.open({ kind: 'rule', accountId })}>
      <Icon name="add" />Add a rule
    </button>
  </div>
  {#if rules.error}
    <div class="failed">
      <FieldError text={rules.error} />
      <button type="button" class="button" onclick={rules.load}>Try again</button>
    </div>
  {:else if shown.length > 0}
    <div class="rule names mut" aria-hidden="true">
      <span></span><span>Where</span><span>Who</span><span>Starts a chat in</span><span></span>
    </div>
    <ol bind:this={list}>
      {#each shown as rule, index (rule.id)}
        {const number = $derived(index + 1)}
        <li
          class={['rule', { pending: rules.isPending(rule.id), dragged: dragged?.id === rule.id }]}
          aria-label="Rule {number}"
        >
          <button
            type="button"
            class="icon-button grip"
            aria-label="Move rule {number}"
            onpointerdown={(event) => {
              event.currentTarget.setPointerCapture(event.pointerId)
              dragged = { id: rule.id, to: index }
            }}
            onpointermove={drag}
            onpointerup={drop}
            onpointercancel={() => (dragged = undefined)}
            onkeydown={(event) => press(event, rule.id, index)}
          >
            <Icon name="grip" />
          </button>
          <div>
            {rule.server?.name ?? 'Direct messages'}
            {#if rule.server}<div class="mut">{placeOf(rule)}</div>{/if}
          </div>
          <span class="who">{rule.people?.map(({ name }) => name).join(', ') ?? 'Anyone'}</span>
          <div class="target">
            {rule.group.name}
            <div class="mut">{rule.app.name}</div>
            {#if rule.problem}
              <div class="bad problem"><Icon name="warning" /><span>{PROBLEMS[rule.problem]}</span></div>
            {/if}
          </div>
          <div class="more">
            <Menu
              label="More for rule {number}"
              items={[
                {
                  label: 'Edit',
                  icon: 'edit',
                  run: () => dialogs.open({ kind: 'rule', accountId, id: rule.id }),
                },
                ...(index > 0
                  ? [
                      {
                        label: 'Move up',
                        icon: 'arrow_up' as const,
                        run: () => void rules.move(rule.id, index - 1),
                      },
                    ]
                  : []),
                ...(index < shown.length - 1
                  ? [
                      {
                        label: 'Move down',
                        icon: 'arrow_down' as const,
                        run: () => void rules.move(rule.id, index + 1),
                      },
                    ]
                  : []),
                { label: 'Remove', icon: 'trash', isDanger: true, run: () => rules.remove(rule.id) },
              ]}
            >
              <Icon name="more" />
            </Menu>
          </div>
        </li>
      {/each}
    </ol>
  {:else if rules.isLoaded}
    <p class="mut none">No rules yet</p>
  {/if}
</section>

<style>
  .heading {
    display: flex;
    align-items: center;
    justify-content: space-between;
    min-height: 32px;
    margin: 30px 0 4px;
  }

  h2 {
    font-size: 17px;
    line-height: 27px;
    font-weight: 650;
  }

  ol {
    list-style: none;
    padding: 0;
  }

  .rule {
    display: grid;
    grid-template-columns: 28px minmax(0, 1.3fr) minmax(0, 1fr) minmax(0, 1.5fr) 32px;
    gap: 12px;
    align-items: center;
    min-height: 52px;
    padding: 7px 0;
    overflow-wrap: anywhere;
  }

  .names {
    min-height: 30px;
    padding: 0;
    font-size: 13px;
  }

  .dragged {
    background: var(--raise);
    border-radius: 8px;
  }

  .grip {
    width: 28px;
    cursor: grab;
    touch-action: none;
  }

  .dragged .grip {
    cursor: grabbing;
  }

  .problem {
    display: flex;
    gap: 6px;
    font-size: 13px;
  }

  .problem :global(svg) {
    margin-top: 2px;
  }

  .failed {
    display: grid;
    justify-items: start;
    gap: 10px;
    padding: 8px 0;
  }

  .none {
    padding: 8px 0;
  }

  @media (max-width: 600px) {
    .names {
      display: none;
    }

    .rule {
      grid-template-columns: 28px minmax(0, 1fr) 32px;
      row-gap: 2px;
      padding: 8px 0;
      align-items: start;
    }

    .who,
    .target {
      grid-column: 2;
    }

    .more {
      grid-column: 3;
      grid-row: 1;
    }
  }
</style>

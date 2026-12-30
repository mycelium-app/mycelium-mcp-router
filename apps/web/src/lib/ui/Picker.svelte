<script lang="ts">
  import { messageOf } from '../api'
  import { SEARCH_DELAY_MS } from '../constants'
  import FieldError from './FieldError.svelte'
  import Icon from './Icon.svelte'
  import Surface from './Surface.svelte'

  type Item = { id: string; name: string; note?: string }
  type Props = {
    label: string
    chosen: Item[]
    everything?: string
    prompt?: string
    isEverything?: boolean
    error?: string | undefined
    find: (query: string) => Promise<Item[]>
    onchange: (chosen: Item[]) => void
  }

  let {
    label,
    chosen,
    everything,
    prompt = 'Nothing found',
    isEverything = false,
    error,
    find,
    onchange,
  }: Props = $props()

  const id = $props.id()
  const summary = $derived(
    isEverything ? everything : chosen.map(({ name }) => name).join(', ') || 'none chosen',
  )

  let trigger = $state<HTMLButtonElement>()
  let box = $state<HTMLElement>()
  let isOpen = $state(false)
  let query = $state('')
  let items = $state.raw<Item[]>()
  let refusal = $state<string>()
  let list = $state<HTMLElement>()
  let asked = 0

  async function search(): Promise<void> {
    asked += 1
    const current = asked

    try {
      const found = await find(query.trim())

      if (current === asked) {
        items = found
        refusal = undefined
      }
    } catch (problem) {
      if (current === asked) {
        items = []
        refusal = messageOf(problem)
      }
    }
  }

  function open(): void {
    isOpen = !isOpen

    if (isOpen) {
      query = ''
      items = undefined
      void search()
    }
  }

  let delay: ReturnType<typeof setTimeout> | undefined

  function typed(): void {
    clearTimeout(delay)
    delay = setTimeout(() => void search(), SEARCH_DELAY_MS)
  }

  function toggle(item: Item): void {
    onchange(
      chosen.some((each) => each.id === item.id)
        ? chosen.filter((each) => each.id !== item.id)
        : [...chosen, item],
    )
  }

  function drop(item: Item): void {
    onchange(chosen.filter((each) => each.id !== item.id))
    trigger?.focus()
  }

  function step(event: KeyboardEvent): void {
    const moves: Record<string, number> = { ArrowDown: 1, ArrowUp: -1 }
    const move = moves[event.key]

    if (event.key === 'Enter' && event.target instanceof HTMLInputElement) {
      event.preventDefault()
    }

    if (!move) {
      return
    }

    event.preventDefault()
    const options = [...(list?.querySelectorAll<HTMLElement>('[role=option]') ?? [])]
    const at = options.indexOf(document.activeElement as HTMLElement)
    options.at(at < 0 && move < 0 ? -1 : (at + move) % options.length)?.focus()
  }
</script>

<div class="field">
  <span class="label">{label}</span>
  {#if error}<FieldError id="{id}-error" text={error} />{/if}
  <div bind:this={box} class={['box', 'chips', { invalid: error }]}>
    {#each isEverything ? [] : chosen as item (item.id)}
      <span class="chip">
        <span class="value">{item.name}</span>
        <button type="button" aria-label="Remove {item.name}" onclick={() => drop(item)}>
          <Icon name="close" size={12} />
        </button>
      </span>
    {/each}
    <button
      bind:this={trigger}
      type="button"
      class="open"
      aria-label="{label}: {summary}"
      aria-haspopup="dialog"
      aria-expanded={isOpen}
      aria-describedby={error ? `${id}-error` : undefined}
      onclick={open}
    >
      {#if isEverything}
        <span class="value">{everything}</span>
      {:else if chosen.length === 0}
        <span class="value mut">Choose</span>
      {/if}
      <span class="down"><Icon name="down" /></span>
    </button>
  </div>
</div>

{#if isOpen && trigger && box}
  <Surface
    anchor={trigger}
    place={box}
    role="dialog"
    label="Choose {label.toLowerCase()}"
    align="stretch"
    onclose={() => (isOpen = false)}
  >
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="picker" onkeydown={step}>
      <input
        class="box"
        type="text"
        aria-label="Search {label.toLowerCase()}"
        placeholder="Search"
        autocomplete="off"
        spellcheck="false"
        bind:value={query}
        oninput={typed}
      />
      <div bind:this={list} role="listbox" aria-label={label} aria-multiselectable="true" aria-busy={!items}>
        {#if everything && !query.trim()}
          <button
            type="button"
            class="menu-item"
            role="option"
            aria-selected={isEverything}
            onclick={() => onchange([])}
          >
            <span class="tick">
              {#if isEverything}<Icon name="check" />{/if}
            </span>
            <span class="value">{everything}</span>
          </button>
        {/if}
        {#each items ?? [] as item (item.id)}
          {const isChosen = $derived(!isEverything && chosen.some((each) => each.id === item.id))}
          <button
            type="button"
            class="menu-item"
            role="option"
            aria-selected={isChosen}
            onclick={() => toggle(item)}
          >
            <span class="tick">
              {#if isChosen}<Icon name="check" />{/if}
            </span>
            <span class="value">{item.name}</span>
            {#if item.note}<span class="hint">{item.note}</span>{/if}
          </button>
        {/each}
      </div>
      {#if refusal}
        <FieldError text={refusal} />
      {:else if items?.length === 0}
        <p class="nothing" role="status">{query.trim() ? 'Nothing found' : prompt}</p>
      {/if}
    </div>
  </Surface>
{/if}

<style>
  .chips {
    flex-wrap: wrap;
    padding-block: 5px;
  }

  .chip {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    max-width: 100%;
    height: 26px;
    padding: 0 2px 0 8px;
    border-radius: 6px;
    background: var(--control);
    font-size: 13px;
  }

  .chip button {
    flex: none;
    width: 24px;
    height: 24px;
    display: grid;
    place-items: center;
    border-radius: 5px;
    color: var(--mut);
  }

  .chip button:hover {
    background: var(--control-hover);
    color: var(--fg);
  }

  .open {
    flex: 1;
    display: flex;
    align-items: center;
    min-width: 40px;
    min-height: 26px;
  }

  .down {
    margin-left: auto;
    color: var(--mut);
  }

  .picker {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 6px;
    min-width: 220px;
  }
</style>

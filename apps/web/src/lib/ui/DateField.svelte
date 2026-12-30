<script lang="ts">
  import { longDayOf } from '../format'
  import FieldError from './FieldError.svelte'
  import Icon from './Icon.svelte'
  import Surface from './Surface.svelte'

  type Props = {
    label: string
    value: string
    error?: string | undefined
    onchange: (value: string) => void
  }

  let { label, value, error, onchange }: Props = $props()

  const DAY_MS = 86_400_000
  const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']
  const id = $props.id()
  const monthName = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })
  const keyOf = (date: Date) => date.toISOString().slice(0, 10)
  const tomorrow = () => keyOf(new Date(Date.now() + DAY_MS))

  let trigger = $state<HTMLButtonElement>()
  let grid = $state<HTMLElement>()
  let isOpen = $state(false)
  let focused = $state('')

  const month = $derived(focused.slice(0, 7))
  const days = $derived.by(() => {
    if (!month) {
      return []
    }

    const first = new Date(`${month}-01T00:00:00Z`)
    const count = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate()

    return Array.from({ length: count }, (_, index) => `${month}-${String(index + 1).padStart(2, '0')}`)
  })
  const startsOn = $derived(month ? ((new Date(`${month}-01T00:00:00Z`).getUTCDay() + 6) % 7) + 1 : 1)

  function open(): void {
    focused = value && value >= tomorrow() ? value : tomorrow()
    isOpen = !isOpen
  }

  function choose(day: string): void {
    isOpen = false
    trigger?.focus()
    onchange(day)
  }

  function moveMonth(by: number): void {
    const [year = 0, number = 1] = month.split('-').map(Number)
    const day = keyOf(new Date(Date.UTC(year, number - 1 + by, 1)))
    focused = day < tomorrow() ? tomorrow() : day
  }

  function press(event: KeyboardEvent): void {
    const moves: Record<string, number> = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }
    const by = moves[event.key]

    if (!by) {
      return
    }

    event.preventDefault()
    const day = keyOf(new Date(Date.parse(focused) + by * DAY_MS))
    focused = day < tomorrow() ? tomorrow() : day
    requestAnimationFrame(() => grid?.querySelector<HTMLElement>('[tabindex="0"]')?.focus())
  }
</script>

<div class="field">
  <span class="label">{label}</span>
  {#if error}<FieldError id="{id}-error" text={error} />{/if}
  <button
    bind:this={trigger}
    type="button"
    class={['box', { invalid: error }]}
    aria-label="{label}: {value ? longDayOf(value) : 'no date'}"
    aria-haspopup="dialog"
    aria-expanded={isOpen}
    aria-describedby={error ? `${id}-error` : undefined}
    onclick={open}
  >
    <span class="value">{value ? longDayOf(value) : ''}</span>
    <Icon name="calendar" />
  </button>
</div>

{#if isOpen && trigger}
  <Surface anchor={trigger} role="dialog" {label} align="end" onclose={() => (isOpen = false)}>
    <div class="calendar">
      <div class="month">
        <button
          type="button"
          class="icon-button"
          aria-label="Previous month"
          aria-disabled={month <= tomorrow().slice(0, 7)}
          onclick={() => month > tomorrow().slice(0, 7) && moveMonth(-1)}
        >
          <Icon name="left" />
        </button>
        <span aria-live="polite">{monthName.format(new Date(`${month}-01`))} UTC</span>
        <button type="button" class="icon-button" aria-label="Next month" onclick={() => moveMonth(1)}>
          <Icon name="right" />
        </button>
      </div>
      <!-- svelte-ignore a11y_no_static_element_interactions -->
      <div bind:this={grid} class="days" onkeydown={press}>
        {#each WEEKDAYS as weekday (weekday)}
          <span class="weekday"><abbr title={weekday}>{weekday.slice(0, 2)}</abbr></span>
        {/each}
        {#each days as day, index (day)}
          <button
            type="button"
            class="day"
            style:grid-column={index === 0 ? startsOn : undefined}
            aria-label={longDayOf(day)}
            aria-pressed={day === value}
            aria-disabled={day < tomorrow()}
            tabindex={day === focused ? 0 : -1}
            onclick={() => day >= tomorrow() && choose(day)}
          >
            {Number(day.slice(8))}
          </button>
        {/each}
      </div>
      {#if value}
        <button type="button" class="button" onclick={() => choose('')}>Clear the date</button>
      {/if}
    </div>
  </Surface>
{/if}

<style>
  .calendar {
    display: grid;
    gap: 6px;
    padding: 4px;
  }

  .month {
    display: flex;
    align-items: center;
    justify-content: space-between;
    font-weight: 600;
  }

  .days {
    display: grid;
    grid-template-columns: repeat(7, 34px);
    gap: 2px;
  }

  .weekday {
    color: var(--mut);
    font-size: 12px;
    text-align: center;
  }

  abbr {
    text-decoration: none;
  }

  .day {
    height: 34px;
    border-radius: 7px;
    text-align: center;
  }

  .day:hover {
    background: var(--pop-hover);
  }

  .day[aria-pressed='true'] {
    background: var(--acc);
    color: var(--on-acc);
    font-weight: 600;
  }

  [aria-disabled='true'] {
    color: var(--mut);
    opacity: 0.5;
    cursor: default;
  }

  [aria-disabled='true']:hover {
    background: none;
  }
</style>

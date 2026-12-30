<script lang="ts">
  import FieldError from './FieldError.svelte'
  import Icon from './Icon.svelte'
  import Surface from './Surface.svelte'

  type Props = {
    label: string
    spokenLabel?: string | null
    value: string | undefined
    options: { value: string; label: string }[]
    chosen?: string | undefined
    empty?: string
    error?: string | undefined
    onchange: (value: string) => void
  }

  let {
    label,
    spokenLabel,
    value,
    options,
    chosen,
    empty = 'Nothing to choose',
    error,
    onchange,
  }: Props = $props()

  const id = $props.id()
  const shown = $derived(options.find((option) => option.value === value)?.label ?? chosen ?? 'Choose')

  let trigger = $state<HTMLButtonElement>()
  let isOpen = $state(false)

  function choose(wanted: string): void {
    isOpen = false
    trigger?.focus()

    if (wanted !== value) {
      onchange(wanted)
    }
  }

  function press(event: KeyboardEvent): void {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      isOpen = true
    }
  }
</script>

<div class="field">
  <span class="label">{label}</span>
  {#if error}<FieldError id="{id}-error" text={error} />{/if}
  <button
    bind:this={trigger}
    type="button"
    class={['box', { invalid: error }]}
    aria-label="{spokenLabel ?? label}: {shown}"
    aria-haspopup="listbox"
    aria-expanded={isOpen}
    aria-describedby={error ? `${id}-error` : undefined}
    onclick={() => (isOpen = !isOpen)}
    onkeydown={press}
  >
    <span class={['value', { mut: value === undefined }]}>{shown}</span>
    <Icon name="down" />
  </button>
</div>

{#if isOpen && trigger}
  <Surface anchor={trigger} role="listbox" {label} align="stretch" onclose={() => (isOpen = false)}>
    {#each options as option (option.value)}
      <button
        type="button"
        class="menu-item"
        role="option"
        aria-selected={option.value === value}
        tabindex="-1"
        onclick={() => choose(option.value)}
      >
        <span class="tick">
          {#if option.value === value}<Icon name="check" />{/if}
        </span>
        <span class="value">{option.label}</span>
      </button>
    {:else}
      <p class="nothing">{empty}</p>
    {/each}
  </Surface>
{/if}

<script lang="ts" generics="Value extends string">
  type Props = {
    label: string
    value: Value
    options: { value: Value; label: string }[]
    onchange: (value: Value) => void
  }

  let { label, value, options, onchange }: Props = $props()
</script>

<div class="field">
  <span class="label">{label}</span>
  <span class="segments" role="group" aria-label={label}>
    {#each options as option (option.value)}
      <button type="button" aria-pressed={option.value === value} onclick={() => onchange(option.value)}>
        {option.label}
      </button>
    {/each}
  </span>
</div>

<style>
  .segments {
    display: inline-flex;
    justify-self: start;
    background: var(--control);
    border-radius: 8px;
    padding: 2px;
  }

  button {
    height: 30px;
    padding: 0 12px;
    border-radius: 6px;
    color: var(--soft);
    font-size: 13px;
    white-space: nowrap;
  }

  button:hover {
    color: var(--fg);
  }

  [aria-pressed='true'] {
    background: var(--bg);
    color: var(--fg);
    font-weight: 600;
  }
</style>

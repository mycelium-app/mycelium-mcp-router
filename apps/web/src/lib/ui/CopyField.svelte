<script lang="ts">
  import { copyText } from '../actions'

  type Props = { label: string; value: string; hasLabel?: boolean }

  let { label, value, hasLabel = true }: Props = $props()

  const id = $props.id()
</script>

<div class="field">
  <span {id} class={hasLabel ? 'label' : 'visually-hidden'}>{label}</span>
  <div class="copy">
    <output class="box" aria-labelledby={id}><span class="value">{value}</span></output>
    <button
      type="button"
      class="button"
      aria-label="Copy {label.toLowerCase()}"
      onclick={() => copyText(value, 'Copied.')}
    >
      Copy
    </button>
  </div>
</div>

<style>
  .copy {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 8px;
  }

  .button {
    height: 36px;
  }

  .value {
    user-select: all;
  }
</style>

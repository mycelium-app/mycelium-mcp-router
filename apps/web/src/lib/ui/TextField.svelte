<script lang="ts">
  import FieldError from './FieldError.svelte'

  type Props = {
    label: string
    spokenLabel?: string | null
    value: string
    error?: string | undefined
    isSecret?: boolean
    isNumber?: boolean
  }

  let { label, spokenLabel, value = $bindable(), error, isSecret = false, isNumber = false }: Props = $props()

  const id = $props.id()
</script>

<div class="field">
  <label for={id}>{label}</label>
  {#if error}<FieldError id="{id}-error" text={error} />{/if}
  <input
    {id}
    type={isSecret ? 'password' : 'text'}
    inputmode={isNumber ? 'numeric' : undefined}
    autocomplete={isSecret ? 'new-password' : 'off'}
    autocapitalize="none"
    spellcheck="false"
    class="box"
    aria-label={spokenLabel ?? undefined}
    aria-invalid={error ? true : undefined}
    aria-describedby={error ? `${id}-error` : undefined}
    bind:value
  />
</div>

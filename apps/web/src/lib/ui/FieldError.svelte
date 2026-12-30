<script lang="ts">
  import Icon from './Icon.svelte'

  let { id, text }: { id?: string; text: string } = $props()
</script>

<p {id} role="alert"><Icon name="warning" /><span>{text}</span></p>

<style>
  p {
    display: flex;
    gap: 7px;
    color: var(--danger);
    font-size: 13px;
    line-height: 19px;
  }

  p :global(svg) {
    margin-top: 2px;
  }

  span {
    min-width: 0;
    overflow-wrap: anywhere;
  }
</style>

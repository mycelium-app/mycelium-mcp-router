<script lang="ts">
  import type { Snippet } from 'svelte'

  let { children }: { children: Snippet } = $props()
</script>

<div class="column">{@render children()}</div>

<style>
  .column {
    width: 720px;
    max-width: 100%;
    margin: 0 auto;
    padding: 14px 0 48px;
  }

  @media (max-width: 760px) {
    .column {
      padding: 16px 16px 48px;
    }
  }
</style>

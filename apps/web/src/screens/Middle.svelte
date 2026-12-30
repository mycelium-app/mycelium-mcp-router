<script lang="ts">
  import type { Snippet } from 'svelte'

  type Props = { title: string; isCentred?: boolean; children: Snippet }

  let { title, isCentred = false, children }: Props = $props()
</script>

<svelte:head><title>{title}</title></svelte:head>

<div class="middle">
  <div class={['content', { centred: isCentred }]}>
    <h1>{title}</h1>
    {@render children()}
  </div>
</div>

<style>
  .middle {
    min-height: 100%;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    place-items: center;
    padding: 16px 16px 72px;
  }

  .content {
    width: 440px;
    max-width: 100%;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 18px;
    overflow-wrap: anywhere;
  }

  .centred {
    justify-items: center;
    text-align: center;
  }
</style>

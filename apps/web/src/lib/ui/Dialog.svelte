<script lang="ts">
  import type { Snippet } from 'svelte'

  type Props = {
    title: string
    width?: number
    badge?: Snippet
    onclose: () => void
    onsubmit: () => void
    children: Snippet
    actions: Snippet
  }

  let { title, width = 440, badge, onclose, onsubmit, children, actions }: Props = $props()

  const id = $props.id()

  function open(dialog: HTMLDialogElement): () => void {
    const before = document.activeElement
    dialog.showModal()

    return () => (before instanceof HTMLElement ? before.focus() : undefined)
  }
</script>

<!-- svelte-ignore a11y_no_noninteractive_element_interactions -->
<dialog
  aria-labelledby={id}
  style:width="{width}px"
  oncancel={(event) => {
    event.preventDefault()
    onclose()
  }}
  onpointerdown={(event) => event.target === event.currentTarget && onclose()}
  {@attach open}
>
  <form
    novalidate
    onsubmit={(event) => {
      event.preventDefault()
      onsubmit()
    }}
  >
    <h2 {id}>
      {title}{#if badge}{' '}{@render badge()}{/if}
    </h2>
    {@render children()}
    <footer>{@render actions()}</footer>
  </form>
</dialog>

<style>
  dialog {
    margin: auto;
    max-width: calc(100vw - 32px);
    max-height: calc(100dvh - 32px);
    border: 0;
    padding: 0;
    border-radius: 14px;
    background: var(--dialog);
    color: var(--fg);
    overflow: auto;
  }

  dialog::backdrop {
    background: var(--shade);
  }

  form {
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 16px;
    padding: 20px;
  }

  h2 {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 10px;
    font-size: 17px;
    line-height: 24px;
    font-weight: 650;
    overflow-wrap: anywhere;
  }

  footer {
    display: flex;
    justify-content: flex-end;
    gap: 8px;
    padding-top: 4px;
  }

  @media (max-width: 600px) {
    dialog {
      width: 100% !important;
      max-width: 100%;
      max-height: 94dvh;
      margin: auto 0 0;
      border-radius: 14px 14px 0 0;
      padding-bottom: env(safe-area-inset-bottom);
    }
  }
</style>

<script lang="ts">
  import { notices } from '../notices.svelte'
  import Icon from './Icon.svelte'

  function raise(surface: HTMLElement): void {
    surface.popover = 'manual'
    surface.showPopover()
  }
</script>

<div class="live" aria-live="polite">
  {#if notices.current}
    {const { id, text, isError, action } = $derived(notices.current)}
    {#key id}
      <div class={['notice', { error: isError }]} role={isError ? 'alert' : undefined} {@attach raise}>
        <span>{text}</span>
        {#if action}
          <button
            type="button"
            class="action"
            onclick={() => {
              const { run } = action
              notices.dismiss()
              run()
            }}
          >
            {action.label}
          </button>
        {/if}
        <button type="button" class="icon-button" aria-label="Dismiss" onclick={() => notices.dismiss()}>
          <Icon name="close" size={16} />
        </button>
      </div>
    {/key}
  {/if}
</div>

<style>
  .notice {
    position: fixed;
    inset: auto auto 20px 50%;
    translate: -50% 0;
    margin: 0;
    border: 0;
    width: max-content;
    max-width: min(560px, calc(100vw - 24px));
    display: flex;
    align-items: center;
    gap: 10px;
    padding: 7px 8px 7px 16px;
    border-radius: 12px;
    background: var(--pop);
    color: var(--fg);
    box-shadow: 0 14px 40px var(--shadow);
    font-size: 13.5px;
  }

  .error span {
    color: var(--danger);
  }

  .action {
    flex: none;
    height: 30px;
    padding: 0 10px;
    border-radius: 7px;
    color: var(--acc);
    font-weight: 600;
  }

  .action:hover {
    background: var(--pop-hover);
  }
</style>

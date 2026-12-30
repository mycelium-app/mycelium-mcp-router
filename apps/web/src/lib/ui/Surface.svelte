<script lang="ts">
  import type { Snippet } from 'svelte'

  import { type Align, floating } from './floating'

  type Props = {
    anchor: HTMLElement
    place?: HTMLElement
    label: string
    role: 'menu' | 'listbox' | 'dialog'
    align?: Align
    width?: number
    onclose: () => void
    children: Snippet
  }

  let { anchor, place = anchor, label, role, align = 'start', width, onclose, children }: Props = $props()

  let surface: HTMLElement
  let typed = ''
  let typedAt = 0

  const items = () => [...surface.querySelectorAll<HTMLElement>('[role=menuitem],[role=option]')]

  function close(): void {
    onclose()
    anchor.focus()
  }

  function moveTo(index: number): void {
    const all = items()
    all[(index + all.length) % all.length]?.focus()
  }

  function findTyped(key: string): void {
    typed = Date.now() - typedAt < 700 ? typed + key.toLowerCase() : key.toLowerCase()
    typedAt = Date.now()
    items()
      .find((item) => item.textContent?.trim().toLowerCase().startsWith(typed))
      ?.focus()
  }

  function press(event: KeyboardEvent): void {
    const at = items().indexOf(document.activeElement as HTMLElement)

    if (event.key === 'Escape') {
      event.stopPropagation()
      event.preventDefault()
      close()

      return
    }

    if (role === 'dialog') {
      return
    }

    const moves: Record<string, () => void> = {
      ArrowDown: () => moveTo(at + 1),
      ArrowUp: () => moveTo(at < 0 ? -1 : at - 1),
      Home: () => moveTo(0),
      End: () => moveTo(-1),
      Tab: close,
    }
    const move = moves[event.key]

    if (move) {
      event.preventDefault()
      move()
    } else if (event.key.length === 1 && event.key !== ' ' && !event.ctrlKey && !event.metaKey) {
      findTyped(event.key)
    }
  }

  function pressOutside(event: PointerEvent): void {
    const target = event.target as Node

    if (!surface.contains(target) && !place.contains(target)) {
      onclose()
    }
  }

  $effect(() => {
    const first =
      surface.querySelector<HTMLElement>('.day[tabindex="0"]') ??
      surface.querySelector<HTMLElement>(role === 'dialog' ? 'input' : '[aria-selected=true]') ??
      surface.querySelector<HTMLElement>('[role=menuitem],[role=option],input,textarea,button')

    ;(first ?? surface).focus()
  })
</script>

<svelte:document onpointerdowncapture={pressOutside} />

<div
  bind:this={surface}
  class={['surface', { list: role !== 'dialog' }]}
  {role}
  tabindex="-1"
  aria-label={label}
  style:width={width ? `${width}px` : undefined}
  onkeydown={press}
  {@attach floating(place, align)}
>
  {@render children()}
</div>

<style>
  .surface {
    position: fixed;
    inset: auto;
    margin: 0;
    border: 0;
    max-width: calc(100vw - 16px);
    overflow: auto;
    background: var(--pop);
    color: var(--fg);
    border-radius: 10px;
    padding: 5px;
    box-shadow: 0 14px 40px var(--shadow);
    outline: none;
  }

  .list {
    min-width: 170px;
  }
</style>

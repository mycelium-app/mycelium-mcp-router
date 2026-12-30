import type { Attachment } from 'svelte/attachments'

const EDGE = 8
const GAP = 5

export type Align = 'start' | 'end' | 'stretch'
export type Side = 'above' | 'below'

function place(surface: HTMLElement, anchor: HTMLElement, align: Align, side: Side): void {
  const box = anchor.getBoundingClientRect()

  if (align === 'stretch') {
    surface.style.minWidth = `${box.width}px`
  }

  surface.style.removeProperty('max-height')

  const { width, height } = surface.getBoundingClientRect()
  const roomBelow = innerHeight - EDGE - GAP - box.bottom
  const roomAbove = box.top - GAP - EDGE
  const [room, otherRoom] = side === 'above' ? [roomAbove, roomBelow] : [roomBelow, roomAbove]
  const isTurned = height > room && otherRoom > room
  const opensUp = (side === 'above') !== isTurned
  const most = Math.max(0, isTurned ? otherRoom : room)
  const left = align === 'end' ? box.right - width : box.left

  surface.style.left = `${Math.max(EDGE, Math.min(left, innerWidth - EDGE - width))}px`
  surface.style.top = `${opensUp ? box.top - GAP - Math.min(height, most) : box.bottom + GAP}px`
  surface.style.maxHeight = `${most}px`
}

export function floating(anchor: HTMLElement, align: Align, side: Side = 'below'): Attachment<HTMLElement> {
  return (surface) => {
    const replace = (event?: Event) => {
      if (!(event?.target instanceof Node && surface.contains(event.target))) {
        place(surface, anchor, align, side)
      }
    }
    const resized = new ResizeObserver(() => place(surface, anchor, align, side))

    surface.popover = 'manual'
    surface.showPopover()
    place(surface, anchor, align, side)
    resized.observe(surface)
    resized.observe(anchor)
    addEventListener('scroll', replace, true)
    addEventListener('resize', replace)

    return () => {
      resized.disconnect()
      removeEventListener('scroll', replace, true)
      removeEventListener('resize', replace)
    }
  }
}

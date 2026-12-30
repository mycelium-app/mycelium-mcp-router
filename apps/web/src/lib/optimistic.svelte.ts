import { messageOf } from './api'
import { PENDING_DELAY_MS } from './constants'
import { notices } from './notices.svelte'

type Applied = { token: symbol; ids: Set<string>; patch: object; hide: boolean; isSlow: boolean }

export type OptimisticChange<Result> = {
  ids: string[]
  patch?: object
  hide?: boolean
  send: () => Promise<Result>
  keep?: (result: Result) => void | Promise<void>
  failure: string
}

export class Optimistic {
  private changes = $state.raw<Applied[]>([])

  view<Item extends { id: string }>(items: Item[]): Item[] {
    if (this.changes.length === 0) {
      return items
    }

    return items
      .filter((item) => !this.changes.some((change) => change.hide && change.ids.has(item.id)))
      .map((item) =>
        this.changes
          .filter((change) => change.ids.has(item.id))
          .reduce((shown, change) => ({ ...shown, ...change.patch }), item),
      )
  }

  isPending(id: string): boolean {
    return this.changes.some((change) => change.isSlow && change.ids.has(id))
  }

  async run<Result>(change: OptimisticChange<Result>): Promise<boolean> {
    const token = Symbol()
    const slow = setTimeout(() => {
      this.changes = this.changes.map((each) => (each.token === token ? { ...each, isSlow: true } : each))
    }, PENDING_DELAY_MS)
    const settle = () => {
      clearTimeout(slow)
      this.changes = this.changes.filter((each) => each.token !== token)
    }

    this.changes = [
      ...this.changes,
      {
        token,
        ids: new Set(change.ids),
        patch: change.patch ?? {},
        hide: change.hide ?? false,
        isSlow: false,
      },
    ]

    try {
      await change.keep?.(await change.send())
    } catch (error) {
      settle()
      notices.fail(`${change.failure} ${messageOf(error)}`, () => void this.run(change))

      return false
    }

    settle()

    return true
  }
}

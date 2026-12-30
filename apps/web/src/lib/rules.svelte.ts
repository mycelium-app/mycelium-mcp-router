import { api, messageOf } from './api'
import { home } from './home.svelte'
import { notices } from './notices.svelte'
import { Optimistic } from './optimistic.svelte'
import type { Rule, RuleEntry } from './wire'

class Rules {
  error = $state<string>()
  private accountId = $state<string>()
  private saved = $state.raw<Rule[]>()
  private order = $state.raw<string[]>()
  private readonly changes = new Optimistic()

  readonly isLoaded = $derived(this.saved !== undefined)
  readonly all = $derived.by(() => {
    const shown = this.changes.view(this.saved ?? [])
    const { order } = this

    return order ? shown.toSorted((one, other) => order.indexOf(one.id) - order.indexOf(other.id)) : shown
  })

  open(accountId: string): void {
    this.accountId = accountId
    this.saved = undefined
    this.order = undefined
    void this.load()
  }

  load = async (): Promise<void> => {
    const { accountId } = this

    try {
      const saved = await api.get<Rule[]>(`/api/accounts/${accountId}/rules`)

      if (accountId === this.accountId) {
        this.saved = saved
        this.error = undefined
      }
    } catch (error) {
      this.error = messageOf(error)
    }
  }

  isPending(id: string): boolean {
    return this.changes.isPending(id)
  }

  async save(entry: RuleEntry, id?: string): Promise<void> {
    const path = `/api/accounts/${this.accountId}/rules`

    await (id ? api.put(`${path}/${id}`, entry) : api.post(path, entry))
    await this.load()
    void home.refresh().catch(() => undefined)
  }

  remove(id: string): void {
    void this.changes.run({
      ids: [id],
      hide: true,
      send: () => api.delete(`/api/accounts/${this.accountId}/rules/${id}`),
      keep: this.load,
      failure: 'The rule was not removed.',
    })
  }

  async move(id: string, to: number): Promise<void> {
    const ids = this.all.map((rule) => rule.id).filter((each) => each !== id)
    ids.splice(to, 0, id)
    this.order = ids

    try {
      await api.put(`/api/accounts/${this.accountId}/rules/order`, { ids })
      await this.load()
    } catch (error) {
      notices.fail(`The order was not saved. ${messageOf(error)}`, () => void this.move(id, to))
    } finally {
      if (this.order === ids) {
        this.order = undefined
      }
    }
  }
}

export const rules = new Rules()

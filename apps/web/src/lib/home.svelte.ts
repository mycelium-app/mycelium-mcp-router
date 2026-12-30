import { api, ApiError, messageOf, session } from './api'
import { Optimistic } from './optimistic.svelte'
import type { Account, ConnectedApp, ServiceDescription, ServiceDescriptions } from './wire'

class Home {
  person = $state.raw<{ name: string } | null>()
  services = $state.raw<ServiceDescription[]>([])
  error = $state<string>()
  readonly accountChanges = new Optimistic()
  readonly appChanges = new Optimistic()
  private savedAccounts = $state.raw<Account[]>()
  private savedApps = $state.raw<ConnectedApp[]>([])

  readonly accounts = $derived(this.accountChanges.view(this.savedAccounts ?? []))
  readonly apps = $derived(this.appChanges.view(this.savedApps))
  readonly isLoaded = $derived(this.savedAccounts !== undefined)

  constructor() {
    session.ended = () => {
      this.person = null
    }
    addEventListener('focus', () => {
      if (this.isLoaded && this.person) {
        this.refresh().catch(() => undefined)
      }
    })
  }

  start = async (): Promise<void> => {
    this.error = undefined

    try {
      this.person = await api.get<{ name: string }>('/api/auth/me')
      const [{ services }] = await Promise.all([
        api.get<ServiceDescriptions>('/api/accounts/services'),
        this.refresh(),
      ])
      this.services = services
    } catch (error) {
      if (!(error instanceof ApiError && error.status === 401)) {
        this.error = messageOf(error)
      }
    }
  }

  refresh = async (): Promise<void> => {
    const [accounts, apps] = await Promise.all([
      api.get<Account[]>('/api/accounts'),
      api.get<ConnectedApp[]>('/api/apps'),
    ])

    this.savedAccounts = accounts
    this.savedApps = apps
  }

  account(id: string): Account | undefined {
    return this.accounts.find((account) => account.id === id)
  }

  app(id: string): ConnectedApp | undefined {
    return this.apps.find((app) => app.id === id)
  }

  service(id: string): ServiceDescription | undefined {
    return this.services.find((service) => service.id === id)
  }
}

export const home = new Home()

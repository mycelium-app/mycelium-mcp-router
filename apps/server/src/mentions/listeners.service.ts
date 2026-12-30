import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common'

import { AccountChanges } from '../accounts/account-changes.js'
import { type AccountRow, AccountsRepository } from '../accounts/accounts.repository.js'
import { SealingService } from '../accounts/sealing.js'
import { BootService } from '../boot/boot.service.js'
import { ListeningRefused, LoginRefused, type Service, ServiceError } from '../services/service.js'
import { SERVICES } from '../services/services.js'
import { MentionsGateway } from './mentions.gateway.js'
import { MentionsService } from './mentions.service.js'

export const WAITS = {
  firstMs: 1000,
  longestMs: 5 * 60_000,
  refusedMs: 5 * 60_000,
  expiryMs: 60 * 60_000,
  shutdownMs: 5000,
}

type Listener = { controller: AbortController; isCurrent: boolean; done: Promise<void> }

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) {
      resolve()

      return
    }

    const end = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', end)
      resolve()
    }
    const timer = setTimeout(end, ms)

    signal.addEventListener('abort', end)
  })
}

@Injectable()
export class ListenersService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Mentions')
  private readonly listeners = new Map<string, Listener>()
  private expiry: NodeJS.Timeout | undefined
  private isStopping = false

  constructor(
    @Inject(SERVICES) private readonly services: Service[],
    @Inject(AccountsRepository) private readonly accounts: AccountsRepository,
    @Inject(SealingService) private readonly sealing: SealingService,
    @Inject(MentionsService) private readonly mentions: MentionsService,
    @Inject(MentionsGateway) private readonly gateway: MentionsGateway,
    @Inject(AccountChanges) private readonly changes: AccountChanges,
    @Inject(BootService) private readonly boot: BootService,
  ) {}

  onApplicationBootstrap(): void {
    void this.boot
      .whenReady()
      .then(() => this.startAll())
      .catch(() => this.logger.error('The accounts to listen to could not be read. Restart the router.'))
  }

  async beforeApplicationShutdown(): Promise<void> {
    this.isStopping = true
    clearInterval(this.expiry)

    const running = [...this.listeners.values()]
    const waited = new AbortController()

    running.forEach(({ controller }) => controller.abort())
    await Promise.race([Promise.all(running.map(({ done }) => done)), pause(WAITS.shutdownMs, waited.signal)])
    waited.abort()
  }

  start(accountId: string): void {
    this.stop(accountId)

    if (this.isStopping) {
      return
    }

    const listener: Listener = {
      controller: new AbortController(),
      isCurrent: true,
      done: Promise.resolve(),
    }

    this.listeners.set(accountId, listener)
    listener.done = this.run(accountId, listener).finally(() => {
      if (this.listeners.get(accountId) === listener) {
        this.listeners.delete(accountId)
      }
    })
  }

  stop(accountId: string): void {
    const listener = this.listeners.get(accountId)

    if (listener) {
      listener.isCurrent = false
      listener.controller.abort()
      this.listeners.delete(accountId)
    }
  }

  private async startAll(): Promise<void> {
    if (this.isStopping) {
      return
    }

    this.expiry = setInterval(
      () => this.keep('its old mentions', this.mentions.deleteExpired()),
      WAITS.expiryMs,
    )

    for (const { id } of await this.accounts.listAll()) {
      if (!this.listeners.has(id)) {
        this.start(id)
      }
    }
  }

  private keep(what: string, work: Promise<void>): void {
    work.catch(() => this.logger.warn(`The database did not save ${what}`))
  }

  private async run(accountId: string, listener: Listener): Promise<void> {
    const { signal } = listener.controller
    const isCurrent = () => listener.isCurrent
    const what = `the state of account ${accountId}`
    let wait = WAITS.firstMs
    let used: AccountRow | undefined

    while (!signal.aborted) {
      let isSignedIn = false
      let isRefused = false

      try {
        await this.mentions.settled(accountId)

        const row = await this.accounts.findById(accountId)
        used = row
        const source = this.services.find(({ kind }) => kind === row?.kind)?.mentions

        if (!row?.enabled || !source || signal.aborted) {
          return
        }

        await source.listen(
          this.sealing.credentialsOf(row),
          this.mentions.savedState(row),
          {
            signedIn: (name) => {
              isSignedIn = true
              this.keep(what, this.mentions.setSignedIn(accountId, name, isCurrent))
              this.keep(what, this.changes.setLoginRefused(row, false))
            },
            mention: async (mention) => {
              await this.mentions.create(accountId, mention, isCurrent)
              this.gateway.deliver()
            },
            saved: (state) => this.keep(what, this.mentions.setState(accountId, state, isCurrent)),
          },
          signal,
        )
      } catch (error) {
        if (!signal.aborted) {
          isRefused = error instanceof ListeningRefused || error instanceof LoginRefused
          this.logger.warn(
            `Account ${accountId} ${isRefused ? 'was refused by its service' : 'lost its connection'}`,
          )
        }

        if (error instanceof ServiceError && !signal.aborted) {
          this.keep(what, this.mentions.setError(accountId, error.message, isCurrent))
        }

        if (error instanceof LoginRefused && used && !signal.aborted) {
          this.keep(what, this.changes.setLoginRefused(used, true))
        }
      }

      if (isSignedIn) {
        wait = WAITS.firstMs
      }

      await pause(isRefused ? WAITS.refusedMs : wait, signal)
      wait = Math.min(wait * 2, WAITS.longestMs)
    }

    await this.mentions.settled(accountId)
  }
}

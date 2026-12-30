import {
  type BeforeApplicationShutdown,
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common'

import { BootService } from '../boot/boot.service.js'
import { CLOCK, type Clock } from '../common/clock.js'
import { AccountChanges } from './account-changes.js'
import { AccountsRepository } from './accounts.repository.js'

export const EXPIRY = { checkMs: 30_000 }

@Injectable()
export class ExpiryService implements OnApplicationBootstrap, BeforeApplicationShutdown {
  private readonly logger = new Logger('Accounts')
  private checkedUntil: Date
  private timer: NodeJS.Timeout | undefined

  constructor(
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(AccountsRepository) private readonly accounts: AccountsRepository,
    @Inject(AccountChanges) private readonly changes: AccountChanges,
    @Inject(BootService) private readonly boot: BootService,
  ) {
    this.checkedUntil = clock.now()
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => {
      if (this.boot.status.ready) {
        this.check().catch(() => this.logger.warn('The database did not say which logins have expired'))
      }
    }, EXPIRY.checkMs)
  }

  beforeApplicationShutdown(): void {
    clearInterval(this.timer)
  }

  private async check(): Promise<void> {
    const now = this.clock.now()
    const hasExpired = await this.accounts.hasExpiredBetween(this.checkedUntil, now)

    this.checkedUntil = now

    if (hasExpired) {
      this.changes.changed.next()
    }
  }
}

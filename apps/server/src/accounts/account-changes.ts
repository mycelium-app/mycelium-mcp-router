import { Inject, Injectable } from '@nestjs/common'
import { Subject } from 'rxjs'

import { type AccountRow, AccountsRepository } from './accounts.repository.js'

@Injectable()
export class AccountChanges {
  readonly changed = new Subject<void>()

  constructor(@Inject(AccountsRepository) private readonly accounts: AccountsRepository) {}

  async setLoginRefused(used: Pick<AccountRow, 'id' | 'secret'>, isRefused: boolean): Promise<void> {
    if (await this.accounts.setLoginRefused(used, isRefused)) {
      this.changed.next()
    }
  }
}

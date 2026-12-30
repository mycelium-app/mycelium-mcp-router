import { Inject, Injectable } from '@nestjs/common'
import type { Insertable, Selectable, Updateable } from 'kysely'

import { DB, type Db } from '../db/database.js'
import type { Database } from '../db/schema.js'

export type AccountRow = Selectable<Database['accounts']>

@Injectable()
export class AccountsRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  create(account: Insertable<Database['accounts']>): Promise<AccountRow | undefined> {
    return this.db
      .insertInto('accounts')
      .values(account)
      .onConflict((existing) => existing.doNothing())
      .returningAll()
      .executeTakeFirst()
  }

  list(ownerId: string): Promise<AccountRow[]> {
    return this.db
      .selectFrom('accounts')
      .selectAll()
      .where('ownerId', '=', ownerId)
      .orderBy('createdAt')
      .orderBy('id')
      .execute()
  }

  listAll(): Promise<AccountRow[]> {
    return this.db.selectFrom('accounts').selectAll().orderBy('createdAt').orderBy('id').execute()
  }

  find(ownerId: string, id: string): Promise<AccountRow | undefined> {
    return this.db
      .selectFrom('accounts')
      .selectAll()
      .where('ownerId', '=', ownerId)
      .where('id', '=', id)
      .executeTakeFirst()
  }

  findById(id: string): Promise<AccountRow | undefined> {
    return this.db.selectFrom('accounts').selectAll().where('id', '=', id).executeTakeFirst()
  }

  async hasExpiredBetween(after: Date, until: Date): Promise<boolean> {
    const expired = await this.db
      .selectFrom('accounts')
      .select('id')
      .where('enabled', '=', true)
      .where('tokenExpiresAt', '>', after)
      .where('tokenExpiresAt', '<=', until)
      .limit(1)
      .executeTakeFirst()

    return expired !== undefined
  }

  async update(id: string, change: Updateable<Database['accounts']>): Promise<void> {
    await this.db.updateTable('accounts').set(change).where('id', '=', id).execute()
  }

  async setLoginRefused(
    { id, secret }: Pick<AccountRow, 'id' | 'secret'>,
    loginRefused: boolean,
  ): Promise<boolean> {
    const updated = await this.db
      .updateTable('accounts')
      .set({ loginRefused })
      .where('id', '=', id)
      .where('secret', '=', secret)
      .where('loginRefused', '!=', loginRefused)
      .executeTakeFirst()

    return updated.numUpdatedRows > 0n
  }

  async delete(ownerId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .deleteFrom('accounts')
      .where('ownerId', '=', ownerId)
      .where('id', '=', id)
      .executeTakeFirst()

    return deleted.numDeletedRows > 0n
  }

  withLocked<T>(
    id: string,
    work: (row: AccountRow | undefined, accounts: AccountsRepository) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction().execute(async (transaction) => {
      const row = await transaction
        .selectFrom('accounts')
        .selectAll()
        .where('id', '=', id)
        .forUpdate()
        .executeTakeFirst()

      return work(row, new AccountsRepository(transaction))
    })
  }
}

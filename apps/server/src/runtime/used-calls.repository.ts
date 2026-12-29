import { Inject, Injectable } from '@nestjs/common'
import type { Insertable } from 'kysely'

import { DB, type Db } from '../db/database.js'
import type { Database } from '../db/schema.js'

@Injectable()
export class UsedCallsRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async record(call: Insertable<Database['usedCalls']>, now: Date): Promise<boolean> {
    await this.db.deleteFrom('usedCalls').where('expiresAt', '<', now).execute()

    const recorded = await this.db
      .insertInto('usedCalls')
      .values(call)
      .onConflict((existing) => existing.doNothing())
      .executeTakeFirst()

    return (recorded.numInsertedOrUpdatedRows ?? 0n) > 0n
  }
}

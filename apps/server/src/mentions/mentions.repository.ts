import { Inject, Injectable } from '@nestjs/common'
import { type Insertable, type Selectable, sql } from 'kysely'

import { DB, type Db } from '../db/database.js'
import type { Database } from '../db/schema.js'

export type MentionRow = Selectable<Database['mentions']>

@Injectable()
export class MentionsRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  create(mention: Insertable<Database['mentions']>): Promise<void> {
    return this.db.transaction().execute(async (transaction) => {
      await transaction
        .insertInto('mentions')
        .values(mention)
        .onConflict((existing) => existing.doNothing())
        .execute()
      await transaction
        .updateTable('accounts')
        .set({ mentionsLastAt: sql`greatest(mentions_last_at, ${mention.at})` })
        .where('id', '=', mention.account)
        .execute()
    })
  }

  listWaiting(limit: number): Promise<MentionRow[]> {
    return this.db
      .selectFrom('mentions')
      .selectAll()
      .where('contents', 'is not', null)
      .orderBy('at')
      .orderBy('account')
      .orderBy('messageId')
      .limit(limit)
      .execute()
  }

  async empty(account: string, messageId: string): Promise<void> {
    await this.db
      .updateTable('mentions')
      .set({ contents: null })
      .where('account', '=', account)
      .where('messageId', '=', messageId)
      .execute()
  }

  async deleteBefore(time: Date): Promise<void> {
    await this.db.deleteFrom('mentions').where('at', '<', time).execute()
  }

  async deleteForAccount(account: string): Promise<void> {
    await this.db.deleteFrom('mentions').where('account', '=', account).execute()
  }
}

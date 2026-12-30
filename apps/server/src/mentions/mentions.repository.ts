import { Inject, Injectable } from '@nestjs/common'
import { type Insertable, type Selectable, sql } from 'kysely'

import { DB, type Db } from '../db/database.js'
import type { Database } from '../db/schema.js'

export type MentionRow = Selectable<Database['mentions']> & { groupId: string }

@Injectable()
export class MentionsRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async create(mention: Insertable<Database['mentions']>): Promise<void> {
    await this.db
      .insertInto('mentions')
      .values(mention)
      .onConflict((existing) => existing.doNothing())
      .execute()
  }

  listWaiting(appId: string, limit: number): Promise<MentionRow[]> {
    return this.db
      .selectFrom('mentions')
      .innerJoin('mentionRules', 'mentionRules.id', 'mentions.ruleId')
      .selectAll('mentions')
      .select('mentionRules.groupId')
      .where('mentionRules.appId', '=', appId)
      .where('contents', 'is not', null)
      .orderBy('at')
      .orderBy('account')
      .orderBy('messageId')
      .limit(limit)
      .execute()
  }

  async markMentioned(account: string, at: Date): Promise<void> {
    await this.db
      .updateTable('accounts')
      .set({ mentionsLastAt: sql`greatest(mentions_last_at, ${at})` })
      .where('id', '=', account)
      .execute()
  }

  async empty(ownerId: string, account: string, messageId: string): Promise<void> {
    await this.db
      .updateTable('mentions')
      .from('accounts')
      .set({ contents: null })
      .whereRef('accounts.id', '=', 'mentions.account')
      .where('accounts.ownerId', '=', ownerId)
      .where('mentions.account', '=', account)
      .where('mentions.messageId', '=', messageId)
      .execute()
  }

  async emptyExcept(appId: string, groupIds: string[]): Promise<void> {
    await this.db
      .updateTable('mentions')
      .from('mentionRules')
      .set({ contents: null })
      .whereRef('mentionRules.id', '=', 'mentions.ruleId')
      .where('mentionRules.appId', '=', appId)
      .where(sql<boolean>`mention_rules.group_id <> all(${groupIds}::text[])`)
      .execute()
  }

  async deleteBefore(time: Date): Promise<void> {
    await this.db.deleteFrom('mentions').where('at', '<', time).execute()
  }

  async deleteForAccount(account: string): Promise<void> {
    await this.db.deleteFrom('mentions').where('account', '=', account).execute()
  }
}

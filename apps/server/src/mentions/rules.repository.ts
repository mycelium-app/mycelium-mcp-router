import { Inject, Injectable } from '@nestjs/common'
import type { Insertable, Selectable, Updateable } from 'kysely'

import { DB, type Db } from '../db/database.js'
import type { Database } from '../db/schema.js'

type NewRule = Omit<Insertable<Database['mentionRules']>, 'position'>
type RuleApp = Pick<
  Selectable<Database['apps']>,
  'name' | 'network' | 'machines' | 'groups' | 'takesMentions' | 'disconnectedAt'
>

export type RuleRow = Selectable<Database['mentionRules']> & { app: RuleApp }

@Injectable()
export class RulesRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  create(rule: NewRule): Promise<string> {
    return this.withLockedAccount(rule.accountId, async (rules, db) => {
      const last = (await rules.list(rule.accountId)).at(-1)
      const { id } = await db
        .insertInto('mentionRules')
        .values({ ...rule, position: last ? last.position + 1 : 0 })
        .returning('id')
        .executeTakeFirstOrThrow()

      return id
    })
  }

  async list(accountId: string): Promise<RuleRow[]> {
    const rows = await this.db
      .selectFrom('mentionRules')
      .innerJoin('apps', 'apps.id', 'mentionRules.appId')
      .selectAll('mentionRules')
      .select([
        'apps.name as appName',
        'apps.network',
        'apps.machines',
        'apps.groups',
        'apps.takesMentions',
        'apps.disconnectedAt',
      ])
      .where('mentionRules.accountId', '=', accountId)
      .orderBy('mentionRules.position')
      .orderBy('mentionRules.createdAt')
      .orderBy('mentionRules.id')
      .execute()

    return rows.map(({ appName, network, machines, groups, takesMentions, disconnectedAt, ...rule }) => ({
      ...rule,
      app: { name: appName, network, machines, groups, takesMentions, disconnectedAt },
    }))
  }

  async update(
    accountId: string,
    id: string,
    change: Updateable<Database['mentionRules']>,
  ): Promise<boolean> {
    const updated = await this.db
      .updateTable('mentionRules')
      .set(change)
      .where('accountId', '=', accountId)
      .where('id', '=', id)
      .executeTakeFirst()

    return updated.numUpdatedRows > 0n
  }

  reorder(accountId: string, ids: string[]): Promise<void> {
    return this.withLockedAccount(accountId, async (rules) => {
      const saved = (await rules.list(accountId)).map(({ id }) => id)
      const ordered = ids.filter((id) => saved.includes(id))
      const order = [...new Set([...ordered, ...saved])]

      for (const [position, id] of order.entries()) {
        await rules.update(accountId, id, { position })
      }
    })
  }

  async delete(accountId: string, id: string): Promise<boolean> {
    const deleted = await this.db
      .deleteFrom('mentionRules')
      .where('accountId', '=', accountId)
      .where('id', '=', id)
      .executeTakeFirst()

    return deleted.numDeletedRows > 0n
  }

  private withLockedAccount<T>(
    accountId: string,
    work: (rules: RulesRepository, db: Db) => Promise<T>,
  ): Promise<T> {
    return this.db.transaction().execute(async (transaction) => {
      await transaction.selectFrom('accounts').select('id').where('id', '=', accountId).forUpdate().execute()

      return work(new RulesRepository(transaction), transaction)
    })
  }
}

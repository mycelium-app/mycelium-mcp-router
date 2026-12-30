import { Inject, Injectable } from '@nestjs/common'
import type { Insertable, Selectable, Updateable } from 'kysely'

import { DB, type Db } from '../db/database.js'
import type { Database } from '../db/schema.js'

export type AppRow = Selectable<Database['apps']>
export type TokenPair = { accessHash: string; refreshHash: string; accessExpiresAt: Date }
export type TokenWithApp = {
  tokenId: string
  appId: string
  ownerId: string
  network: string | null
  accessExpiresAt: Date
  disconnectedAt: Date | null
}

@Injectable()
export class AppsRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  create(app: Insertable<Database['apps']>): Promise<AppRow> {
    return this.db.insertInto('apps').values(app).returningAll().executeTakeFirstOrThrow()
  }

  list(ownerId: string): Promise<AppRow[]> {
    return this.db
      .selectFrom('apps')
      .selectAll()
      .where('ownerId', '=', ownerId)
      .where('disconnectedAt', 'is', null)
      .orderBy('createdAt')
      .orderBy('id')
      .execute()
  }

  find(ownerId: string, id: string): Promise<AppRow | undefined> {
    return this.db
      .selectFrom('apps')
      .selectAll()
      .where('ownerId', '=', ownerId)
      .where('id', '=', id)
      .executeTakeFirst()
  }

  findByNetwork(ownerId: string, network: string): Promise<AppRow | undefined> {
    return this.db
      .selectFrom('apps')
      .selectAll()
      .where('ownerId', '=', ownerId)
      .where('network', '=', network)
      .executeTakeFirst()
  }

  async update(id: string, change: Updateable<Database['apps']>): Promise<void> {
    await this.db.updateTable('apps').set(change).where('id', '=', id).execute()
  }

  async delete(id: string): Promise<void> {
    await this.db.deleteFrom('apps').where('id', '=', id).execute()
  }

  async countMentionRules(ownerId: string, appId: string): Promise<number> {
    const counted = await this.db
      .selectFrom('mentionRules')
      .innerJoin('accounts', 'accounts.id', 'mentionRules.accountId')
      .select(({ fn }) => fn.countAll<string>().as('count'))
      .where('accounts.ownerId', '=', ownerId)
      .where('mentionRules.appId', '=', appId)
      .executeTakeFirst()

    return Number(counted?.count ?? 0)
  }

  async createPair(appId: string, pair: TokenPair): Promise<void> {
    await this.db
      .insertInto('appTokens')
      .values({ appId, ...pair })
      .execute()
  }

  async findByAccess(accessHash: string): Promise<TokenWithApp | undefined> {
    return this.db
      .selectFrom('appTokens')
      .innerJoin('apps', 'apps.id', 'appTokens.appId')
      .select([
        'appTokens.id as tokenId',
        'apps.id as appId',
        'apps.ownerId',
        'apps.network',
        'appTokens.accessExpiresAt',
        'apps.disconnectedAt',
      ])
      .where('accessHash', '=', accessHash)
      .executeTakeFirst()
  }

  pairOf(tokenHash: string): Promise<{ appId: string; ownerId: string } | undefined> {
    return this.db
      .selectFrom('appTokens')
      .innerJoin('apps', 'apps.id', 'appTokens.appId')
      .select(['apps.id as appId', 'apps.ownerId'])
      .where(({ or, eb }) => or([eb('accessHash', '=', tokenHash), eb('refreshHash', '=', tokenHash)]))
      .executeTakeFirst()
  }

  refreshPair(refreshHash: string, pair: TokenPair): Promise<string | undefined> {
    return this.db.transaction().execute(async (transaction) => {
      const found = await transaction
        .selectFrom('appTokens')
        .innerJoin('apps', 'apps.id', 'appTokens.appId')
        .select(['apps.id as appId', 'apps.disconnectedAt'])
        .where('refreshHash', '=', refreshHash)
        .executeTakeFirst()

      if (!found || found.disconnectedAt !== null) {
        return undefined
      }

      await transaction.selectFrom('apps').select('id').where('id', '=', found.appId).forUpdate().execute()
      await transaction
        .insertInto('appTokens')
        .values({ appId: found.appId, ...pair })
        .execute()

      return found.appId
    })
  }

  markUsed(accessHash: string, now: Date, againAfterMs: number): Promise<void> {
    return this.db.transaction().execute(async (transaction) => {
      const found = await transaction
        .selectFrom('appTokens')
        .innerJoin('apps', 'apps.id', 'appTokens.appId')
        .select(['appTokens.id as tokenId', 'apps.id as appId', 'apps.lastUsedAt', 'appTokens.usedAt'])
        .where('accessHash', '=', accessHash)
        .executeTakeFirst()

      if (!found) {
        return
      }

      await transaction.selectFrom('apps').select('id').where('id', '=', found.appId).forUpdate().execute()

      if (found.usedAt === null) {
        await transaction
          .updateTable('appTokens')
          .set({ usedAt: now })
          .where('id', '=', found.tokenId)
          .execute()
        await transaction
          .deleteFrom('appTokens')
          .where('appId', '=', found.appId)
          .where('id', '!=', found.tokenId)
          .execute()
      }

      const lastUsedAt = found.lastUsedAt
      const isDue = lastUsedAt === null || now.getTime() - lastUsedAt.getTime() >= againAfterMs

      if (isDue) {
        await transaction.updateTable('apps').set({ lastUsedAt: now }).where('id', '=', found.appId).execute()
      }
    })
  }

  async deleteTokens(appId: string): Promise<void> {
    await this.db.deleteFrom('appTokens').where('appId', '=', appId).execute()
  }
}

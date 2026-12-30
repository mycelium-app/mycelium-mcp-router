import { Inject, Injectable } from '@nestjs/common'
import type { Insertable, Selectable } from 'kysely'

import { DB, type Db } from '../db/database.js'
import type { Database } from '../db/schema.js'

type AuthorizationCodeRow = Selectable<Database['authorizationCodes']>

@Injectable()
export class OauthRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async createCode(code: Insertable<Database['authorizationCodes']>): Promise<void> {
    await this.db.insertInto('authorizationCodes').values(code).execute()
  }

  async takeCode(codeHash: string, now: Date): Promise<AuthorizationCodeRow | undefined> {
    await this.db.deleteFrom('authorizationCodes').where('expiresAt', '<=', now).execute()

    return this.db
      .deleteFrom('authorizationCodes')
      .where('codeHash', '=', codeHash)
      .returningAll()
      .executeTakeFirst()
  }
}

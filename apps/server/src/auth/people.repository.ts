import { Inject, Injectable } from '@nestjs/common'

import { DB, type Db } from '../db/database.js'
import type { Person } from './actor.js'

@Injectable()
export class PeopleRepository {
  constructor(@Inject(DB) private readonly db: Db) {}

  async save(identity: { issuer: string; subject: string; name: string }): Promise<string> {
    const saved = await this.db
      .insertInto('users')
      .values(identity)
      .onConflict((existing) => existing.columns(['issuer', 'subject']).doUpdateSet({ name: identity.name }))
      .returning('id')
      .executeTakeFirstOrThrow()

    return saved.id
  }

  async createSession(session: { tokenHash: string; userId: string; expiresAt: Date }): Promise<void> {
    await this.db.insertInto('sessions').values(session).execute()
  }

  async findBySession(tokenHash: string, now: Date): Promise<Person | undefined> {
    const found = await this.db
      .selectFrom('sessions')
      .innerJoin('users', 'users.id', 'sessions.userId')
      .select(['users.id', 'users.name'])
      .where('tokenHash', '=', tokenHash)
      .where('expiresAt', '>', now)
      .executeTakeFirst()

    return found && { ownerId: found.id, name: found.name }
  }

  async deleteSession(tokenHash: string): Promise<void> {
    await this.db.deleteFrom('sessions').where('tokenHash', '=', tokenHash).execute()
  }

  async deleteExpiredSessions(now: Date): Promise<void> {
    await this.db.deleteFrom('sessions').where('expiresAt', '<=', now).execute()
  }
}

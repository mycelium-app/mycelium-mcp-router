import { Controller, Get, Inject } from '@nestjs/common'
import { sql } from 'kysely'

import { Public } from '../auth/actor.js'

import { unavailable } from '../common/problem.js'
import { DATABASE_TIMEOUT_MS } from '../constants.js'
import { DB, type Db } from '../db/database.js'
import { BootService } from './boot.service.js'

@Public()
@Controller()
export class HealthController {
  constructor(
    @Inject(BootService) private readonly boot: BootService,
    @Inject(DB) private readonly db: Db,
  ) {}

  @Get('healthz')
  health(): { status: 'ok' } {
    return { status: 'ok' }
  }

  @Get('readyz')
  async ready(): Promise<{ status: 'ok' }> {
    const status = this.boot.status

    if (!status.ready) {
      throw unavailable('not_ready', status.reason)
    }

    const answered = await Promise.race([
      sql`select 1`.execute(this.db).then(
        () => true,
        () => false,
      ),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), DATABASE_TIMEOUT_MS).unref()),
    ])

    if (!answered) {
      throw unavailable('not_ready', 'The database cannot be reached. See the server log.')
    }

    return { status: 'ok' }
  }
}

import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
  type OnApplicationShutdown,
} from '@nestjs/common'
import { sql } from 'kysely'
import { type Migration, Migrator } from 'kysely/migration'

import { CONFIG, type Config } from '../config/config.js'
import { MIGRATION_LOCK, RETRY_FIRST_MS, RETRY_LONGEST_MS } from '../constants.js'
import { DB, type Db } from '../db/database.js'

export const MIGRATIONS = Symbol('MIGRATIONS')

type Status = { ready: true } | { ready: false; reason: string }

@Injectable()
export class BootService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('Boot')
  private current: Status = {
    ready: false,
    reason: 'Database migrations are still running. Try again shortly.',
  }
  private retry: NodeJS.Timeout | undefined
  private delay = RETRY_FIRST_MS
  private firstAttempt: Promise<void> = Promise.resolve()
  private readonly readiness = Promise.withResolvers<void>()

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
    @Inject(MIGRATIONS) private readonly migrations: Record<string, Migration>,
  ) {}

  get status(): Status {
    return this.current
  }

  settled(): Promise<void> {
    return this.firstAttempt
  }

  whenReady(): Promise<void> {
    return this.readiness.promise
  }

  onApplicationBootstrap(): void {
    this.firstAttempt = this.attempt()
  }

  async onApplicationShutdown(): Promise<void> {
    clearTimeout(this.retry)
    await this.firstAttempt
    await this.db.destroy()
  }

  private async attempt(): Promise<void> {
    try {
      const failure = this.config.skipMigrations ? await this.pending() : await this.migrate()

      if (failure) {
        this.fail('The database is not up to date. See the server log.', failure)

        return
      }

      this.current = { ready: true }
      this.readiness.resolve()
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error)

      this.fail('The database cannot be reached. See the server log.', detail)
      this.retry = setTimeout(() => void this.attempt(), this.delay)
      this.retry.unref()
      this.delay = Math.min(this.delay * 2, RETRY_LONGEST_MS)
    }
  }

  private migrate(): Promise<string | undefined> {
    return this.db.connection().execute(async (connection) => {
      await sql`select pg_advisory_lock(${MIGRATION_LOCK})`.execute(connection)

      try {
        const { error, results } = await new Migrator({
          db: connection,
          provider: { getMigrations: async () => this.migrations },
        }).migrateToLatest()

        if (!error) {
          return undefined
        }

        const failed = results?.find((result) => result.status === 'Error')?.migrationName ?? 'migration'

        return `${failed} failed: ${error instanceof Error ? error.message : String(error)}`
      } finally {
        await sql`select pg_advisory_unlock(${MIGRATION_LOCK})`.execute(connection)
      }
    })
  }

  private async pending(): Promise<string | undefined> {
    const known = await new Migrator({
      db: this.db,
      provider: { getMigrations: async () => this.migrations },
    }).getMigrations()
    const names = known.filter((migration) => !migration.executedAt).map((migration) => migration.name)

    return names.length > 0 ? `SKIP_MIGRATIONS is set and these are pending: ${names.join(', ')}` : undefined
  }

  private fail(reason: string, detail: string): void {
    const repeated = !this.current.ready && this.current.reason === reason
    this.current = { ready: false, reason }

    if (!repeated) {
      this.logger.error(`\n==== MCP ROUTER IS NOT READY ====\n${detail}\n================================`)
    }
  }
}

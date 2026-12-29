import { CamelCasePlugin, Kysely, PostgresDialect } from 'kysely'
import pg from 'pg'

import type { Database } from './schema.js'

export const DB = Symbol('DB')

export type Db = Kysely<Database>

const BIGINT_TYPE = 20

export function createDb(connectionString: string): Db {
  const types = new pg.TypeOverrides()
  types.setTypeParser(BIGINT_TYPE, Number)

  const pool = new pg.Pool({ connectionString, max: 10, types })
  pool.on('error', () => undefined)

  return new Kysely<Database>({
    dialect: new PostgresDialect({ pool }),
    plugins: [new CamelCasePlugin({ maintainNestedObjectKeys: true })],
  })
}

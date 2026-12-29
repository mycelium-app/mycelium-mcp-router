import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import { MessageSchema, create } from '@actual-app/crdt'
import { unzipSync } from 'fflate'

import { textAt } from '../../common/values.js'
import type { Credentials } from '../service.js'
import { ServiceError } from '../service.js'

import {
  SignedOut,
  Stale,
  download,
  find,
  newNodeId,
  signIn,
  sync,
  type Remote,
  type Stamped,
} from './sync.js'

export const DRIFT_MILLIS = 5 * 60 * 1000
export const FIRST_TIMESTAMP = '1970-01-01T00:00:00.000Z-0000-0000000000000000'
export const IGNORED_DATASETS = ['prefs', 'spreadsheet_cells']
export const DATABASE_ENTRY = 'db.sqlite'
const WAL_FORMAT = 2
const ROLLBACK_FORMAT = 1
const FORMAT_BYTES = [18, 19]
const MOST_DATABASE_BYTES = 512 * 1024 * 1024

export type Cell = { type: 'null' } | { type: 'number'; value: number } | { type: 'text'; value: string }

export type Change = { dataset: string; row: string; column: string; value: Cell }

export function cellDecode(value: string): Cell | null {
  if (value.startsWith('0:')) {
    return { type: 'null' }
  }

  if (value.startsWith('N:')) {
    const number = value.length === 2 ? NaN : Number(value.slice(2))

    return Number.isNaN(number) ? null : { type: 'number', value: number }
  }

  if (value.startsWith('S:')) {
    return { type: 'text', value: value.slice(2) }
  }

  return null
}

function numberText(value: number): string {
  if (Number.isInteger(value)) {
    return BigInt(value).toString()
  }

  return String(value)
}

export function cellEncode(cell: Cell): string {
  if (cell.type === 'null') {
    return '0:'
  }

  if (cell.type === 'number') {
    return `N:${numberText(cell.value)}`
  }

  return `S:${cell.value}`
}

export function textCell(value: string): Cell {
  return { type: 'text', value }
}

export function numberCell(value: number): Cell {
  return { type: 'number', value }
}

export function cellText(row: Record<string, unknown>, column: string): string | null {
  const value = row[column]

  return typeof value === 'string' ? value : null
}

export function roundAway(value: number): number {
  return Math.sign(value) * Math.floor(Math.abs(value) + 0.5)
}

export function cellNumber(row: Record<string, unknown>, column: string): number {
  const value = row[column]

  if (typeof value === 'bigint') {
    return Number(value)
  }

  if (typeof value === 'number') {
    return Number.isInteger(value) ? value : roundAway(value)
  }

  return 0
}

export function timestampAt(millis: number, counter: number, node: string): string {
  const at = new Date(millis).toISOString()
  const stamp = counter.toString(16).toUpperCase().padStart(4, '0')

  return `${at}-${stamp}-${node}`
}

export function millisOf(timestamp: string): number | null {
  const millis = Date.parse(timestamp.slice(0, 24))

  return Number.isNaN(millis) ? null : millis
}

export function sinceBefore(millis: number): string {
  return timestampAt(Math.max(millis - DRIFT_MILLIS, 0), 0, '0000000000000000')
}

function quoted(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`
}

function notOpen(): ServiceError {
  return new ServiceError(
    'The budget file the Actual server sent is not one Mycelium can open. Open the budget in Actual Budget once so it uploads a fresh copy, then try again.',
  )
}

export function databaseOf(zipped: Uint8Array): Buffer {
  let entry: Uint8Array | undefined

  try {
    entry = unzipSync(zipped, {
      filter: (file) => file.name === DATABASE_ENTRY && file.originalSize <= MOST_DATABASE_BYTES,
    })[DATABASE_ENTRY]
  } catch {
    throw notOpen()
  }

  if (!entry) {
    throw notOpen()
  }

  const bytes = Buffer.from(entry)

  for (const offset of FORMAT_BYTES) {
    if (bytes[offset] === WAL_FORMAT) {
      bytes[offset] = ROLLBACK_FORMAT
    }
  }

  return bytes
}

export function fingerprintOf(credentials: Credentials): string {
  const hash = createHash('sha256')

  for (const part of [
    credentials.address,
    credentials.secret,
    textAt(credentials.settings, 'budget_sync_id') ?? '',
    textAt(credentials.settings, 'encryption_password') ?? '',
  ]) {
    const length = Buffer.alloc(8)

    length.writeBigUInt64LE(BigInt(Buffer.byteLength(part)))
    hash.update(length)
    hash.update(part)
  }

  return hash.digest('hex')
}

export class Budget {
  private readonly columns = new Map<string, Set<string>>()
  private lastMillis = 0
  private counter = 0
  readonly fingerprint: string

  private constructor(
    private readonly credentials: Credentials,
    public token: string,
    readonly remote: Remote,
    readonly database: DatabaseSync,
    public since: string,
    readonly node: string,
  ) {
    this.fingerprint = fingerprintOf(credentials)
  }

  static async open(credentials: Credentials): Promise<Budget> {
    const syncId = textAt(credentials.settings, 'budget_sync_id') ?? ''
    const encryptionPassword = textAt(credentials.settings, 'encryption_password')
    const token = await signIn(credentials.address, credentials.secret)
    const remote = await find(credentials.address, token, syncId, encryptionPassword)
    const zipped = await download(credentials.address, token, remote)
    const bytes = databaseOf(new Uint8Array(zipped))
    const database = new DatabaseSync(':memory:')

    database.enableDefensive(true)

    let newest: string | null

    try {
      database.deserialize(bytes)
      newest = Budget.scalar(database, 'select max(timestamp) from messages_crdt') as string | null
    } catch {
      database.close()
      throw notOpen()
    }

    const newestMillis = newest === null ? null : millisOf(newest)
    const since = newestMillis === null ? FIRST_TIMESTAMP : sinceBefore(newestMillis)
    const budget = new Budget(credentials, token, remote, database, since, newNodeId())

    try {
      await budget.exchange([])
    } catch (error) {
      budget.close()
      throw error
    }

    return budget
  }

  private static scalar(database: DatabaseSync, statement: string): unknown {
    const row = database.prepare(statement).get() as Record<string, unknown> | undefined

    return row === undefined ? null : (Object.values(row)[0] ?? null)
  }

  close(): void {
    this.database.close()
  }

  stamp(): string {
    const now = Date.now()

    if (now > this.lastMillis) {
      this.lastMillis = now
      this.counter = 0
    } else {
      this.counter = (this.counter + 1) & 0xffff
    }

    return timestampAt(this.lastMillis, this.counter, this.node)
  }

  async exchange(outgoing: Stamped[]): Promise<void> {
    const started = Date.now()
    let incoming: Stamped[]

    try {
      incoming = await sync(this.credentials.address, this.token, this.remote, this.since, outgoing)
    } catch (error) {
      if (error instanceof SignedOut) {
        this.token = await signIn(this.credentials.address, this.credentials.secret)
        incoming = await sync(this.credentials.address, this.token, this.remote, this.since, outgoing)
      } else {
        throw error
      }
    }

    for (const stamped of [...outgoing, ...incoming]) {
      this.apply(stamped)
    }

    this.since = sinceBefore(started)
  }

  private knownColumns(dataset: string): Set<string> {
    let columns = this.columns.get(dataset)

    if (!columns) {
      let rows: Record<string, unknown>[]

      try {
        rows = this.database.prepare('select name from pragma_table_info(?)').all(dataset) as Record<
          string,
          unknown
        >[]
      } catch (error) {
        throw new ServiceError(`Mycelium could not read the budget: ${errorText(error)}`)
      }

      columns = new Set(rows.map((row) => String(row.name)))
      this.columns.set(dataset, columns)
    }

    return columns
  }

  apply(stamped: Stamped): void {
    const { dataset, row, column, value } = stamped.message
    const cell = cellDecode(value)

    if (!cell || IGNORED_DATASETS.includes(dataset) || !this.knownColumns(dataset).has(column)) {
      return
    }

    try {
      const recorded = this.database
        .prepare('select 1 from messages_crdt where timestamp = ?')
        .get(stamped.timestamp)

      if (recorded !== undefined) {
        return
      }

      const newer = this.database
        .prepare(
          'select 1 from messages_crdt where dataset = ? and row = ? and column = ? and timestamp > ? limit 1',
        )
        .get(dataset, row, column, stamped.timestamp)

      if (newer === undefined) {
        const table = quoted(dataset)
        const field = quoted(column)
        const exists = this.database.prepare(`select 1 from ${table} where id = ?`).get(row)
        const statement = exists
          ? `update ${table} set ${field} = ? where id = ?`
          : `insert into ${table} (${field}, id) values (?, ?)`
        const update = this.database.prepare(statement)

        if (cell.type === 'null') {
          update.run(null, row)
        } else if (cell.type === 'number') {
          update.run(
            Number.isInteger(cell.value) && Math.abs(cell.value) < 9.223372036854776e18
              ? BigInt(cell.value)
              : cell.value,
            row,
          )
        } else {
          update.run(cell.value, row)
        }
      }

      this.database
        .prepare('insert into messages_crdt (timestamp, dataset, row, column, value) values (?, ?, ?, ?, ?)')
        .run(stamped.timestamp, dataset, row, column, Buffer.from(value, 'utf8'))
    } catch (error) {
      if (error instanceof ServiceError) {
        throw error
      }

      throw new ServiceError(`Mycelium could not apply a change to the budget: ${errorText(error)}`)
    }
  }

  async write(changes: Change[]): Promise<void> {
    const outgoing: Stamped[] = changes.map((change) => ({
      timestamp: this.stamp(),
      message: create(MessageSchema, {
        dataset: change.dataset,
        row: change.row,
        column: change.column,
        value: cellEncode(change.value),
      }),
    }))

    await this.exchange(outgoing)
  }

  has(table: string, column: string): boolean {
    try {
      return this.knownColumns(table).has(column)
    } catch {
      return false
    }
  }

  rowExists(table: string, id: string): boolean {
    try {
      return (
        this.database
          .prepare(`select 1 from ${quoted(table)} where id = ? and coalesce(tombstone, 0) = 0`)
          .get(id) !== undefined
      )
    } catch (error) {
      throw new ServiceError(`Mycelium could not read the budget: ${errorText(error)}`)
    }
  }

  rows(statement: string, binds: string[]): Record<string, unknown>[] {
    try {
      return this.database.prepare(statement).all(...binds) as Record<string, unknown>[]
    } catch (error) {
      throw new ServiceError(`Mycelium could not read the budget: ${errorText(error)}`)
    }
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

async function explained<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof SignedOut) {
      throw new ServiceError(
        'The Actual server signed Mycelium out. Check the server password, then try again.',
      )
    }

    if (error instanceof Stale) {
      throw new ServiceError(
        'The budget changed on the Actual server in a way Mycelium has to download again. Try again.',
      )
    }

    throw error
  }
}

export async function verifyBudget(credentials: Credentials): Promise<void> {
  const budget = await explained(() => Budget.open(credentials))

  budget.close()
}

type Slot = { queue: Promise<void>; budget: Budget | null }

const OPEN = new Map<string, Slot>()

async function ready(slot: Slot, credentials: Credentials): Promise<Budget> {
  if (slot.budget?.fingerprint === fingerprintOf(credentials)) {
    try {
      await slot.budget.exchange([])

      return slot.budget
    } catch (error) {
      if (!(error instanceof Stale)) {
        throw error
      }
    }
  }

  slot.budget?.close()
  slot.budget = null
  slot.budget = await Budget.open(credentials)

  return slot.budget
}

export async function withBudget<T>(
  accountId: string,
  credentials: Credentials,
  work: (budget: Budget) => Promise<T>,
): Promise<T> {
  const slot = OPEN.get(accountId) ?? { queue: Promise.resolve(), budget: null }

  OPEN.set(accountId, slot)

  const run = slot.queue.then(() => explained(async () => work(await ready(slot, credentials))))

  slot.queue = run.then(
    () => undefined,
    () => undefined,
  )

  return run
}

export function forgetBudget(accountId: string): void {
  const slot = OPEN.get(accountId)

  OPEN.delete(accountId)
  void slot?.queue.then(() => slot.budget?.close())
}

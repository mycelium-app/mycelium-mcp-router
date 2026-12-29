import { Buffer } from 'node:buffer'
import { randomBytes, randomUUID } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

import {
  EncryptedDataSchema,
  MessageEnvelopeSchema,
  MessageSchema,
  SyncRequestSchema,
  SyncResponseSchema,
  create,
  fromBinary,
  toBinary,
  type Message,
  type MessageEnvelope,
} from '@actual-app/crdt'
import express from 'express'
import { zipSync } from 'fflate'
import { DatabaseSync } from 'node:sqlite'

import { BudgetKey, type Stamped } from '../services/actual/sync.js'
import { timestampAt } from '../services/actual/budget.js'
import { dayText } from '../services/actual/month.js'

export const SERVER_PASSWORD = 'server-password-1'
export const BUDGET_PASSWORD = 'budget-key-9'

const ITERATIONS = 10_000
const OTHER_NODE = 'aaaaaaaaaaaaaaaa'

export type SeenRequest = { method: string; path: string; headers: Record<string, unknown>; body: Buffer }

type BudgetState = {
  syncId: string
  fileId: string
  db: DatabaseSync
  key: BudgetKey | null
  keyId: string
  salt: string
  test: string
  meta: { iv: string; authTag: string } | null
  fileSealed?: Uint8Array
}

type ServerState = {
  budgets: Map<string, BudgetState>
  tokens: Set<string>
  loginCount: number
  downloadCount: number
  failNextSync: boolean
  failNextWrite: boolean
  file: Buffer | null
  invalidateNextToken: boolean
  seen: SeenRequest[]
}

export type ActualStandIn = {
  address: string
  plainSyncId: string
  encryptedSyncId: string
  monthsSyncId: string
  state: ServerState
  changeNotesFromAnotherClient(syncId: string, transaction: string, notes: string): void
  injectMessage(
    syncId: string,
    timestamp: string,
    dataset: string,
    row: string,
    column: string,
    value: string,
  ): void
  transactionsSeenByAnotherClient(syncId: string, account: string): Record<string, unknown>[]
  close(): Promise<void>
}

function createSchema(db: DatabaseSync): void {
  db.exec(`
    create table messages_crdt (timestamp text primary key, dataset text, row text, column text, value blob);
    create table accounts (id text primary key, name text, offbudget integer, closed integer, tombstone integer default 0);
    create table transactions (id text primary key, acct text, date integer, amount integer, description text, category text, notes text, cleared integer, tombstone integer default 0, isParent integer default 0, sort_order integer);
    create table payees (id text primary key, name text, transfer_acct text, tombstone integer default 0);
    create table payee_mapping (id text primary key, targetId text);
    create table category_mapping (id text primary key, transferId text);
    create table categories (id text primary key, name text, is_income integer, hidden integer, cat_group text, sort_order integer, tombstone integer default 0);
    create table category_groups (id text primary key, name text, is_income integer, hidden integer, sort_order integer, tombstone integer default 0);
    create table zero_budgets (id text primary key, month integer, category text, amount integer, carryover integer);
    create table zero_budget_months (id text primary key, buffered integer);
    create table preferences (id text primary key, value text);
  `)
}

function insertHousehold(db: DatabaseSync): void {
  const account = db.prepare('insert into accounts (id, name, offbudget, closed) values (?, ?, ?, ?)')

  account.run('y-current', 'Current account', 0, 0)
  account.run('y-savings', 'Rainy day', 1, 0)

  const group = db.prepare(
    'insert into category_groups (id, name, is_income, hidden, sort_order) values (?, ?, ?, ?, ?)',
  )

  group.run('y-internal', 'Internal Master Category', 1, 0, 0)
  group.run('y-bills', 'Bills', 0, 0, 1)
  group.run('y-food', 'Food', 0, 0, 2)

  const category = db.prepare(
    'insert into categories (id, name, is_income, hidden, cat_group, sort_order) values (?, ?, ?, ?, ?, ?)',
  )

  category.run('y-ready', 'Inflow: Ready to Assign', 1, 0, 'y-internal', 0)
  category.run('y-rent', 'Rent', 0, 0, 'y-bills', 0)
  category.run('y-groceries', 'Groceries', 0, 0, 'y-food', 0)
  category.run('y-eating-out', 'Eating out', 0, 0, 'y-food', 1)

  const payee = db.prepare('insert into payees (id, name, transfer_acct) values (?, ?, null)')

  payee.run('y-shop', 'Corner Shop')
  payee.run('y-landlord', 'Atlas Lettings')
  payee.run('y-employer', 'Orion Studio')

  const transaction = db.prepare(
    'insert into transactions (id, acct, date, amount, description, category, notes, cleared, sort_order) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )

  transaction.run('y-pay', 'y-current', 20261001, 250000, 'y-employer', 'y-ready', 'October pay', 1, 1)
  transaction.run('y-rent-paid', 'y-current', 20261002, -90000, 'y-landlord', 'y-rent', null, 1, 2)
  transaction.run('y-milk', 'y-current', 20261005, -1250, 'y-shop', 'y-groceries', 'Milk and bread', 0, 3)

  const budget = db.prepare(
    'insert into zero_budgets (id, month, category, amount, carryover) values (?, ?, ?, ?, ?)',
  )

  budget.run('2026-10-y-rent', 202610, 'y-rent', 90000, 0)
  budget.run('2026-10-y-groceries', 202610, 'y-groceries', 30000, 0)

  db.prepare('insert into zero_budget_months (id, buffered) values (?, ?)').run('2026-10', 0)
  db.prepare('insert into preferences (id, value) values (?, ?)').run('budgetType', 'zero')
}

function insertMonths(db: DatabaseSync): void {
  db.prepare('insert into accounts (id, name, offbudget, closed) values (?, ?, ?, ?)').run(
    'm-current',
    'Months account',
    0,
    0,
  )
  db.prepare(
    'insert into category_groups (id, name, is_income, hidden, sort_order) values (?, ?, ?, ?, ?)',
  ).run('g-exp', 'Expenses', 0, 0, 0)
  db.prepare(
    'insert into categories (id, name, is_income, hidden, cat_group, sort_order) values (?, ?, ?, ?, ?, ?)',
  ).run('c-carry', 'Carryover category', 0, 0, 'g-exp', 0)

  const transaction = db.prepare(
    'insert into transactions (id, acct, date, amount, description, category, notes, cleared, sort_order) values (?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )

  transaction.run('m-1', 'm-current', 20260815, -15000, null, 'c-carry', 'August overspend', 1, 1)
  transaction.run('m-2', 'm-current', 20260915, -8000, null, 'c-carry', 'September spend', 1, 2)

  const budget = db.prepare(
    'insert into zero_budgets (id, month, category, amount, carryover) values (?, ?, ?, ?, ?)',
  )

  budget.run('2026-08-c-carry', 202608, 'c-carry', 10000, 1)
  budget.run('2026-09-c-carry', 202609, 'c-carry', 10000, 0)

  db.prepare('insert into zero_budget_months (id, buffered) values (?, ?)').run('2026-10', 2000)
  db.prepare('insert into preferences (id, value) values (?, ?)').run('budgetType', 'zero')
}

function knownColumns(db: DatabaseSync, dataset: string): Set<string> {
  const rows = db.prepare('select name from pragma_table_info(?)').all(dataset) as { name: string }[]

  return new Set(rows.map((row) => row.name))
}

function applyStamped(state: BudgetState, stamped: Stamped): void {
  const { dataset, row, column, value } = stamped.message

  if (!knownColumns(state.db, dataset).has(column)) {
    return
  }

  const exists = state.db.prepare(`select 1 from "${dataset}" where id = ?`).get(row)
  const statement = exists
    ? `update "${dataset}" set "${column}" = ? where id = ?`
    : `insert into "${dataset}" ("${column}", id) values (?, ?)`
  const cell = value.startsWith('S:')
    ? value.slice(2)
    : value.startsWith('N:')
      ? Number(value.slice(2))
      : null

  state.db.prepare(statement).run(cell, row)
  state.db
    .prepare('insert into messages_crdt (timestamp, dataset, row, column, value) values (?, ?, ?, ?, ?)')
    .run(stamped.timestamp, dataset, row, column, Buffer.from(value, 'utf8'))
}

function envelopeFor(state: BudgetState, stamped: Stamped): MessageEnvelope {
  const plain = toBinary(MessageSchema, stamped.message)

  if (state.key) {
    const sealed = state.key.seal(plain)

    return create(MessageEnvelopeSchema, {
      timestamp: stamped.timestamp,
      isEncrypted: true,
      content: toBinary(EncryptedDataSchema, sealed),
    })
  }

  return create(MessageEnvelopeSchema, { timestamp: stamped.timestamp, isEncrypted: false, content: plain })
}

function stampNow(): string {
  return timestampAt(Date.now(), 0, OTHER_NODE)
}

async function makeBudget(
  syncId: string,
  encrypted: boolean,
  seed: (db: DatabaseSync) => void,
): Promise<BudgetState> {
  const db = new DatabaseSync(':memory:')

  db.enableDefensive(true)
  createSchema(db)
  seed(db)

  const state: BudgetState = {
    syncId,
    fileId: randomUUID(),
    db,
    key: null,
    keyId: '',
    salt: '',
    test: '',
    meta: null,
  }

  if (encrypted) {
    const keyId = randomUUID()
    const salt = randomBytes(16).toString('hex')
    const key = await BudgetKey.derive(keyId, BUDGET_PASSWORD, salt, ITERATIONS)
    const sealed = key.seal(Buffer.from('actual-key-test'))

    state.key = key
    state.keyId = keyId
    state.salt = salt
    state.test = JSON.stringify({
      kdf: { algorithm: 'pbkdf2-sha512', iterations: ITERATIONS },
      value: sealed.data.toString('base64'),
      meta: { iv: sealed.iv.toString('base64'), authTag: sealed.authTag.toString('base64') },
    })

    const zip = zipSync({ 'db.sqlite': new Uint8Array(db.serialize()) })
    const fileSealed = key.seal(zip)

    state.meta = {
      iv: fileSealed.iv.toString('base64'),
      authTag: fileSealed.authTag.toString('base64'),
    }
    state.fileSealed = fileSealed.data
  }

  return state
}

export async function startActualServer(): Promise<ActualStandIn> {
  const state: ServerState = {
    budgets: new Map(),
    tokens: new Set(),
    loginCount: 0,
    downloadCount: 0,
    failNextSync: false,
    failNextWrite: false,
    file: null,
    invalidateNextToken: false,
    seen: [],
  }

  const plain = await makeBudget('sync-plain', false, insertHousehold)
  const encrypted = await makeBudget('sync-encrypted', true, insertHousehold)
  const months = await makeBudget('sync-months', false, insertMonths)

  state.budgets.set(plain.syncId, plain)
  state.budgets.set(encrypted.syncId, encrypted)
  state.budgets.set(months.syncId, months)

  const app = express()

  app.use(express.raw({ type: () => true, limit: '600mb' }))
  app.use((request, _response, next) => {
    state.seen.push({
      method: request.method,
      path: request.path,
      headers: request.headers as Record<string, unknown>,
      body: Buffer.isBuffer(request.body) ? request.body : Buffer.alloc(0),
    })
    next()
  })

  app.post('/account/login', (request, response) => {
    const body = JSON.parse((request.body as Buffer).toString('utf8') || '{}') as { password?: string }

    state.loginCount += 1

    if (body.password === SERVER_PASSWORD) {
      const token = `token-${state.loginCount}`

      state.tokens.add(token)
      response.json({ status: 'ok', data: { token } })
    } else {
      response.status(400).json({ status: 'error', message: 'Invalid password' })
    }
  })

  const authenticated = (request: express.Request, response: express.Response, next: () => void): void => {
    if (state.invalidateNextToken) {
      state.invalidateNextToken = false
      state.tokens.clear()
      response.status(401).json({ status: 'error', message: 'unknown token' })

      return
    }

    if (!state.tokens.has(String(request.headers['x-actual-token'] ?? ''))) {
      response.status(401).json({ status: 'error', message: 'unknown token' })

      return
    }

    next()
  }

  app.get('/sync/list-user-files', authenticated, (_request, response) => {
    response.json({
      status: 'ok',
      data: [...state.budgets.values()].map((budget) => ({
        fileId: budget.fileId,
        groupId: budget.syncId,
        deleted: 0,
        ...(budget.key ? { encryptKeyId: budget.keyId } : { encryptKeyId: '' }),
      })),
    })
  })

  app.post('/sync/user-get-key', authenticated, (request, response) => {
    const body = JSON.parse((request.body as Buffer).toString('utf8') || '{}') as { fileId?: string }
    const budget = [...state.budgets.values()].find((entry) => entry.fileId === body.fileId)

    if (!budget?.key) {
      response.status(404).json({ status: 'error', message: 'no key' })

      return
    }

    response.json({ status: 'ok', data: { id: budget.keyId, salt: budget.salt, test: budget.test } })
  })

  app.get('/sync/get-user-file-info', authenticated, (request, response) => {
    const budget = [...state.budgets.values()].find(
      (entry) => entry.fileId === String(request.headers['x-actual-file-id'] ?? ''),
    )

    if (!budget) {
      response.status(404).json({ status: 'error', message: 'no file' })

      return
    }

    response.json({ status: 'ok', data: { fileId: budget.fileId, encryptMeta: budget.meta } })
  })

  app.get('/sync/download-user-file', authenticated, (request, response) => {
    const budget = [...state.budgets.values()].find(
      (entry) => entry.fileId === String(request.headers['x-actual-file-id'] ?? ''),
    )

    if (!budget) {
      response.status(404).json({ status: 'error', message: 'no file' })

      return
    }

    state.downloadCount += 1

    if (state.file) {
      response.type('application/zip').send(state.file)

      return
    }

    if (budget.key && budget.fileSealed) {
      response.type('application/octet-stream').send(Buffer.from(budget.fileSealed))
    } else {
      response
        .type('application/zip')
        .send(Buffer.from(zipSync({ 'db.sqlite': new Uint8Array(budget.db.serialize()) })))
    }
  })

  app.post('/sync/sync', authenticated, (request, response) => {
    if (state.failNextSync) {
      state.failNextSync = false
      response.status(400).json({ status: 'error', message: 'stale' })

      return
    }

    const request_ = fromBinary(SyncRequestSchema, new Uint8Array(request.body as Buffer))
    const target = [...state.budgets.values()].find((entry) => entry.fileId === request_.fileId)

    if (!target) {
      response.status(404).json({ status: 'error', message: 'no file' })

      return
    }

    if (state.failNextWrite && request_.messages.length > 0) {
      state.failNextWrite = false
      response.status(400).json({ status: 'error', message: 'stale' })

      return
    }

    for (const envelope of request_.messages) {
      let plain: Uint8Array

      if (!envelope.isEncrypted) {
        plain = envelope.content
      } else {
        if (!target.key) {
          response.status(400).json({ status: 'error', message: 'not encrypted' })

          return
        }

        const sealed = fromBinary(EncryptedDataSchema, envelope.content)
        const opened = target.key.open(sealed.iv, sealed.authTag, sealed.data)

        if (!opened) {
          response.status(400).json({ status: 'error', message: 'bad tag' })

          return
        }

        plain = new Uint8Array(opened)
      }

      const message: Message = fromBinary(MessageSchema, plain)

      applyStamped(target, { timestamp: envelope.timestamp, message })
    }

    const rows = target.db
      .prepare(
        'select timestamp, dataset, row, column, value from messages_crdt where timestamp > ? order by timestamp',
      )
      .all(request_.since) as {
      timestamp: string
      dataset: string
      row: string
      column: string
      value: Buffer
    }[]

    const answer = create(SyncResponseSchema, {
      messages: rows.map((row): MessageEnvelope =>
        envelopeFor(target, {
          timestamp: row.timestamp,
          message: create(MessageSchema, {
            dataset: row.dataset,
            row: row.row,
            column: row.column,
            value: Buffer.from(row.value).toString('utf8'),
          }),
        }),
      ),
      merkle: '',
    })

    response.type('application/actual-sync').send(Buffer.from(toBinary(SyncResponseSchema, answer)))
  })

  const server: Server = createServer(app)

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))

  const port = (server.address() as AddressInfo).port

  return {
    address: `http://127.0.0.1:${port}`,
    plainSyncId: plain.syncId,
    encryptedSyncId: encrypted.syncId,
    monthsSyncId: months.syncId,
    state,
    changeNotesFromAnotherClient(syncId, transaction, notes) {
      const budget = state.budgets.get(syncId)

      if (!budget) {
        throw new Error(`no budget ${syncId}`)
      }

      budget.db.prepare('update transactions set notes = ? where id = ?').run(notes, transaction)

      const timestamp = stampNow()

      budget.db
        .prepare('insert into messages_crdt (timestamp, dataset, row, column, value) values (?, ?, ?, ?, ?)')
        .run(timestamp, 'transactions', transaction, 'notes', Buffer.from(`S:${notes}`, 'utf8'))
    },
    injectMessage(syncId, timestamp, dataset, row, column, value) {
      const budget = state.budgets.get(syncId)

      if (!budget) {
        throw new Error(`no budget ${syncId}`)
      }

      budget.db
        .prepare('insert into messages_crdt (timestamp, dataset, row, column, value) values (?, ?, ?, ?, ?)')
        .run(timestamp, dataset, row, column, Buffer.from(value, 'utf8'))
    },
    transactionsSeenByAnotherClient(syncId, account) {
      const budget = state.budgets.get(syncId)

      if (!budget) {
        throw new Error(`no budget ${syncId}`)
      }

      const rows = budget.db
        .prepare(
          'select id, date, amount, description as payee, category, notes, cleared from transactions where acct = ? and tombstone = 0 order by date',
        )
        .all(account) as Record<string, unknown>[]

      return rows.map((row) => ({
        ...row,
        date: dayText(Number(row.date)),
        cleared: row.cleared === 1,
      }))
    },
    async close() {
      for (const budget of state.budgets.values()) {
        budget.db.close()
      }

      await new Promise<void>((resolve) => server.close(() => resolve()))
    },
  }
}

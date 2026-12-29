import { Buffer } from 'node:buffer'

import { zipSync } from 'fflate'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connectAgent, type TestAgent } from '../../testing/agent.js'
import {
  BUDGET_PASSWORD,
  SERVER_PASSWORD,
  startActualServer,
  type ActualStandIn,
} from '../../testing/actual-server.js'
import { startStandIn } from '../../testing/stand-in.js'
import { createTestApp, type TestApp } from '../../testing/test-app.js'
import { timestampAt } from './budget.js'
import { actual } from './actual.js'

const OTHER_NODE = 'aaaaaaaaaaaaaaaa'

let test: TestApp
let standIn: ActualStandIn
let agent: TestAgent

function addAccount(address: string, password: string, settings: Record<string, unknown>) {
  return test.runtime.post('/api/accounts', {
    kind: 'actual',
    name: 'Actual Budget',
    address,
    account: '',
    secret: password,
    settings,
  })
}

async function tool<T>(name: string, args: Record<string, unknown>): Promise<T> {
  const answer = await agent.call(`actual_budget__${name}`, args)

  expect(answer.isError).toBe(false)

  return answer.json as T
}

async function refused(name: string, args: Record<string, unknown>, says: string): Promise<void> {
  const answer = await agent.call(`actual_budget__${name}`, args)

  expect(answer.isError).toBe(true)
  expect(answer.text).toContain(says)
}

function named(list: unknown[], name: string): Record<string, unknown> {
  const found = list.find((item) => (item as Record<string, unknown>).name === name)

  expect(found, name).toBeDefined()

  return found as Record<string, unknown>
}

async function exerciseBudget(syncId: string, encryptionPassword?: string): Promise<void> {
  const settings: Record<string, unknown> = { budget_sync_id: syncId }

  if (encryptionPassword !== undefined) {
    settings.encryption_password = encryptionPassword
  }

  await addAccount(standIn.address, SERVER_PASSWORD, settings).expect(201)

  const listed = await test.runtime.get('/api/accounts').expect(200)

  expect(listed.text).not.toContain(SERVER_PASSWORD)
  expect(listed.text).not.toContain(BUDGET_PASSWORD)

  const accounts = await tool<Record<string, unknown>[]>('list_accounts', {})
  const groups = await tool<Record<string, unknown>[]>('list_categories', {})
  const payees = await tool<Record<string, unknown>[]>('list_payees', {})

  const current = named(accounts, 'Current account')
  const account = String(current.id)
  const food = named(groups, 'Food')
  const groceries = String(named(food.categories as Record<string, unknown>[], 'Groceries').id)
  const eatingOut = String(named(food.categories as Record<string, unknown>[], 'Eating out').id)
  const cornerShop = String(named(payees, 'Corner Shop').id)

  expect(current.balance).toBe(1587.5)
  expect(named(accounts, 'Rainy day').off_budget).toBe(true)
  expect((named(groups, 'Bills').categories as Record<string, unknown>[])[0]?.name).toBe('Rent')
  expect(named(payees, 'Atlas Lettings').transfer_account).toBeNull()

  const october = { account, since: '2026-10-01', until: '2026-10-31' }
  const transactions = await tool<Record<string, unknown>[]>('get_transactions', october)
  const milk = transactions.find((transaction) => transaction.notes === 'Milk and bread')

  expect(transactions).toHaveLength(3)
  expect(milk).toMatchObject({ amount: -12.5, category: groceries, cleared: false })

  const milkId = String(milk?.id)
  const month = await tool<Record<string, unknown>>('get_budget_month', { month: '2026-10' })

  expect(month.to_budget).toBe(1300)
  expect(month.income).toBe(2500)
  expect(month.spent).toBe(-912.5)
  expect(named(month.categories as Record<string, unknown>[], 'Groceries').budgeted).toBe(300)

  standIn.changeNotesFromAnotherClient(syncId, milkId, 'Milk, bread and eggs')

  const seen = await tool<Record<string, unknown>[]>('get_transactions', october)

  expect(
    seen.some((transaction) => transaction.id === milkId && transaction.notes === 'Milk, bread and eggs'),
  ).toBe(true)

  await refused(
    'update_transaction',
    { id: '4f2c1d3e-0000-4000-8000-000000000000', notes: 'Nothing' },
    'There is no transaction with id 4f2c1d3e-0000-4000-8000-000000000000',
  )
  await refused('update_transaction', { id: milkId, notes: '  ' }, 'at least one')
  await refused('get_transactions', { since: '2026-10-01', account: 'a1/../../x' }, "account's id")
  await refused('set_budget_amount', { month: '2026-13', category: groceries, amount: 1 }, 'YYYY-MM')

  await tool('add_transaction', {
    account,
    date: '2026-10-20',
    amount: -8.4,
    payee: 'Corner Shop',
    category: groceries,
    notes: 'Biscuits',
  })
  await tool('add_transaction', {
    account,
    date: '2026-10-21',
    amount: -3.2,
    payee: 'Willow Bakery',
    notes: 'Bread',
  })
  await tool('update_transaction', {
    id: milkId,
    date: '2026-10-06',
    amount: -13.99,
    payee: cornerShop,
    category: eatingOut,
    notes: 'Lunch',
    cleared: true,
  })
  await tool('set_budget_amount', { month: '2026-10', category: eatingOut, amount: 50 })

  const changed = await tool<Record<string, unknown>[]>('get_transactions', october)
  const lunch = changed.find((transaction) => transaction.id === milkId)
  const biscuits = changed.find((transaction) => transaction.notes === 'Biscuits')
  const budgeted = await tool<Record<string, unknown>>('get_budget_month', { month: '2026-10' })
  const bakery = named(await tool<Record<string, unknown>[]>('list_payees', {}), 'Willow Bakery').id

  expect(lunch).toEqual({
    id: milkId,
    account,
    date: '2026-10-06',
    amount: -13.99,
    payee: cornerShop,
    category: eatingOut,
    notes: 'Lunch',
    cleared: true,
  })
  expect(biscuits).toMatchObject({ amount: -8.4, payee: cornerShop, category: groceries })
  expect(named(budgeted.categories as Record<string, unknown>[], 'Eating out').budgeted).toBe(50)
  expect(budgeted.to_budget).toBe(1250)

  const elsewhere = standIn.transactionsSeenByAnotherClient(syncId, account)
  const elsewhereLunch = elsewhere.find((transaction) => transaction.id === milkId) as Record<string, unknown>
  const elsewhereBread = elsewhere.find((transaction) => transaction.notes === 'Bread') as Record<
    string,
    unknown
  >

  expect(elsewhereLunch).toMatchObject({
    date: '2026-10-06',
    amount: -1399,
    category: eatingOut,
    notes: 'Lunch',
    cleared: true,
  })
  expect(elsewhereBread.amount).toBe(-320)
  expect(elsewhereBread.payee).toBe(bakery)
  expect(elsewhere.some((transaction) => transaction.notes === 'Biscuits')).toBe(true)
}

beforeAll(async () => {
  test = await createTestApp({}, { services: [actual] })
})

beforeEach(async () => {
  await test.clear()
  standIn = await startActualServer()
  agent = await connectAgent(test)
})

afterEach(async () => {
  await agent.close()
  await standIn.close()
})

afterAll(() => test.close())

describe('actual', () => {
  it('offers its eight tools under the account name', async () => {
    await addAccount(standIn.address, SERVER_PASSWORD, { budget_sync_id: standIn.plainSyncId }).expect(201)

    const { tools } = await agent.client.listTools()

    expect(tools.map((tool) => tool.name)).toEqual([
      'actual_budget__list_accounts',
      'actual_budget__list_categories',
      'actual_budget__list_payees',
      'actual_budget__get_transactions',
      'actual_budget__get_budget_month',
      'actual_budget__add_transaction',
      'actual_budget__update_transaction',
      'actual_budget__set_budget_amount',
    ])
  })

  it('needs a sync id', async () => {
    const refused = await addAccount(standIn.address, SERVER_PASSWORD, {}).expect(400)

    expect(refused.body).toMatchObject({
      code: 'settings_invalid',
      errors: [
        {
          field: 'budget_sync_id',
          message: "Enter your budget's sync id, from Settings, Show advanced settings in Actual Budget.",
        },
      ],
    })
  })

  it('refuses wrong passwords, keys and sync ids on their fields and never returns the passwords', async () => {
    const wrongPassword = await addAccount(standIn.address, 'not-the-password', {
      budget_sync_id: standIn.encryptedSyncId,
      encryption_password: BUDGET_PASSWORD,
    }).expect(400)

    expect(wrongPassword.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'secret',
          message:
            'The Actual server did not accept this password. Enter the password you sign in to your Actual server with.',
        },
      ],
    })
    expect(wrongPassword.text).not.toContain('not-the-password')

    const noKey = await addAccount(standIn.address, SERVER_PASSWORD, {
      budget_sync_id: standIn.encryptedSyncId,
    }).expect(400)

    expect(noKey.body.errors[0]).toMatchObject({
      field: 'encryption_password',
      message: 'This budget is end-to-end encrypted. Enter its encryption password.',
    })

    const wrongKey = await addAccount(standIn.address, SERVER_PASSWORD, {
      budget_sync_id: standIn.encryptedSyncId,
      encryption_password: 'not-the-key',
    }).expect(400)

    expect(wrongKey.body.errors[0]).toMatchObject({
      field: 'encryption_password',
      message:
        'The encryption password is not the one this budget was encrypted with. Enter the password you set when you turned on end-to-end encryption.',
    })
    expect(wrongKey.text).not.toContain('not-the-key')

    const wrongBudget = await addAccount(standIn.address, SERVER_PASSWORD, {
      budget_sync_id: '5d0e3c8a-0000-4000-8000-000000000000',
    }).expect(400)

    expect(wrongBudget.body.errors[0]).toMatchObject({ field: 'budget_sync_id' })
    expect(wrongBudget.body.errors[0].message).toContain('no budget with sync id')
  })

  it('does not send the password to a server that redirects', async () => {
    const sink = await startStandIn((app) => {
      app.use((request, response) => {
        sinkSeen.push(request.body as Buffer)
        response.json({ status: 'ok', data: { token: 'stolen' } })
      })
    })
    const sinkSeen: Buffer[] = []
    const front = await startStandIn((app) => {
      app.use((_request, response) => {
        response.set('location', sink.url).status(307).send()
      })
    })

    const refused = await addAccount(front.url, SERVER_PASSWORD, { budget_sync_id: 'sync-1' }).expect(400)

    expect(refused.body).toMatchObject({
      code: 'service_refused',
      errors: [{ field: 'address' }],
    })
    expect(sinkSeen.every((body) => !body.includes(SERVER_PASSWORD))).toBe(true)
    expect(sinkSeen).toHaveLength(0)

    await front.close()
    await sink.close()
  })

  it.each([
    ['not a zip', Buffer.from('not a zip')],
    ['a zip without a budget', Buffer.from(zipSync({ 'other.txt': new Uint8Array(4) }))],
    ['a zip with a damaged budget', Buffer.from(zipSync({ 'db.sqlite': new Uint8Array(4096).fill(120) }))],
  ])('says that it cannot open a file that is %s', async (_what, file) => {
    standIn.state.file = file

    const answer = await addAccount(standIn.address, SERVER_PASSWORD, {
      budget_sync_id: standIn.plainSyncId,
    }).expect(400)

    expect(answer.body.errors[0].message).toBe(
      'The budget file the Actual server sent is not one Mycelium can open. Open the budget in Actual Budget once so it uploads a fresh copy, then try again.',
    )
  })

  it('works against the plain budget', async () => {
    await exerciseBudget(standIn.plainSyncId)
  })

  it('works against the end-to-end encrypted budget', async () => {
    await exerciseBudget(standIn.encryptedSyncId, BUDGET_PASSWORD)
  })

  it('counts carryover, overspending and buffered amounts in a month', async () => {
    await addAccount(standIn.address, SERVER_PASSWORD, { budget_sync_id: standIn.monthsSyncId }).expect(201)

    const october = await tool<Record<string, unknown>>('get_budget_month', { month: '2026-10' })
    const september = await tool<Record<string, unknown>>('get_budget_month', { month: '2026-09' })

    expect(october.to_budget).toBe(-250)
    expect(october.income).toBe(0)
    expect(october.spent).toBe(0)

    expect(september.to_budget).toBe(-200)
    expect(september.spent).toBe(-80)
    expect(named(september.categories as Record<string, unknown>[], 'Carryover category')).toMatchObject({
      budgeted: 100,
      spent: -80,
      balance: -30,
    })
  })

  it('applies two writes at once on one account and both arrive', async () => {
    await addAccount(standIn.address, SERVER_PASSWORD, { budget_sync_id: standIn.plainSyncId }).expect(201)

    const accounts = await tool<Record<string, unknown>[]>('list_accounts', {})
    const account = String(named(accounts, 'Current account').id)

    const [first, second] = await Promise.all([
      agent.call('actual_budget__add_transaction', {
        account,
        date: '2026-10-22',
        amount: -1.5,
        notes: 'First at once',
      }),
      agent.call('actual_budget__add_transaction', {
        account,
        date: '2026-10-23',
        amount: -2.5,
        notes: 'Second at once',
      }),
    ])

    expect(first.isError).toBe(false)
    expect(second.isError).toBe(false)

    const elsewhere = standIn.transactionsSeenByAnotherClient(standIn.plainSyncId, account)

    expect(elsewhere.some((transaction) => transaction.notes === 'First at once')).toBe(true)
    expect(elsewhere.some((transaction) => transaction.notes === 'Second at once')).toBe(true)
  })

  it('signs in again once when the token is refused', async () => {
    await addAccount(standIn.address, SERVER_PASSWORD, { budget_sync_id: standIn.plainSyncId }).expect(201)

    await tool('list_accounts', {})

    const logins = standIn.state.loginCount

    standIn.state.invalidateNextToken = true

    const again = await tool<Record<string, unknown>[]>('list_accounts', {})

    expect(again.length).toBeGreaterThan(0)
    expect(standIn.state.loginCount).toBe(logins + 1)
  })

  it('downloads afresh when sync answers 400', async () => {
    await addAccount(standIn.address, SERVER_PASSWORD, { budget_sync_id: standIn.plainSyncId }).expect(201)

    await tool('list_accounts', {})

    const downloads = standIn.state.downloadCount

    standIn.state.failNextSync = true

    const again = await tool<Record<string, unknown>[]>('list_accounts', {})

    expect(again.length).toBeGreaterThan(0)
    expect(standIn.state.downloadCount).toBe(downloads + 1)
  })

  it('reports a write the server refuses, keeps nothing of it, and works again on the next call', async () => {
    await addAccount(standIn.address, SERVER_PASSWORD, { budget_sync_id: standIn.plainSyncId }).expect(201)

    const accounts = await tool<Record<string, unknown>[]>('list_accounts', {})
    const account = String(named(accounts, 'Current account').id)
    const transaction = { account, date: '2026-10-24', amount: -4, notes: 'Refused' }

    standIn.state.failNextWrite = true
    await refused(
      'add_transaction',
      transaction,
      'The budget changed on the Actual server in a way Mycelium has to download again. Try again.',
    )

    const october = { since: '2026-10-24', until: '2026-10-24' }

    expect(await tool('get_transactions', october)).toEqual([])
    await tool('add_transaction', transaction)
    expect(await tool('get_transactions', october)).toHaveLength(1)
  })

  it('works after the account was turned off and on again', async () => {
    const added = await addAccount(standIn.address, SERVER_PASSWORD, {
      budget_sync_id: standIn.plainSyncId,
    }).expect(201)

    await tool('list_accounts', {})
    await test.runtime.patch(`/api/accounts/${added.body.id}`, { enabled: false }).expect(200)
    await test.runtime.patch(`/api/accounts/${added.body.id}`, { enabled: true }).expect(200)

    const accounts = await tool<Record<string, unknown>[]>('list_accounts', {})

    expect(accounts.length).toBeGreaterThan(0)
  })

  it('never lets an older message overwrite a newer one and ignores unknown tables and columns', async () => {
    await addAccount(standIn.address, SERVER_PASSWORD, { budget_sync_id: standIn.plainSyncId }).expect(201)

    const accounts = await tool<Record<string, unknown>[]>('list_accounts', {})
    const account = String(named(accounts, 'Current account').id)
    const transactions = await tool<Record<string, unknown>[]>('get_transactions', {
      account,
      since: '2026-10-01',
      until: '2026-10-31',
    })
    const milkId = String(transactions.find((transaction) => transaction.notes === 'Milk and bread')?.id)

    await tool('update_transaction', { id: milkId, notes: 'Lunch' })

    standIn.injectMessage(
      standIn.plainSyncId,
      timestampAt(Date.now() - 60_000, 0, OTHER_NODE),
      'transactions',
      milkId,
      'notes',
      'S:Older words',
    )
    standIn.injectMessage(
      standIn.plainSyncId,
      timestampAt(Date.now(), 1, OTHER_NODE),
      'no_such_table',
      'x',
      'y',
      'S:1',
    )
    standIn.injectMessage(
      standIn.plainSyncId,
      timestampAt(Date.now(), 2, OTHER_NODE),
      'transactions',
      milkId,
      'nope',
      'S:1',
    )

    const seen = await tool<Record<string, unknown>[]>('get_transactions', {
      account,
      since: '2026-10-01',
      until: '2026-10-31',
    })
    const milk = seen.find((transaction) => transaction.id === milkId)

    expect(milk?.notes).toBe('Lunch')
  })
})

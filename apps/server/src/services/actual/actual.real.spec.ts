import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { promisify } from 'node:util'

import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connectAgent, type TestAgent } from '../../testing/agent.js'
import { createTestApp, type TestApp } from '../../testing/test-app.js'
import { actual } from './actual.js'

const run = promisify(execFile)

const API_KEY = 'bridge-key-1'
const SERVER_PASSWORD = 'server-password-1'
const BUDGET_PASSWORD = 'budget-key-9'
const SERVER_IMAGE = 'actualbudget/actual-server:26.12.0-alpine'
const BRIDGE_IMAGE = 'jhonderson/actual-http-api:26.12.0'
const STARTUP_MS = 240_000
const HOOK_TIMEOUT = 300_000

const ENCRYPT = `
const api = require("@actual-app/api");
(async () => {
  const [syncId, password] = process.argv.slice(1);
  await api.init({ dataDir: require("fs").mkdtempSync("/tmp/encrypt-"), serverURL: process.env.ACTUAL_SERVER_URL, password: process.env.ACTUAL_SERVER_PASSWORD });
  await api.downloadBudget(syncId);
  const made = await api.internal.send("key-make", { password });
  if (made && made.error) throw new Error(JSON.stringify(made.error));
  const budgets = await api.getBudgets();
  await api.shutdown();
  process.stdout.write(\`\\nsync id \${budgets.find((budget) => budget.state === "remote" && budget.hasKey).groupId}\\n\`);
})().catch((error) => { console.error(error); process.exit(1); });
`

async function docker(args: string[]): Promise<string> {
  const { stdout } = await run('docker', args)

  return stdout.trim()
}

async function published(container: string, port: string): Promise<string> {
  const mapping = await docker(['port', container, port])

  return `http://${mapping.split('\n')[0]}`
}

async function waitFor(url: string, what: string): Promise<void> {
  const deadline = Date.now() + STARTUP_MS

  for (;;) {
    try {
      const reply = await fetch(url, { headers: { 'x-api-key': API_KEY } })

      if (reply.ok) {
        return
      }
    } catch {
      // not up yet
    }

    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${what}`)
    }

    await new Promise((resolve) => setTimeout(resolve, 250))
  }
}

class RealServer {
  address = ''
  bridge = ''

  private constructor(readonly name: string) {}

  static async start(): Promise<RealServer> {
    const name = `mycelium-actual-${randomUUID().replace(/-/g, '')}`
    const serverName = `${name}-server`
    const bridgeName = `${name}-bridge`
    const server = new RealServer(name)

    await docker(['network', 'create', name])
    await docker([
      'run',
      '-d',
      '--name',
      serverName,
      '--network',
      name,
      '-p',
      '127.0.0.1::5006',
      SERVER_IMAGE,
    ])
    server.address = await published(serverName, '5006')
    await waitFor(`${server.address}/health`, 'Actual server')

    const bootstrap = await fetch(`${server.address}/account/bootstrap`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ password: SERVER_PASSWORD }),
    })

    if (!bootstrap.ok) {
      throw new Error(`bootstrap: ${bootstrap.status}`)
    }

    await docker([
      'run',
      '-d',
      '--name',
      bridgeName,
      '--network',
      name,
      '-p',
      '127.0.0.1::5007',
      '-e',
      `ACTUAL_SERVER_URL=http://${serverName}:5006/`,
      '-e',
      `ACTUAL_SERVER_PASSWORD=${SERVER_PASSWORD}`,
      '-e',
      `API_KEY=${API_KEY}`,
      BRIDGE_IMAGE,
    ])
    server.bridge = await published(bridgeName, '5007')
    await waitFor(`${server.bridge}/v1/actualhttpapiversion`, 'Actual HTTP API')

    return server
  }

  async importBudget(budget: unknown): Promise<string> {
    const reply = await fetch(`${this.bridge}/v1/budgets/import?type=ynab5`, {
      method: 'POST',
      headers: { 'x-api-key': API_KEY, 'content-type': 'application/octet-stream' },
      body: JSON.stringify(budget),
    })
    const body = (await reply.json()) as { data?: { syncId?: string } }

    if (!reply.ok || !body.data?.syncId) {
      throw new Error(`import: ${JSON.stringify(body)}`)
    }

    return body.data.syncId
  }

  async encrypt(syncId: string, password: string): Promise<string> {
    const { stdout } = await run('docker', [
      'exec',
      '-w',
      '/usr/src/app',
      `${this.name}-bridge`,
      'node',
      '-e',
      ENCRYPT,
      syncId,
      password,
    ])
    const line = stdout.split('\n').find((entry) => entry.startsWith('sync id '))

    if (!line) {
      throw new Error(`no sync id in docker output`)
    }

    return line.slice('sync id '.length)
  }

  private async bridgeRequest(
    method: string,
    path: string,
    encryptionPassword?: string,
    body?: unknown,
  ): Promise<Response> {
    const headers: Record<string, string> = { 'x-api-key': API_KEY }

    if (encryptionPassword !== undefined) {
      headers['budget-encryption-password'] = encryptionPassword
    }

    if (body !== undefined) {
      headers['content-type'] = 'application/json'
    }

    return fetch(`${this.bridge}/v1/budgets/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }

  async changeNotes(
    syncId: string,
    transaction: string,
    notes: string,
    encryptionPassword?: string,
  ): Promise<void> {
    const reply = await this.bridgeRequest(
      'PATCH',
      `${syncId}/transactions/${transaction}`,
      encryptionPassword,
      { transaction: { notes } },
    )

    if (!reply.ok) {
      throw new Error(`change notes: ${reply.status}`)
    }

    const pushed = await this.bridgeRequest('GET', `${syncId}/accounts`, encryptionPassword)

    if (!pushed.ok) {
      throw new Error(`push notes: ${pushed.status}`)
    }
  }

  async transactionsSeenByAnotherClient(
    syncId: string,
    account: string,
    encryptionPassword?: string,
  ): Promise<Record<string, unknown>[]> {
    const reply = await this.bridgeRequest(
      'GET',
      `${syncId}/accounts/${account}/transactions?since_date=2026-01-01&until_date=2026-12-31`,
      encryptionPassword,
    )
    const body = (await reply.json()) as { data?: Record<string, unknown>[] }

    if (!reply.ok) {
      throw new Error(`transactions: ${reply.status}`)
    }

    return body.data ?? []
  }

  async close(): Promise<void> {
    await docker(['rm', '-f', `${this.name}-bridge`, `${this.name}-server`]).catch(() => undefined)
    await docker(['network', 'rm', this.name]).catch(() => undefined)
  }
}

function household(): unknown {
  const category = (id: string, group: string, name: string) => ({
    id,
    category_group_id: group,
    name,
    hidden: false,
    deleted: false,
  })
  const transaction = (
    id: string,
    date: string,
    amount: number,
    memo: unknown,
    cleared: string,
    payee: string,
    categoryId: string,
  ) => ({
    id,
    date,
    amount,
    memo,
    cleared,
    account_id: 'y-current',
    payee_id: payee,
    category_id: categoryId,
    deleted: false,
  })

  return {
    budget: {
      name: 'Household',
      accounts: [
        {
          id: 'y-current',
          name: 'Current account',
          type: 'checking',
          on_budget: true,
          closed: false,
          deleted: false,
        },
        {
          id: 'y-savings',
          name: 'Rainy day',
          type: 'savings',
          on_budget: false,
          closed: false,
          deleted: false,
        },
      ],
      category_groups: [
        { id: 'y-internal', name: 'Internal Master Category', hidden: false, deleted: false },
        { id: 'y-bills', name: 'Bills', hidden: false, deleted: false },
        { id: 'y-food', name: 'Food', hidden: false, deleted: false },
      ],
      categories: [
        category('y-ready', 'y-internal', 'Inflow: Ready to Assign'),
        category('y-rent', 'y-bills', 'Rent'),
        category('y-groceries', 'y-food', 'Groceries'),
        category('y-eating-out', 'y-food', 'Eating out'),
      ],
      payees: [
        { id: 'y-shop', name: 'Corner Shop', deleted: false },
        { id: 'y-landlord', name: 'Atlas Lettings', deleted: false },
        { id: 'y-employer', name: 'Orion Studio', deleted: false },
      ],
      transactions: [
        transaction('y-pay', '2026-10-01', 2_500_000, 'October pay', 'cleared', 'y-employer', 'y-ready'),
        transaction('y-rent-paid', '2026-10-02', -900_000, null, 'cleared', 'y-landlord', 'y-rent'),
        transaction('y-milk', '2026-10-05', -12_500, 'Milk and bread', 'uncleared', 'y-shop', 'y-groceries'),
      ],
      subtransactions: [],
      scheduled_transactions: [],
      scheduled_subtransactions: [],
      months: [
        {
          month: '2026-10-01',
          categories: [
            { id: 'y-rent', category_group_id: 'y-bills', budgeted: 900_000, deleted: false },
            { id: 'y-groceries', category_group_id: 'y-food', budgeted: 300_000, deleted: false },
          ],
        },
      ],
    },
  }
}

async function tool<T>(agent: TestAgent, name: string, args: Record<string, unknown>): Promise<T> {
  const answer = await agent.call(`actual_budget__${name}`, args)

  expect(answer.isError).toBe(false)

  return answer.json as T
}

async function refused(
  agent: TestAgent,
  name: string,
  args: Record<string, unknown>,
  says: string,
): Promise<void> {
  const answer = await agent.call(`actual_budget__${name}`, args)

  expect(answer.isError).toBe(true)
  expect(answer.text).toContain(says)
}

function named(list: unknown[], name: string): Record<string, unknown> {
  const found = list.find((item) => (item as Record<string, unknown>).name === name)

  expect(found, name).toBeDefined()

  return found as Record<string, unknown>
}

describe.skipIf(process.env.ACTUAL_IN_DOCKER !== '1')('actual against a real Actual server in Docker', () => {
  let test: TestApp
  let real: RealServer
  let agent: TestAgent

  function addAccount(password: string, settings: Record<string, unknown>) {
    return test.runtime.post('/api/accounts', {
      kind: 'actual',
      name: 'Actual Budget',
      address: real.address,
      account: '',
      secret: password,
      settings,
    })
  }

  async function exercise(syncId: string, encryptionPassword?: string): Promise<void> {
    const settings: Record<string, unknown> = { budget_sync_id: syncId }

    if (encryptionPassword !== undefined) {
      settings.encryption_password = encryptionPassword
    }

    await test.clear()
    await addAccount(SERVER_PASSWORD, settings).expect(201)

    const listed = await test.runtime.get('/api/accounts').expect(200)

    expect(listed.text).not.toContain(SERVER_PASSWORD)
    expect(listed.text).not.toContain(BUDGET_PASSWORD)

    const accounts = await tool<Record<string, unknown>[]>(agent, 'list_accounts', {})
    const groups = await tool<Record<string, unknown>[]>(agent, 'list_categories', {})
    const payees = await tool<Record<string, unknown>[]>(agent, 'list_payees', {})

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
    const transactions = await tool<Record<string, unknown>[]>(agent, 'get_transactions', october)
    const milk = transactions.find((transaction) => transaction.notes === 'Milk and bread')

    expect(transactions).toHaveLength(3)
    expect(milk).toMatchObject({ amount: -12.5, category: groceries, cleared: false })

    const milkId = String(milk?.id)
    const month = await tool<Record<string, unknown>>(agent, 'get_budget_month', { month: '2026-10' })

    expect(month.to_budget).toBe(1300)
    expect(month.income).toBe(2500)
    expect(month.spent).toBe(-912.5)
    expect(named(month.categories as Record<string, unknown>[], 'Groceries').budgeted).toBe(300)

    await real.changeNotes(syncId, milkId, 'Milk, bread and eggs', encryptionPassword)

    const seen = await tool<Record<string, unknown>[]>(agent, 'get_transactions', october)

    expect(
      seen.some((transaction) => transaction.id === milkId && transaction.notes === 'Milk, bread and eggs'),
    ).toBe(true)

    await refused(
      agent,
      'update_transaction',
      { id: '4f2c1d3e-0000-4000-8000-000000000000', notes: 'Nothing' },
      'There is no transaction with id 4f2c1d3e-0000-4000-8000-000000000000',
    )
    await refused(agent, 'update_transaction', { id: milkId, notes: '  ' }, 'at least one')
    await refused(agent, 'get_transactions', { since: '2026-10-01', account: 'a1/../../x' }, "account's id")
    await refused(agent, 'set_budget_amount', { month: '2026-13', category: groceries, amount: 1 }, 'YYYY-MM')

    await tool(agent, 'add_transaction', {
      account,
      date: '2026-10-20',
      amount: -8.4,
      payee: 'Corner Shop',
      category: groceries,
      notes: 'Biscuits',
    })
    await tool(agent, 'add_transaction', {
      account,
      date: '2026-10-21',
      amount: -3.2,
      payee: 'Willow Bakery',
      notes: 'Bread',
    })
    await tool(agent, 'update_transaction', {
      id: milkId,
      date: '2026-10-06',
      amount: -13.99,
      payee: cornerShop,
      category: eatingOut,
      notes: 'Lunch',
      cleared: true,
    })
    await tool(agent, 'set_budget_amount', { month: '2026-10', category: eatingOut, amount: 50 })

    const changed = await tool<Record<string, unknown>[]>(agent, 'get_transactions', october)
    const lunch = changed.find((transaction) => transaction.id === milkId)
    const biscuits = changed.find((transaction) => transaction.notes === 'Biscuits')
    const budgeted = await tool<Record<string, unknown>>(agent, 'get_budget_month', { month: '2026-10' })
    const bakery = named(await tool<Record<string, unknown>[]>(agent, 'list_payees', {}), 'Willow Bakery').id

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

    const elsewhere = await real.transactionsSeenByAnotherClient(syncId, account, encryptionPassword)
    const elsewhereLunch = elsewhere.find((transaction) => transaction.id === milkId) as Record<
      string,
      unknown
    >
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
    real = await RealServer.start()
  }, HOOK_TIMEOUT)

  beforeEach(async () => {
    await test.clear()
    agent = await connectAgent(test)
  })

  afterAll(async () => {
    await real?.close()
    await test?.close()
  })

  it(
    'works against a real Actual server with and without end-to-end encryption',
    { timeout: HOOK_TIMEOUT },
    async () => {
      const plain = await real.importBudget(household())
      const encrypted = await real.encrypt(await real.importBudget(household()), BUDGET_PASSWORD)

      await exercise(plain)
      await exercise(encrypted, BUDGET_PASSWORD)
    },
  )

  it(
    'refuses a wrong server password, encryption password or sync id when adding',
    { timeout: HOOK_TIMEOUT },
    async () => {
      const encrypted = await real.encrypt(await real.importBudget(household()), BUDGET_PASSWORD)

      const wrongPassword = await addAccount('not-the-password', {
        budget_sync_id: encrypted,
        encryption_password: BUDGET_PASSWORD,
      }).expect(400)

      expect(wrongPassword.body.errors[0].message).toContain('did not accept this password')
      expect(wrongPassword.text).not.toContain('not-the-password')

      const noKey = await addAccount(SERVER_PASSWORD, { budget_sync_id: encrypted }).expect(400)

      expect(noKey.body.errors[0].message).toContain('Enter its encryption password')

      const wrongKey = await addAccount(SERVER_PASSWORD, {
        budget_sync_id: encrypted,
        encryption_password: 'not-the-key',
      }).expect(400)

      expect(wrongKey.body.errors[0].message).toContain('not the one this budget was encrypted with')
      expect(wrongKey.text).not.toContain('not-the-key')

      const wrongBudget = await addAccount(SERVER_PASSWORD, {
        budget_sync_id: '5d0e3c8a-0000-4000-8000-000000000000',
      }).expect(400)

      expect(wrongBudget.body.errors[0].message).toContain('no budget with sync id')
    },
  )
})

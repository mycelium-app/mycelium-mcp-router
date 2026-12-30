import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connectAgent, type TestAgent } from '../testing/agent.js'
import { startStandIn, type StandIn } from '../testing/stand-in.js'
import { createTestApp, type TestApp } from '../testing/test-app.js'
import { freeagent } from './freeagent.js'

const CLIENT_ID = 'client-id-1'
const CLIENT_SECRET = 'client-secret-5678'
const SIGN_IN_FIRST = 'Sign in to FreeAgent first.'
const GIVE_PATH =
  'Give a path under /v2, such as bank_transaction_explanations, or a FreeAgent url. Do not use "..".'

let validAccess = ''
let grants: string[] = []
let created: [string, unknown][] = []
let transactionQueries: Record<string, string>[] = []
let limited = 0
let tokenStatus: number | null = null

let test: TestApp
let standIn: StandIn
let agent: TestAgent

beforeAll(async () => {
  test = await createTestApp({}, { services: [freeagent] })
})

beforeEach(async () => {
  validAccess = ''
  grants = []
  created = []
  transactionQueries = []
  limited = 1
  tokenStatus = null
  await test.clear()
  standIn = await startStandIn((app) => {
    const lastBody = () => standIn.seen.at(-1)?.body.toString() ?? ''
    const bearerOf = (request: { headers: Record<string, unknown> }) =>
      String(request.headers.authorization ?? '').replace(/^Bearer /, '')
    const signed = (request: { headers: Record<string, unknown> }) => bearerOf(request) === validAccess
    const unauthorised = (response: { status: (code: number) => { json: (body: unknown) => void } }) =>
      response.status(401).json({ errors: [{ message: 'Access token expired' }] })

    app.post('/v2/token_endpoint', (request, response) => {
      const expected = `Basic ${Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64')}`

      if (request.headers.authorization !== expected) {
        response.status(401).json({ error: 'invalid_client' })

        return
      }

      const form = new URLSearchParams(lastBody())
      const field = (name: string) => form.get(name) ?? ''

      grants.push(field('grant_type'))

      if (tokenStatus !== null) {
        response.status(tokenStatus).json({ error: 'temporarily_unavailable' })

        return
      }

      if (field('grant_type') === 'authorization_code' && field('code') === 'code-1') {
        validAccess = 'access-1'
        response.json({
          access_token: 'access-1',
          refresh_token: 'refresh-1',
          expires_in: 999999999,
          token_type: 'bearer',
        })

        return
      }

      if (field('grant_type') === 'refresh_token' && field('refresh_token') === 'refresh-1') {
        validAccess = 'access-2'
        response.json({
          access_token: 'access-2',
          refresh_token: 'refresh-2',
          expires_in: 999999999,
          token_type: 'bearer',
        })

        return
      }

      response.status(400).json({ error: 'invalid_grant' })
    })

    app.get('/v2/contacts', (request, response) => {
      if (!signed(request)) {
        unauthorised(response)

        return
      }

      response.json({
        contacts: [{ url: 'https://api.example.org/v2/contacts/2', organisation_name: 'Fern & Field Ltd' }],
      })
    })

    app.get('/v2/invoices/:id', (request, response) => {
      if (!signed(request)) {
        unauthorised(response)

        return
      }

      response.json({
        invoice: {
          url: `https://api.example.org/v2/invoices/${request.params.id}`,
          status: 'Open',
          total_value: '120.0',
        },
      })
    })

    app.post('/v2/invoices', (request, response) => {
      created.push(['invoice', request.body])
      response
        .status(201)
        .set('location', 'https://api.example.org/v2/invoices/9')
        .json({ invoice: { status: 'Draft' } })
    })

    app.get('/v2/users/me', (_request, response) => {
      response.json({ user: { url: 'https://api.example.org/v2/users/1' } })
    })

    app.get('/v2/company', (request, response) => {
      if (!signed(request)) {
        unauthorised(response)

        return
      }

      response.json({ company: { name: 'Fern & Field Ltd', type: 'UkLimitedCompany' } })
    })

    app.get('/v2/bank_transaction_explanations', (request, response) => {
      if (!signed(request)) {
        unauthorised(response)

        return
      }

      const query = request.query as Record<string, string>

      if (query['page'] === '2') {
        response.json({ bank_transaction_explanations: [{ url: 'e3' }] })

        return
      }

      const host = `http://${String(request.headers.host)}`
      const perPage = query['per_page'] ?? ''

      response
        .set(
          'link',
          `<http://unused.example.org/v2/bank_transaction_explanations?page=1>; rel="first", <${host}/v2/bank_transaction_explanations?page=2&per_page=${perPage}>; rel="next"`,
        )
        .json({ bank_transaction_explanations: [{ url: 'e1' }, { url: 'e2' }] })
    })

    app.get('/v2/bank_transactions', (request, response) => {
      if (!signed(request)) {
        unauthorised(response)

        return
      }

      const query = request.query as Record<string, string>

      transactionQueries.push({ ...query })

      const page = Number(query['page'] ?? '1')
      const host = `http://${String(request.headers.host)}`
      const rows = { bank_transactions: [{ url: `t${page}` }] }

      if (page === 3) {
        response.json(rows)

        return
      }

      response
        .set('link', `<${host}/v2/bank_transactions?page=${page + 1}&per_page=100>; rel="next"`)
        .json(rows)
    })

    app.put('/v2/bank_transaction_explanations/:id', (request, response) => {
      if (limited > 0) {
        limited -= 1
        response
          .status(429)
          .set('retry-after', '0')
          .json({ errors: [{ message: 'Too many requests' }] })

        return
      }

      created.push([String(request.params.id), request.body])
      response.json({
        bank_transaction_explanation: (request.body as Record<string, unknown>)[
          'bank_transaction_explanation'
        ],
      })
    })

    app.post('/v2/expenses', (request, response) => {
      created.push(['expense', request.body])
      response.status(201).set('location', 'https://api.example.org/v2/expenses/4').json({ expense: {} })
    })

    app.get('/v2/things', (request, response) => {
      if (!signed(request)) {
        unauthorised(response)

        return
      }

      const query = request.query as Record<string, string>

      if (query['page'] === '2') {
        response.json({ things: [{ url: 'b' }] })

        return
      }

      response
        .set('link', '<http://elsewhere.example.org/v2/things?page=2&per_page=100>; rel="next"')
        .json({ things: [{ url: 'a' }] })
    })

    app.get('/v2/redirect', (_request, response) => {
      response.status(302).set('location', 'https://example.org/v2/contacts').end()
    })
  })
  agent = await connectAgent(test)
  await test.sam
    .post('/api/accounts', {
      kind: 'freeagent',
      name: 'FreeAgent',
      address: standIn.url,
      account: CLIENT_ID,
      secret: CLIENT_SECRET,
      settings: {},
    })
    .expect(201)
})

afterEach(async () => {
  await agent.close()
  await standIn.close()
})

afterAll(() => test.close())

async function call(tool: string, args: Record<string, unknown> = {}) {
  return agent.call(`freeagent__${tool}`, args)
}

async function accountRow(): Promise<{ id: string; signedIn: boolean; signedInAs: string | null }> {
  const listed = await test.sam.get('/api/accounts').expect(200)

  return listed.body.find((row: { kind: string }) => row.kind === 'freeagent')
}

async function signIn(id: string, code: string) {
  const started = await test.sam.post(`/api/accounts/${id}/sign-in`).expect(200)
  const authorise = new URL(started.body.address)

  expect(authorise.pathname).toBe('/v2/approve_app')
  expect(authorise.searchParams.get('client_id')).toBe(CLIENT_ID)
  expect(authorise.searchParams.get('response_type')).toBe('code')

  const state = authorise.searchParams.get('state') ?? ''

  return test.sam.get(`/api/accounts/callback/freeagent?code=${code}&state=${encodeURIComponent(state)}`)
}

async function signInOk(id: string) {
  const response = await signIn(id, 'code-1')

  expect([response.status, response.headers['location']]).toEqual([302, `/accounts/${id}`])
}

describe('freeagent', () => {
  it('sends nothing to verify and reads nothing until the person has signed in', async () => {
    const created = await test.sam
      .post('/api/accounts', {
        kind: 'freeagent',
        name: 'Second',
        address: standIn.url,
        account: CLIENT_ID,
        secret: CLIENT_SECRET,
        settings: {},
      })
      .expect(201)

    expect(created.body.status).toBe('needs_sign_in')
    expect(created.body.signedIn).toBe(false)
    expect(created.body.settings).toMatchObject({ client_id: CLIENT_ID })
    expect(standIn.seen).toHaveLength(0)

    const result = await call('list_contacts')

    expect(result.isError).toBe(true)
    expect(result.text).toBe(SIGN_IN_FIRST)
  })

  it('stores tokens from the sign-in that are never returned, and reads reach FreeAgent', async () => {
    const id = (await accountRow()).id
    const rejected = await signIn(id, 'wrong-code')

    expect(rejected.headers['location']).toBe(`/accounts/${id}`)

    const { body: refused } = await test.sam.get(`/api/accounts/${id}`).expect(200)

    expect(refused.lastError).toBe(
      'FreeAgent did not give access. Check the client id and secret, then start the sign-in again.',
    )
    expect(await accountRow()).toMatchObject({ signedIn: false, signedInAs: null })

    await signInOk(id)
    expect((await accountRow()).signedIn).toBe(true)

    const listed = await test.sam.get('/api/accounts').expect(200)

    expect(listed.text).not.toContain('access-1')
    expect(listed.text).not.toContain('refresh-1')
    expect(listed.text).not.toContain(CLIENT_SECRET)
    expect((await accountRow()).signedInAs).toBe('Fern & Field Ltd')

    const contacts = await call('list_contacts')
    const invoice = await call('get_invoice', { id: 'https://api.example.org/v2/invoices/77' })

    expect(JSON.stringify(contacts.json)).toContain('Fern & Field Ltd')

    expect(JSON.stringify(invoice.json)).toContain('invoices/77')
    expect(JSON.stringify(invoice.json)).toContain('Open')

    const contactsRequest = standIn.seen.find(
      (request) => request.method === 'GET' && request.path === '/v2/contacts',
    )
    const invoiceRequest = standIn.seen.find(
      (request) => request.method === 'GET' && request.path === '/v2/invoices/77',
    )

    expect(contactsRequest?.headers.authorization).toBe('Bearer access-1')
    expect(invoiceRequest?.headers.authorization).toBe('Bearer access-1')
    expect(contactsRequest?.query.get('per_page')).toBe('25')
  })

  it('renews a rejected access token once for two calls at once and both go through', async () => {
    const id = (await accountRow()).id

    await signInOk(id)
    validAccess = 'revoked-elsewhere'

    const [contacts, invoice] = await Promise.all([call('list_contacts'), call('get_invoice', { id: '7' })])

    expect(contacts.isError).toBe(false)
    expect(invoice.isError).toBe(false)
    expect(grants).toEqual(['authorization_code', 'refresh_token'])
  })

  it('signs the account out when the refresh token is refused', async () => {
    const id = (await accountRow()).id

    await signInOk(id)
    validAccess = 'revoked-elsewhere'
    await call('list_contacts')
    expect(grants.filter((grant) => grant === 'refresh_token')).toHaveLength(1)

    validAccess = 'revoked-again'
    const result = await call('list_contacts')

    expect(result.isError).toBe(true)
    expect(result.text).toBe(SIGN_IN_FIRST)
    expect((await accountRow()).signedIn).toBe(false)
  })

  it.each([503, 429])('keeps the account signed in when the token endpoint answers %i', async (status) => {
    const id = (await accountRow()).id

    await signInOk(id)
    validAccess = 'revoked-elsewhere'
    tokenStatus = status

    const result = await call('list_contacts')

    expect(result.isError).toBe(true)
    expect(result.text).toBe('Mycelium could not reach FreeAgent. Try again in a moment.')
    expect((await accountRow()).signedIn).toBe(true)
  })

  it('creates a draft invoice and an expense with FreeAgent urls', async () => {
    const id = (await accountRow()).id

    await signInOk(id)

    const invoice = await call('create_draft_invoice', {
      contact: '2',
      dated_on: '2026-10-27',
      items: [{ description: 'Consulting', price: 100, quantity: 2, item_type: 'Hours' }],
    })
    const expense = await call('create_expense', {
      category: '285',
      dated_on: '2026-10-27',
      gross_value: 12.5,
      description: 'Train',
    })

    expect(invoice.isError).toBe(false)
    expect(JSON.stringify(invoice.json)).toContain('Draft')
    expect(JSON.stringify(invoice.json)).toContain('invoices/9')
    expect(expense.isError).toBe(false)
    expect(JSON.stringify(expense.json)).toContain('expenses/4')

    const invoiceBody = created.find(([kind]) => kind === 'invoice')?.[1] as Record<string, unknown>
    const invoiceFields = invoiceBody['invoice'] as Record<string, unknown>

    expect(invoiceFields['contact']).toBe(`${standIn.url}/v2/contacts/2`)
    expect(invoiceFields['payment_terms_in_days']).toBe(30)
    expect((invoiceFields['invoice_items'] as Record<string, unknown>[])[0]?.['quantity']).toBe('2')

    const expenseBody = created.find(([kind]) => kind === 'expense')?.[1] as Record<string, unknown>
    const expenseFields = expenseBody['expense'] as Record<string, unknown>

    expect(expenseFields['user']).toBe('https://api.example.org/v2/users/1')
    expect(expenseFields['category']).toBe(`${standIn.url}/v2/categories/285`)
  })

  it('reads every page of an api call without asking', async () => {
    const id = (await accountRow()).id

    await signInOk(id)

    const result = await call('api', {
      method: 'GET',
      path: 'bank_transaction_explanations',
      query: { bank_account: '1' },
      all_pages: true,
    })

    expect(result.isError).toBe(false)
    expect(result.json).toMatchObject({ pages: 2, rows: 3 })

    const body = (result.json as Record<string, unknown>)['body'] as Record<string, unknown>
    const rows = body['bank_transaction_explanations'] as Record<string, unknown>[]

    expect(rows[2]?.['url']).toBe('e3')

    const first = standIn.seen.find(
      (request) => request.method === 'GET' && request.path === '/v2/bank_transaction_explanations',
    )

    expect(first?.query.get('bank_account')).toBe('1')
    expect(first?.query.get('per_page')).toBe('100')
  })

  it('keeps the filter of an api read on every page when the next link drops it', async () => {
    const id = (await accountRow()).id

    await signInOk(id)

    const result = await call('api', {
      method: 'GET',
      path: 'bank_transactions',
      query: { bank_account: '7', from_date: '2026-04-06', to_date: '2026-10-05' },
      all_pages: true,
    })

    expect(result.isError).toBe(false)
    expect(result.json).toMatchObject({ pages: 3, rows: 3 })
    expect(transactionQueries).toHaveLength(3)

    for (const query of transactionQueries) {
      expect(query['bank_account']).toBe('7')
      expect(query['from_date']).toBe('2026-04-06')
      expect(query['to_date']).toBe('2026-10-05')
    }

    expect(transactionQueries.map((query) => query['page'] ?? '1')).toEqual(['1', '2', '3'])
  })

  it('waits out a rate limit on an api write and goes through', async () => {
    const id = (await accountRow()).id

    await signInOk(id)

    const result = await call('api', {
      method: 'PUT',
      path: `${standIn.url}/v2/bank_transaction_explanations/7`,
      body: { bank_transaction_explanation: { marked_for_review: false } },
    })

    expect(result.isError).toBe(false)
    expect(created.at(-1)?.[0]).toBe('7')
    expect(standIn.seen.filter((request) => request.method === 'PUT')).toHaveLength(2)
  })

  it('refuses an api path outside v2', async () => {
    const id = (await accountRow()).id

    await signInOk(id)

    const result = await call('api', { method: 'GET', path: '../token_endpoint' })

    expect(result.isError).toBe(true)
    expect(result.text).toBe(GIVE_PATH)
  })

  it('refuses what api_read must not take: another method, a method override, another server, a redirect', async () => {
    const id = (await accountRow()).id

    await signInOk(id)

    const other = await call('api_read', { method: 'POST', path: 'contacts' })
    expect(other.isError).toBe(true)
    expect(other.text).toBe('api_read always sends GET. Use api to choose another method.')

    const inQuery = await call('api_read', { path: 'contacts', query: { _method: 'DELETE' } })
    expect(inQuery.isError).toBe(true)
    expect(inQuery.text).toBe(
      'api_read always sends GET, so it must not set _method. Use api to choose another method.',
    )

    const inPath = await call('api_read', { path: 'contacts?x-http-method-override=DELETE' })
    expect(inPath.isError).toBe(true)
    expect(inPath.text).toBe(
      'api_read always sends GET, so it must not set x-http-method-override. Use api to choose another method.',
    )

    const otherServer = await call('api_read', { path: 'https://example.org/v2/contacts' })
    expect(otherServer.isError).toBe(true)
    expect(otherServer.text).toBe(GIVE_PATH)

    const redirected = await call('api_read', { path: 'redirect' })
    expect(redirected.isError).toBe(true)
    expect(redirected.text).toBe('FreeAgent answered with an error: status 302')
    expect(standIn.seen.filter((request) => request.path === '/v2/redirect')).toHaveLength(1)
  })

  it('asks a next page naming another host of the own server, with the filter kept', async () => {
    const id = (await accountRow()).id

    await signInOk(id)

    const result = await call('api_read', { path: 'things', query: { bank_account: '7' }, all_pages: true })

    expect(result.isError).toBe(false)
    expect(result.json).toMatchObject({ pages: 2, rows: 2 })

    const requests = standIn.seen.filter(
      (request) => request.method === 'GET' && request.path === '/v2/things',
    )

    expect(requests).toHaveLength(2)
    expect(requests[1]?.query.get('page')).toBe('2')
    expect(requests[1]?.query.get('bank_account')).toBe('7')
    expect(requests[1]?.query.get('per_page')).toBe('100')
  })

  it("signs a second account in with the first account's app", async () => {
    const first = (await accountRow()).id
    const second = await test.sam
      .post('/api/accounts', { kind: 'freeagent', name: '', sameAppAs: first })
      .expect(201)

    expect(second.body.settings).toMatchObject({ client_id: CLIENT_ID })

    await signInOk(second.body.id)
    expect(grants[0]).toBe('authorization_code')

    const apps = await test.sam.get('/api/accounts/apps/freeagent').expect(200)

    expect(apps.body.callbackAddress).toBe('http://router.test/api/accounts/callback/freeagent')
    expect(apps.body.apps).toHaveLength(1)
    expect(apps.body.apps[0].identifier).toBe(CLIENT_ID)
    expect(apps.text).not.toContain(CLIENT_SECRET)
  })
})

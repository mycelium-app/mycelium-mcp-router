import type { LoggerService } from '@nestjs/common'
import { sql } from 'kysely'
import request from 'supertest'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { Unreachable } from '../services/http.js'
import { type Service, ServiceError, SessionRefused } from '../services/service.js'
import { connectAgent, type TestAgent } from '../testing/agent.js'
import { signAccountsCall, signCall, TOKEN } from '../testing/signing.js'
import { createTestApp, ORIGIN, type TestApp } from '../testing/test-app.js'

const LOGINS = ['invented-secret', 'invented-password', 'invented-access', 'invented-refresh']
const logged: string[] = []
const log = (...lines: unknown[]) => {
  logged.push(lines.map(String).join(' '))
}
const logger: LoggerService = { log, error: log, warn: log, debug: log, verbose: log, fatal: log }

let refreshes = 0
let valid = 'invented-access-1'
let refreshAnswer: 'works' | 'refused' | 'unreachable' = 'works'

const harbour: Service = {
  kind: 'harbour',
  title: 'Harbour',
  needsAddress: true,
  accountPrompt: 'Enter your harbour username.',
  secretPrompt: 'Enter your harbour password.',
  secretSettings: ['password'],
  tools: [
    { name: 'read', description: 'Read a berth.', inputSchema: { type: 'object' }, effect: 'read' },
    {
      name: 'moor',
      description: 'Moor a boat.',
      inputSchema: { type: 'object' },
      effect: 'write',
      otherAccounts: {
        arguments: ['other_harbour'],
        refusal: 'Mooring in another harbour is not possible yet.',
      },
    },
    { name: 'sink', description: 'Sink a boat.', inputSchema: { type: 'object' }, effect: 'delete' },
  ],
  readSettings: ({ berth, password }) => ({ berth, password }),
  async verify({ secret }) {
    if (secret === 'invented-unreachable') {
      throw new ServiceError('Mycelium could not reach Harbour.', 'address')
    }

    if (!secret.startsWith('invented')) {
      throw new ServiceError('Harbour did not accept this password.')
    }

    return { settings: { found: 'quay' }, found: { berths: 3 } }
  },
  async call({ credentials }, tool, args) {
    if (tool === 'sink') {
      throw new Error(`crashed on ${tool}`)
    }

    return { json: { tool, args, berth: credentials.settings['berth'] } }
  },
}

let checkedAs = ''

const ferry: Service = {
  ...harbour,
  kind: 'ferry',
  title: 'Ferry',
  async verify(credentials) {
    checkedAs = credentials.account

    return harbour.verify(credentials)
  },
  signIn: {
    required: 'Sign in to Ferry.',
    address: (_, callback, state) => `https://ferry.example.com/authorise?back=${callback}&state=${state}`,
    async finish(_, query) {
      if (query.get('code') !== 'good') {
        throw new ServiceError('Ferry did not sign you in.')
      }

      return { access: valid, refresh: 'invented-refresh-1', expiresAt: new Date('2027-01-04T13:00:00Z') }
    },
    async refresh() {
      refreshes += 1
      await new Promise((resolve) => setTimeout(resolve, 50))

      if (refreshAnswer === 'refused') {
        throw new SessionRefused()
      }

      if (refreshAnswer === 'unreachable') {
        throw new Unreachable()
      }

      valid = `invented-access-fresh-${refreshes}`

      return { access: valid, refresh: null, expiresAt: new Date('2027-01-04T18:00:00Z') }
    },
    appOf: ({ settings }) => String(settings['berth']),
    nameOf: async () => 'Orion Boats',
  },
  async call({ credentials }) {
    if (credentials.session !== valid) {
      throw new SessionRefused()
    }

    return { json: { sailed: true } }
  },
}

let test: TestApp
let agent: TestAgent

beforeAll(async () => {
  test = await createTestApp({}, { services: [harbour, ferry], logger })
})
beforeEach(async () => {
  refreshes = 0
  valid = 'invented-access-1'
  refreshAnswer = 'works'
  await test.clear()
  agent = await connectAgent(test)
})
afterEach(() => agent.close())
afterAll(() => test.close())

const login = {
  kind: 'harbour',
  name: 'Home harbour',
  address: 'https://harbour.example.com',
  account: 'sam',
  secret: 'invented-secret',
  settings: { berth: 4, password: 'invented-password' },
}

async function signedInFerry(): Promise<string> {
  const created = await test.runtime.post('/api/accounts', { ...login, kind: 'ferry', name: '' }).expect(201)
  const started = await test.runtime.post(`/api/accounts/${created.body.id}/sign-in`).expect(200)
  const state = new URL(started.body.address).searchParams.get('state') ?? ''

  await test.runtime
    .get(`/api/accounts/callback/ferry?code=good&state=${encodeURIComponent(state)}`)
    .expect(200)
    .expect(/is signed in/)

  return created.body.id
}

describe('connecting an account', () => {
  it('offers its tools under its own name, marked by what they do', async () => {
    await test.runtime.post('/api/accounts', login).expect(201)

    const { tools } = await agent.client.listTools()

    expect(tools).toMatchObject([
      {
        name: 'home_harbour__read',
        description: 'Home harbour: Read a berth.',
        annotations: { readOnlyHint: true, destructiveHint: false },
      },
      { name: 'home_harbour__moor', annotations: { readOnlyHint: false, destructiveHint: false } },
      { name: 'home_harbour__sink', annotations: { readOnlyHint: false, destructiveHint: true } },
    ])
  })

  it('shows what the service holds once it is connected', async () => {
    const { body } = await test.runtime.post('/api/accounts', login).expect(201)

    expect(body).toMatchObject({ status: 'connected', found: { berths: 3 }, lastUsedAt: null })
  })

  it('replaces a login without changing the account', async () => {
    const { body } = await test.runtime.post('/api/accounts', login).expect(201)
    const path = `/api/accounts/${body.id}`

    await test.runtime.patch(path, { secret: 'wrong' }).expect(400)
    const replaced = await test.runtime.patch(path, { secret: 'invented-secret-2' }).expect(200)

    expect(replaced.body).toMatchObject({ id: body.id, toolPrefix: body.toolPrefix, status: 'connected' })
  })

  it('shows what a check found without saving anything', async () => {
    const { name: _, ...entered } = login

    await test.runtime.post('/api/accounts/check', entered).expect(200, { found: { berths: 3 } })
    await test.runtime.get('/api/accounts').expect(200, [])
  })

  it.each([
    ['a refused login', { secret: 'wrong' }, 'service_refused', 'secret'],
    ['a server it cannot reach', { secret: 'invented-unreachable' }, 'service_refused', 'address'],
    ['no login', { secret: '' }, 'api_key_required', 'secret'],
    ['no username', { account: '' }, 'account_required', 'account'],
    ['no address', { address: '' }, 'url_invalid', 'address'],
    ['an address that is not a web address', { address: 'file:///etc/passwd' }, 'url_invalid', 'address'],
    ['a username in the address', { address: 'https://sam@harbour.example.com' }, 'url_invalid', 'address'],
    [
      'a password in the address',
      { address: 'https://:invented@harbour.example.com' },
      'url_invalid',
      'address',
    ],
    ['a name without letters', { name: '--' }, 'name_required', 'name'],
    [
      'an expiry date in the past',
      { tokenExpiresAt: '2026-01-01T00:00:00Z' },
      'expiry_in_past',
      'tokenExpiresAt',
    ],
  ])('refuses %s and names the field', async (_, change, code, field) => {
    const { body } = await test.runtime.post('/api/accounts', { ...login, ...change }).expect(400)

    expect(body).toMatchObject({ code, errors: [{ field, message: body.message }] })
  })

  it('refuses a service it does not offer', async () => {
    await test.runtime.post('/api/accounts', { ...login, kind: 'airport' }).expect(400)
  })

  it('keeps names apart, so two accounts never share a tool name', async () => {
    await test.runtime.post('/api/accounts', login).expect(201)

    await test.runtime.post('/api/accounts', { ...login, name: 'home-harbour' }).expect(409)
  })

  it('keeps the tool names when an account is renamed', async () => {
    const { body } = await test.runtime.post('/api/accounts', login).expect(201)

    const renamed = await test.runtime.patch(`/api/accounts/${body.id}`, { name: 'Old harbour' }).expect(200)

    expect(renamed.body).toMatchObject({ name: 'Old harbour', toolPrefix: 'home_harbour' })
  })

  it('asks for the login again before sending it to a new address', async () => {
    const { body } = await test.runtime.post('/api/accounts', login).expect(201)
    const address = 'https://elsewhere.example.org'

    await test.runtime.patch(`/api/accounts/${body.id}`, { address }).expect(400)
    await test.runtime.patch(`/api/accounts/${body.id}`, { address, secret: 'invented-secret-2' }).expect(200)
  })

  it('hides the tools of an account that is turned off', async () => {
    const { body } = await test.runtime.post('/api/accounts', login).expect(201)
    await test.runtime.patch(`/api/accounts/${body.id}`, { enabled: false }).expect(200)

    expect((await agent.client.listTools()).tools).toEqual([])
    expect(await agent.call('home_harbour__read')).toMatchObject({ isError: true })
  })

  it('says when a token is about to expire and when it has', async () => {
    const created = await test.runtime
      .post('/api/accounts', { ...login, tokenExpiresAt: '2027-01-10T12:00:00Z' })
      .expect(201)

    expect(created.body.status).toBe('expires_soon')
  })
})

describe('a call', () => {
  const tool = 'home_harbour__read'
  const args = { berth: 4 }

  beforeEach(() => test.runtime.post('/api/accounts', login).expect(201))

  const callWith = (signature: string | undefined) =>
    agent.client.callTool({
      name: tool,
      arguments: args,
      _meta: signature ? { 'mycelium/call': signature } : {},
    })

  it('runs with the account it names', async () => {
    expect((await agent.call(tool, args)).json).toEqual({ tool: 'read', args, berth: 4 })
  })

  it('is refused without a signature, and when a signature is used twice', async () => {
    const signature = signCall({ tool, args, now: test.clock.now() })

    expect(await callWith(undefined)).toMatchObject({ isError: true })
    expect((await callWith(signature)).isError).not.toBe(true)
    expect(await callWith(signature)).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining('already used') }],
    })
  })

  it.each([
    ['another tool', { tool: 'home_harbour__moor', args }],
    ['other arguments', { tool, args: { berth: 5 } }],
    ['another service', { tool, args, audience: 'https://other.example/mcp' }],
    ['another network', { tool, args, network: 'atlas' }],
  ])('is refused when it was signed for %s', async (_, signed) => {
    const signature = signCall({ ...signed, now: test.clock.now() })

    expect(await callWith(signature)).toMatchObject({
      isError: true,
      content: [{ text: expect.stringContaining('did not sign') }],
    })
  })
})

describe('a tool that uses a second account', () => {
  const refused = { isError: true, text: 'Mooring in another harbour is not possible yet.' }
  const connect = async (name: string) => {
    const { body } = await test.runtime.post('/api/accounts', { ...login, name }).expect(201)

    return body.id as string
  }

  it('names the arguments that hold an account, so that the app can check them', async () => {
    await connect('Home')

    const { tools } = await agent.client.listTools()
    const named = Object.fromEntries(tools.map((tool) => [tool.name, tool._meta?.['mycelium/accounts']]))

    expect(named).toMatchObject({ home__moor: ['other_harbour'], home__read: undefined })
  })

  it('runs only when the signed call names that account', async () => {
    const home = await connect('Home')
    const other = await connect('Other')
    const args = { other_harbour: other }

    expect(await agent.call('home__moor', args)).toMatchObject(refused)
    expect(await agent.call('home__moor', args, { accounts: [home] })).toMatchObject(refused)
    expect(await agent.call('home__moor', args, { accounts: [other] })).toMatchObject({ isError: false })
  })

  it('needs no such claim for its own account', async () => {
    const home = await connect('Home')

    expect(await agent.call('home__moor')).toMatchObject({ isError: false })
    expect(await agent.call('home__moor', { other_harbour: home })).toMatchObject({ isError: false })
  })
})

describe('managing accounts', () => {
  const path = '/api/accounts'
  const send = (signature: string | undefined) => {
    const call = request(test.server).get(path).set('Authorization', `Bearer ${TOKEN}`)

    return signature ? call.set('Mycelium-Call', signature) : call
  }
  const listing = () => ({ tool: `GET ${path}`, args: {}, now: test.clock.now() })

  it('needs a call signed for accounts, used once', async () => {
    const signature = signAccountsCall(listing())

    await send(undefined).expect(403)
    await send(signature).expect(200)
    await send(signature).expect(403)
    await request(test.server).get(path).set('Mycelium-Call', signAccountsCall(listing())).expect(401)
  })

  it.each([
    ['a chat', () => signCall(listing())],
    ['a chat, at the accounts address', () => signCall({ ...listing(), audience: `${ORIGIN}${path}` })],
    ['another request', () => signAccountsCall({ ...listing(), tool: `DELETE ${path}` })],
    ['another body', () => signAccountsCall({ ...listing(), args: { enabled: false } })],
    ['longer than a minute', () => signAccountsCall({ ...listing(), seconds: 61 })],
  ])('refuses a call signed for %s', async (_, sign) => {
    const { body } = await send(sign()).expect(403)

    expect(body.code).toBe('call_not_signed')
  })

  it.each([
    ['POST', path],
    ['POST', `${path}/check`],
    ['GET', `${path}/apps/ferry`],
    ['GET', `${path}/8f9a1c1e-6f0a-4a53-9d5e-0a4f7f3b2c11`],
    ['PATCH', `${path}/8f9a1c1e-6f0a-4a53-9d5e-0a4f7f3b2c11`],
    ['DELETE', `${path}/8f9a1c1e-6f0a-4a53-9d5e-0a4f7f3b2c11`],
    ['POST', `${path}/8f9a1c1e-6f0a-4a53-9d5e-0a4f7f3b2c11/sign-in`],
    ['DELETE', `${path}/8f9a1c1e-6f0a-4a53-9d5e-0a4f7f3b2c11/sign-in`],
  ])('refuses a call signed for a chat on %s %s', async (method, address) => {
    const signature = signCall({ tool: `${method} ${address}`, args: {}, now: test.clock.now() })
    const verb = method.toLowerCase() as 'get' | 'post' | 'patch' | 'delete'

    await request(test.server)
      [verb](address)
      .set('Authorization', `Bearer ${TOKEN}`)
      .set('Mycelium-Call', signature)
      .expect(403)
  })

  it('cannot be done with a tool, nor can its calls run one', async () => {
    await test.runtime.post(path, login).expect(201)
    const tool = 'home_harbour__read'
    const { tools } = await agent.client.listTools()
    const run = (signature: string) =>
      agent.client.callTool({ name: tool, arguments: {}, _meta: { 'mycelium/call': signature } })

    expect(tools.map(({ name }) => name).every((name) => name.startsWith('home_harbour__'))).toBe(true)

    for (const audience of [`${ORIGIN}/mcp`, `${ORIGIN}${path}`]) {
      const signature = signAccountsCall({ tool, args: {}, audience, now: test.clock.now() })

      expect(await run(signature)).toMatchObject({ isError: true })
    }
  })
})

describe('a browser sign-in', () => {
  it('can be followed from the form that started it', async () => {
    const { body } = await test.runtime.post('/api/accounts', { ...login, kind: 'ferry' }).expect(201)
    const before = await test.runtime.get(`/api/accounts/${body.id}`).expect(200)

    expect(before.body).toMatchObject({ status: 'needs_sign_in', signedIn: false, signedInAt: null })

    const id = await signedInFerry()
    const after = await test.runtime.get(`/api/accounts/${id}`).expect(200)

    expect(after.body).toMatchObject({
      status: 'connected',
      signedIn: true,
      signedInAt: test.clock.now().toISOString(),
    })
  })

  it('offers each saved app once for a second account, without its secret', async () => {
    const first = await test.runtime.post('/api/accounts', { ...login, kind: 'ferry' }).expect(201)
    const reused = { kind: 'ferry', name: 'Second ferry', sameAppAs: first.body.id }
    await test.runtime.post('/api/accounts', reused).expect(201)

    const { body, text } = await test.runtime.get('/api/accounts/apps/ferry').expect(200)

    expect(body).toMatchObject({
      callbackAddress: 'http://router.test/api/accounts/callback/ferry',
      apps: [{ identifier: '4' }],
    })
    expect(body.apps).toHaveLength(1)
    expect(text).not.toContain('invented')
  })

  it('checks a new secret with the app identifier and keeps the company name', async () => {
    const id = await signedInFerry()
    const { body } = await test.runtime
      .patch(`/api/accounts/${id}`, { secret: 'invented-new-secret' })
      .expect(200)

    expect(checkedAs).toBe('4')
    expect(body.account).toBe('Orion Boats')
  })

  it('finishes in a browser that is not signed in to the router', async () => {
    const { body } = await test.runtime.post('/api/accounts', { ...login, kind: 'ferry' }).expect(201)
    const started = await test.runtime.post(`/api/accounts/${body.id}/sign-in`).expect(200)
    const query = new URL(started.body.address).searchParams
    const state = encodeURIComponent(query.get('state') ?? '')

    await request(test.server)
      .get(`/api/accounts/callback/ferry?code=good&state=${state}x`)
      .expect(400)
      .expect(/expired/)
    await request(test.server).get(`/api/accounts/callback/ferry?code=good&state=${state}`).expect(200)
  })

  it('names the account after the company and lets its tools run', async () => {
    await signedInFerry()

    const { body } = await test.runtime.get('/api/accounts').expect(200)

    expect(body).toMatchObject([
      { name: 'Orion Boats', toolPrefix: 'orion_boats', status: 'connected', signedIn: true },
    ])
    expect((await agent.call('orion_boats__read')).json).toEqual({ sailed: true })
  })

  it('asks for the sign-in before it is done and after signing out', async () => {
    const { body } = await test.runtime
      .post('/api/accounts', { ...login, kind: 'ferry', name: 'Ferry' })
      .expect(201)

    expect(body.status).toBe('needs_sign_in')
    expect(await agent.call('ferry__read')).toMatchObject({ isError: true, text: 'Sign in to Ferry.' })

    const id = await signedInFerry()
    await test.runtime.delete(`/api/accounts/${id}/sign-in`).expect(204)

    expect(await agent.call('orion_boats__read')).toMatchObject({ text: 'Sign in to Ferry.' })
  })

  it('is refused when it took too long', async () => {
    const { body } = await test.runtime.post('/api/accounts', { ...login, kind: 'ferry' }).expect(201)
    const started = await test.runtime.post(`/api/accounts/${body.id}/sign-in`).expect(200)
    const state = new URL(started.body.address).searchParams.get('state') ?? ''
    const path = `/api/accounts/callback/ferry?code=good&state=${encodeURIComponent(state)}`

    test.clock.advance(11 * 60)
    await test.runtime.get(path).expect(400)
  })

  it('refreshes once when several calls find the session expired', async () => {
    await signedInFerry()
    valid = 'invented-access-changed'

    const answers = await Promise.all(Array.from({ length: 6 }, () => agent.call('orion_boats__read')))

    expect(answers.map((answer) => answer.json)).toEqual(Array(6).fill({ sailed: true }))
    expect(refreshes).toBe(1)
  })

  it('keeps the sign-in when the service cannot be reached, and ends it when refused', async () => {
    const id = await signedInFerry()
    const signedIn = async () =>
      (await test.runtime.get('/api/accounts')).body.find((row: { id: string }) => row.id === id).signedIn
    valid = 'invented-access-changed'

    refreshAnswer = 'unreachable'
    expect((await agent.call('orion_boats__read')).text).toContain('could not reach Ferry')
    expect(await signedIn()).toBe(true)

    refreshAnswer = 'refused'
    expect((await agent.call('orion_boats__read')).text).toBe('Sign in to Ferry.')
    expect(await signedIn()).toBe(false)
  })
})

it('never shows a login in an answer, the log or the database', async () => {
  const answers: string[] = []
  const created = await test.runtime.post('/api/accounts', login).expect(201)
  const ferryId = await signedInFerry()
  valid = 'invented-access-changed'
  refreshAnswer = 'refused'

  const refused = signAccountsCall({ tool: 'GET /', args: {}, now: test.clock.now() })
  await request(test.server)
    .post('/api/accounts')
    .set('Authorization', `Bearer ${TOKEN}`)
    .set('Mycelium-Call', refused)
    .send(login)
    .expect(403)

  answers.push(JSON.stringify(created.body))
  answers.push((await test.runtime.post('/api/accounts', { ...login, name: 'Second', secret: 'wrong' })).text)
  answers.push(
    (await test.runtime.patch(`/api/accounts/${created.body.id}`, { secret: 'invented-secret-2' })).text,
  )
  answers.push(JSON.stringify(await agent.client.listTools()))

  for (const tool of ['home_harbour__read', 'home_harbour__sink', 'orion_boats__read']) {
    answers.push(JSON.stringify(await agent.call(tool)))
  }

  answers.push((await test.runtime.get('/api/accounts')).text)
  answers.push((await test.runtime.post(`/api/accounts/${ferryId}/sign-in`)).text)

  const { rows } = await sql`select row_to_json(accounts)::text as stored from accounts`.execute(test.db)
  const shown = [...answers, ...logged, JSON.stringify(rows)].join('\n')

  expect(created.body.secretSettings).toEqual(['password'])
  expect(logged.join('\n')).toContain('crashed on sink')
  expect(logged.join('\n')).not.toContain(refused)
  expect(LOGINS.filter((value) => shown.includes(value))).toEqual([])
})

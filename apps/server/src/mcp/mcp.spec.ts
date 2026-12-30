import { once } from 'node:events'
import type { AddressInfo } from 'node:net'

import {
  CLIENT_CAPABILITIES_META_KEY,
  CLIENT_INFO_META_KEY,
  PROTOCOL_VERSION_META_KEY,
} from '@modelcontextprotocol/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectAgent, type TestAgent } from '../testing/agent.js'
import { EXPIRY } from '../accounts/expiry.service.js'
import { garden, login as gardenLogin, refusedKeys } from '../testing/garden.js'
import { createTestApp, type TestApp } from '../testing/test-app.js'

const MODERN_VERSION = '2026-07-28'

let test: TestApp
let agent: TestAgent
let watching: { seen(): string; stop(): void }

beforeAll(async () => {
  EXPIRY.checkMs = 20
  test = await createTestApp({}, { services: [garden] })
})
beforeEach(async () => {
  await test.clear()
  agent = await connectAgent(test)
})
afterEach(() => {
  watching?.stop()
  refusedKeys.clear()
})
afterAll(() => test.close())

const connect = async (name = 'Home garden') => {
  const { body } = await test.sam.post('/api/accounts', { ...gardenLogin, name }).expect(201)

  return body.id as string
}

async function watchTools(token: string): Promise<{ seen(): string; stop(): void; ended: Promise<void> }> {
  if (!test.server.listening) {
    test.server.listen(0, '127.0.0.1')
    await once(test.server, 'listening')
  }

  const { port } = test.server.address() as AddressInfo
  const closing = new AbortController()
  const answer = await fetch(`http://127.0.0.1:${port}/mcp`, {
    method: 'POST',
    signal: closing.signal,
    headers: {
      'content-type': 'application/json',
      accept: 'text/event-stream, application/json',
      'mcp-protocol-version': MODERN_VERSION,
      'mcp-method': 'subscriptions/listen',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'subscriptions/listen',
      params: {
        _meta: {
          [PROTOCOL_VERSION_META_KEY]: MODERN_VERSION,
          [CLIENT_INFO_META_KEY]: { name: 'test', version: '1.0.0' },
          [CLIENT_CAPABILITIES_META_KEY]: {},
        },
        notifications: { toolsListChanged: true },
      },
    }),
  })
  if (answer.status !== 200) {
    throw new Error(`listen was refused with ${answer.status}: ${await answer.text()}`)
  }

  const reader = answer.body?.getReader()
  const decoder = new TextDecoder()
  let text = ''

  const ended = (async () => {
    while (reader) {
      const { done, value } = await reader.read().catch(() => ({ done: true, value: undefined }))

      if (done) {
        return
      }

      text += decoder.decode(value)
    }
  })()

  return { seen: () => text, stop: () => closing.abort(), ended }
}

describe('what a tool tells an app about its account', () => {
  it('says which account it runs for, and what the account is doing', async () => {
    const id = await connect()
    const { tools } = await agent.client.listTools()

    expect(tools).toMatchObject([
      {
        name: 'home_garden__read',
        _meta: {
          'mycelium/account': {
            id,
            name: 'Home garden',
            tool: 'read',
            service: 'Garden',
            icon: { paths: ['M4 12h16', 'M12 4v16'] },
            state: 'connected',
          },
        },
      },
      {
        name: 'home_garden__weed',
        _meta: {
          'mycelium/account': { tool: 'weed', state: 'connected' },
          'mycelium/accounts': ['other_garden'],
        },
      },
    ])
  })

  it('says the account needs a login once its date has passed', async () => {
    const soon = new Date(test.clock.now().getTime() + 60_000).toISOString()

    await test.sam.post('/api/accounts', { ...gardenLogin, tokenExpiresAt: soon }).expect(201)
    test.clock.advance(61)

    const { tools } = await agent.client.listTools()
    const states = tools.map((tool) => tool._meta?.['mycelium/account'])
    const expected = { state: 'needs_login', expires_at: Date.parse(soon) }

    expect(states).toMatchObject([expected, expected])
  })

  it('says the account needs a login while its service refuses the one it has', async () => {
    const id = await connect()
    const state = async () => {
      const { tools } = await agent.client.listTools()

      return tools[0]?._meta?.['mycelium/account']
    }

    refusedKeys.add(gardenLogin.secret)
    expect(await agent.call('home_garden__read')).toMatchObject({
      isError: true,
      text: 'Garden did not accept this key.',
    })
    expect(await state()).toMatchObject({ state: 'needs_login' })
    expect((await test.sam.get(`/api/accounts/${id}`)).body).toMatchObject({
      status: 'login_refused',
      action: 'replace_login',
      lastError: 'Garden did not accept this key.',
    })

    await test.sam.patch(`/api/accounts/${id}`, { secret: 'invented-garden-key-2' }).expect(200)
    expect(await state()).toMatchObject({ state: 'connected' })

    refusedKeys.add('invented-garden-key-2')
    await agent.call('home_garden__read')
    refusedKeys.clear()
    await agent.call('home_garden__read')
    expect(await state()).toMatchObject({ state: 'connected' })
  })

  it('drops the tools of an account that is turned off, and brings them back', async () => {
    const id = await connect()

    await test.sam.patch(`/api/accounts/${id}`, { enabled: false }).expect(200)

    expect((await agent.client.listTools()).tools).toEqual([])

    await test.sam.patch(`/api/accounts/${id}`, { enabled: true }).expect(200)

    expect((await agent.client.listTools()).tools).toHaveLength(2)
  })
})

describe('the extensions the router offers', () => {
  it('says where its page and its live addresses are', async () => {
    const capabilities = agent.client.getServerCapabilities()

    expect(capabilities).toMatchObject({
      tools: { listChanged: true },
      extensions: {
        'mycelium/router': { addresses: { page: '/', live: '/api/live/runtime' } },
      },
    })
  })
})

describe('an app that follows the tools', () => {
  const heard = () => watching.seen().split('notifications/tools/list_changed').length - 1

  it('stops hearing anything once it is disconnected', async () => {
    const followed = await watchTools(agent.token)
    const { body } = await test.sam.get('/api/apps').expect(200)

    watching = followed
    await test.sam.delete(`/api/apps/${body[0].id}`).expect(204)
    await followed.ended
  })

  it('hears that the tools changed when an account is added', async () => {
    watching = await watchTools(agent.token)

    await connect()

    await vi.waitFor(() => expect(watching.seen()).toContain('notifications/tools/list_changed'))
  })

  it('hears once that a service refuses the login, and once that it works again', async () => {
    await connect()
    watching = await watchTools(agent.token)
    refusedKeys.add(gardenLogin.secret)
    await agent.call('home_garden__read')
    await agent.call('home_garden__read')
    await vi.waitFor(() => expect(heard()).toBe(1))
    refusedKeys.clear()
    await agent.call('home_garden__read')
    await agent.call('home_garden__read')
    await vi.waitFor(() => expect(heard()).toBe(2))
  })

  it('hears that a login has expired', async () => {
    const soon = new Date(test.clock.now().getTime() + 60_000).toISOString()

    await test.sam.post('/api/accounts', { ...gardenLogin, tokenExpiresAt: soon }).expect(201)
    watching = await watchTools(agent.token)
    test.clock.advance(61)
    await vi.waitFor(() => expect(heard()).toBe(1))
  })

  it('hears it again when an account is turned off and removed', async () => {
    watching = await watchTools(agent.token)
    const id = await connect()

    await vi.waitFor(() => expect(watching.seen()).toContain('notifications/tools/list_changed'))

    const heard = watching.seen().split('notifications/tools/list_changed').length

    await test.sam.patch(`/api/accounts/${id}`, { enabled: false }).expect(200)
    await test.sam.delete(`/api/accounts/${id}`).expect(204)

    await vi.waitFor(() =>
      expect(watching.seen().split('notifications/tools/list_changed').length).toBeGreaterThan(heard + 1),
    )
  })
})

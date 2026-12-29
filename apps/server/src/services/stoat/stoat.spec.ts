import type { AddressInfo } from 'node:net'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { WebSocketServer } from 'ws'

import { connectAgent, type TestAgent } from '../../testing/agent.js'
import { startStandIn, type StandIn } from '../../testing/stand-in.js'
import { createTestApp, type TestApp } from '../../testing/test-app.js'
import { stoat } from './stoat.js'

const TOKEN = 'stoat-token-0123456789abcdef'
const CHANNEL = '01HZZZZZZZZZZZZZZZZZZZZZZA'
const HISTORY_CHANNEL = '01HHISTORY0000000000000000'
const FIRST_HISTORY = 1000
const HISTORY_LENGTH = 800
const MESSAGE_ID = '01K8ZZZZZZZZZZZZZZZZZZZZZB'
const ALEX = '01USERALEX000000000000000A'
const SERVER_ID = '01SERVER00000000000000000A'
const DM_ID = '01DM00000000000000000000AA'
const SENT_ID = '01K9SENT0000000000000000AA'

type StoatMessage = {
  id: string
  sent_at: string | null
  author: string | null
  author_id: string
  content: string
  attachments: { name: unknown; size: unknown }[]
  edited: boolean
}

type Coverage = {
  returned: number
  found_oldest: boolean
  found_newest: boolean
  oldest_id: string | null
  newest_id: string | null
  next: string | null
}

type MessagesResult = { messages: StoatMessage[]; coverage: Coverage }

type ServersResult = {
  servers: { id: string; name: string; channels: { id: string; name: string; type: string }[] }[]
  direct_channels: { id: string; name: string; type: string }[]
}

function historyId(number: number): string {
  return `01HMSG${String(number).padStart(20, '0')}`
}

function historyNumber(id: string): number {
  return Number(id.slice(6))
}

function historyPage(query: { limit: string; before?: string; after?: string }): unknown[] {
  const first = FIRST_HISTORY + 1
  const last = FIRST_HISTORY + HISTORY_LENGTH
  const limit = Number(query.limit)
  const numbers: number[] = []

  if (query.before !== undefined) {
    for (let id = historyNumber(query.before) - 1; id >= first && numbers.length < limit; id--) {
      numbers.push(id)
    }
  } else if (query.after !== undefined) {
    for (let id = historyNumber(query.after) + 1; id <= last && numbers.length < limit; id++) {
      numbers.push(id)
    }
  } else {
    for (let id = last; id >= first && numbers.length < limit; id--) {
      numbers.push(id)
    }
  }

  return numbers.map((number) => ({
    _id: historyId(number),
    channel: HISTORY_CHANNEL,
    author: ALEX,
    content: `Note ${number}`,
  }))
}

const users = [{ _id: ALEX, username: 'alex', display_name: 'Alex' }]
const message = {
  _id: MESSAGE_ID,
  channel: CHANNEL,
  author: ALEX,
  content: 'Noon?',
  attachments: [{ _id: 'f', filename: 'menu.pdf', size: 12 }],
}

function readyPayload(): unknown {
  return {
    type: 'Ready',
    users: [
      { _id: '01USERSAM00000000000000000A', username: 'sam', relationship: 'User' },
      { _id: ALEX, username: 'alex', display_name: 'Alex' },
    ],
    servers: [{ _id: SERVER_ID, name: 'Lab', channels: [CHANNEL] }],
    channels: [
      { _id: CHANNEL, channel_type: 'TextChannel', server: SERVER_ID, name: 'general' },
      { _id: DM_ID, channel_type: 'DirectMessage', recipients: ['01USERSAM00000000000000000A', ALEX] },
    ],
  }
}

let test: TestApp
let standIn: StandIn
let wss: WebSocketServer
let agent: TestAgent
let eventsAddress = ''

beforeAll(async () => {
  test = await createTestApp({}, { services: [stoat] })
})

beforeEach(async () => {
  await test.clear()
  standIn = await startStandIn((app) => {
    app.get('/', (_request, response) => {
      response.json({ stoat: '0.16.2', ws: eventsAddress })
    })
    app.use((request, response) => {
      const header = ['x-session-token', 'x-bot-token'].find((name) => request.headers[name] === TOKEN)

      if (header === undefined) {
        response.status(401).json({ type: 'InvalidSession' })

        return
      }

      const query = new URL(request.originalUrl, 'http://stand-in.test').searchParams

      if (request.method === 'GET' && request.path === '/users/@me') {
        response.json({ _id: '01USERSAM00000000000000000A', username: 'sam' })
      } else if (request.method === 'GET' && request.path === `/channels/${HISTORY_CHANNEL}/messages`) {
        response.json({
          messages: historyPage({
            limit: query.get('limit') ?? '0',
            before: query.get('before') ?? undefined,
            after: query.get('after') ?? undefined,
          }),
          users,
        })
      } else if (request.method === 'GET' && request.path.endsWith('/messages')) {
        response.json({ messages: [message], users })
      } else if (request.method === 'POST' && request.path === `/channels/${HISTORY_CHANNEL}/search`) {
        const asked = (request.body ?? {}) as Record<string, unknown>

        response.json({
          messages: historyPage({
            limit: String(asked['limit'] ?? '0'),
            before: typeof asked['before'] === 'string' ? asked['before'] : undefined,
            after: typeof asked['after'] === 'string' ? asked['after'] : undefined,
          }),
          users,
        })
      } else if (request.method === 'POST' && request.path.endsWith('/search')) {
        response.json({ messages: [message], users })
      } else if (request.method === 'POST' && request.path.endsWith('/messages')) {
        response.json({ _id: SENT_ID, channel: request.path.split('/')[2] })
      } else {
        response.status(404).send()
      }
    })
  })
  eventsAddress = `${standIn.url.replace(/^http/, 'ws')}/`
  wss = new WebSocketServer({ server: standIn.server })
  wss.on('connection', (socket) => {
    socket.on('message', (data) => {
      const parsed = JSON.parse(data.toString()) as Record<string, unknown>

      if (parsed['token'] !== TOKEN) {
        socket.send(JSON.stringify({ type: 'Error', error: 'InvalidSession' }))

        return
      }

      socket.send(JSON.stringify({ type: 'Authenticated' }))
      socket.send(JSON.stringify(readyPayload()))
    })
  })
  agent = await connectAgent(test)
  await test.runtime
    .post('/api/accounts', {
      kind: 'stoat',
      name: 'Stoat',
      address: standIn.url,
      secret: TOKEN,
      settings: { token_kind: 'bot' },
    })
    .expect(201)
})

afterEach(async () => {
  await agent.close()
  for (const client of wss.clients) {
    client.terminate()
  }
  await new Promise<void>((resolve) => wss.close(() => resolve()))
  await standIn.close()
})

afterAll(() => test.close())

function ids(result: MessagesResult): string[] {
  return result.messages.map((message) => message.id)
}

function historyReads() {
  return standIn.seen.filter(
    (request) => request.method === 'GET' && request.path === `/channels/${HISTORY_CHANNEL}/messages`,
  )
}

describe('stoat', () => {
  it('verifies with the header the token kind names and refuses a token Stoat does not accept without showing it', async () => {
    const verified = standIn.seen.filter((request) => request.path === '/users/@me')

    expect(verified.map((request) => request.headers['x-bot-token'])).toEqual([TOKEN])

    await test.runtime
      .post('/api/accounts', {
        kind: 'stoat',
        name: 'Stoat user',
        address: standIn.url,
        secret: TOKEN,
        settings: { token_kind: 'user' },
      })
      .expect(201)

    expect(
      standIn.seen
        .filter((request) => request.path === '/users/@me')
        .map((request) => ['x-session-token', 'x-bot-token'].find((name) => request.headers[name] === TOKEN)),
    ).toEqual(['x-bot-token', 'x-session-token'])

    const refused = await test.runtime
      .post('/api/accounts', {
        kind: 'stoat',
        name: 'Other',
        address: standIn.url,
        secret: 'invented-wrong-token',
        settings: {},
      })
      .expect(400)

    expect(refused.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'secret',
          message:
            'Stoat did not accept this token. Check that it is current and that the token type matches it, then try again.',
        },
      ],
    })
    expect(refused.text).not.toContain('invented-wrong-token')

    const unreachable = await test.runtime
      .post('/api/accounts', {
        kind: 'stoat',
        name: 'Unreachable',
        address: 'http://127.0.0.1:1',
        secret: TOKEN,
        settings: {},
      })
      .expect(400)

    expect(unreachable.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'address',
          message:
            'Mycelium could not reach Stoat. Check the server address and that the server is running, then try again.',
        },
      ],
    })

    const invalid = await test.runtime
      .post('/api/accounts', {
        kind: 'stoat',
        name: 'Other2',
        address: standIn.url,
        secret: TOKEN,
        settings: { token_kind: 'robot' },
      })
      .expect(400)

    expect(invalid.body).toMatchObject({
      code: 'settings_invalid',
      errors: [
        { field: 'token_kind', message: 'Choose whether the token belongs to a user session or a bot.' },
      ],
    })
  })

  it('lists servers over the events socket and reads, searches and sends messages', async () => {
    const { tools } = await agent.client.listTools()
    const send = tools.find((tool) => tool.name === 'stoat__send_message')

    expect(send?.description).not.toContain("person's approval")

    const servers = (await agent.call('stoat__list_servers', {})).json as ServersResult

    expect(servers).toEqual({
      servers: [
        { id: SERVER_ID, name: 'Lab', channels: [{ id: CHANNEL, name: 'general', type: 'TextChannel' }] },
      ],
      direct_channels: [{ id: DM_ID, name: 'Alex', type: 'DirectMessage' }],
    })

    const messages = (await agent.call('stoat__get_messages', { channel: CHANNEL, limit: 5 }))
      .json as MessagesResult

    expect(messages.messages[0]).toMatchObject({
      content: 'Noon?',
      author: 'Alex',
      attachments: [{ name: 'menu.pdf', size: 12 }],
    })
    expect(messages.messages[0]?.sent_at?.startsWith('20')).toBe(true)

    const found = (await agent.call('stoat__search_messages', { channel: CHANNEL, query: 'noon' }))
      .json as MessagesResult

    expect(found.messages[0]?.content).toBe('Noon?')
    expect(found.coverage.returned).toBe(1)
    expect(found.coverage.next).toBeNull()

    const sent = await agent.call('stoat__send_message', {
      channel: CHANNEL,
      content: 'Yes.',
      reply_to: MESSAGE_ID,
    })

    expect(sent.isError).toBe(false)
    expect(sent.json).toEqual({ sent: true, id: SENT_ID })

    const badChannel = await agent.call('stoat__get_messages', { channel: '../users' })

    expect(badChannel.isError).toBe(true)
    expect(badChannel.text).toBe(
      'Give the id in channel, 26 letters and numbers, as listed by list_servers or get_messages.',
    )

    const longQuery = await agent.call('stoat__search_messages', { channel: CHANNEL, query: 'x'.repeat(65) })

    expect(longQuery.isError).toBe(true)
    expect(longQuery.text).toBe('Shorten query to 64 characters or fewer.')

    const fetched = standIn.seen.filter(
      (request) => request.method === 'GET' && request.path === `/channels/${CHANNEL}/messages`,
    )

    expect(fetched[0]?.query.get('limit')).toBe('5')
    expect(fetched[0]?.query.get('include_users')).toBe('true')
    expect(fetched[0]?.headers['x-bot-token']).toBe(TOKEN)

    const searched = standIn.seen.filter(
      (request) => request.method === 'POST' && request.path === `/channels/${CHANNEL}/search`,
    )

    expect(searched[0]?.json).toMatchObject({ query: 'noon' })

    const posts = standIn.seen.filter(
      (request) => request.method === 'POST' && request.path === `/channels/${CHANNEL}/messages`,
    )

    expect(posts).toHaveLength(1)
    expect(posts[0]?.json).toEqual({ content: 'Yes.', replies: [{ id: MESSAGE_ID, mention: false }] })
  })

  it('reads a limit of 250 back in three requests, each before the oldest message so far', async () => {
    const answer = await agent.call('stoat__get_messages', { channel: HISTORY_CHANNEL, limit: 250 })

    expect(answer.isError).toBe(false)

    const result = answer.json as MessagesResult
    const oldestFirst = Array.from({ length: 250 }, (_, index) => historyId(FIRST_HISTORY + 551 + index))
    const queries = historyReads().map((request) => request.query.toString())

    expect(ids(result)).toEqual(oldestFirst)
    expect(queries).toHaveLength(3)
    expect(queries[0]).toContain('limit=100')
    expect(queries[0]).not.toContain('before=')
    expect(queries[1]).toContain('limit=100')
    expect(queries[1]).toContain(`before=${historyId(FIRST_HISTORY + 701)}`)
    expect(queries[2]).toContain('limit=50')
    expect(queries[2]).toContain(`before=${historyId(FIRST_HISTORY + 601)}`)
    expect(result.coverage.returned).toBe(250)
    expect(result.coverage.found_newest).toBe(true)
    expect(result.coverage.next).toBe(historyId(FIRST_HISTORY + 551))
  })

  it('pages forwards from an after message, oldest first, and next continues from the newest returned', async () => {
    const answer = await agent.call('stoat__get_messages', {
      channel: HISTORY_CHANNEL,
      after: historyId(FIRST_HISTORY),
      limit: 250,
    })

    expect(answer.isError).toBe(false)

    const result = answer.json as MessagesResult
    const oldestFirst = Array.from({ length: 250 }, (_, index) => historyId(FIRST_HISTORY + 1 + index))

    expect(ids(result)).toEqual(oldestFirst)
    expect(historyReads()[1]?.query.toString()).toContain(`after=${historyId(FIRST_HISTORY + 100)}`)
    expect(historyReads()[1]?.query.get('sort')).toBe('Oldest')
    expect(result.coverage.next).toBe(historyId(FIRST_HISTORY + 250))
  })

  it('clamps a limit above 500 to 500', async () => {
    const answer = await agent.call('stoat__get_messages', { channel: HISTORY_CHANNEL, limit: 9999 })
    const result = answer.json as MessagesResult

    expect(ids(result)).toHaveLength(500)
    expect(historyReads()).toHaveLength(5)
  })

  it('says there is nothing older when reading reaches the start of the channel', async () => {
    const answer = await agent.call('stoat__get_messages', {
      channel: HISTORY_CHANNEL,
      before: historyId(FIRST_HISTORY + 4),
      limit: 100,
    })
    const result = answer.json as MessagesResult

    expect(ids(result)).toHaveLength(3)
    expect(result.coverage.found_oldest).toBe(true)
    expect(result.coverage.found_newest).toBe(false)
    expect(result.coverage.next).toBeNull()
  })

  it('passes before and after through to the search', async () => {
    const before = historyId(FIRST_HISTORY + 20)
    const after = historyId(FIRST_HISTORY + 10)
    const answer = await agent.call('stoat__search_messages', {
      channel: HISTORY_CHANNEL,
      query: 'note',
      before,
      after,
    })

    expect(answer.isError).toBe(false)

    const result = answer.json as MessagesResult
    const searches = standIn.seen.filter(
      (request) => request.method === 'POST' && request.path === `/channels/${HISTORY_CHANNEL}/search`,
    )
    const sent = searches[0]?.json as Record<string, unknown>

    expect(sent['before']).toBe(before)
    expect(sent['after']).toBe(after)
    expect(sent['sort']).toBe('Latest')
    expect(ids(result)).toHaveLength(19)
    expect(result.coverage.found_oldest).toBe(true)
    expect(result.coverage.found_newest).toBe(false)
  })

  it('does not send the token to an events address on another domain', async () => {
    const other = await startStandIn((app) => {
      app.get('/', (_request, response) => response.json({ stoat: '0.16.2', ws: 'ws://never.test/' }))
    })
    let otherConnections = 0
    const otherWss = new WebSocketServer({ server: other.server })

    otherWss.on('connection', () => {
      otherConnections += 1
    })

    const otherPort = (other.server.address() as AddressInfo).port

    eventsAddress = `ws://localhost:${otherPort}/`

    await test.runtime
      .post('/api/accounts', {
        kind: 'stoat',
        name: 'Elsewhere',
        address: standIn.url,
        secret: TOKEN,
        settings: { token_kind: 'bot' },
      })
      .expect(201)

    const answer = await agent.call('elsewhere__list_servers', {})

    expect(answer.isError).toBe(true)
    expect(answer.text).toBe(
      'This server named an events address on a different domain, so Mycelium did not send the token there. Check the server address, then try again.',
    )
    expect(otherConnections).toBe(0)
    expect(other.seen).toEqual([])

    for (const client of otherWss.clients) {
      client.terminate()
    }
    await new Promise<void>((resolve) => otherWss.close(() => resolve()))
    await other.close()
  })
})

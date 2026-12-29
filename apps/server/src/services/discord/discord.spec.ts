import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connectAgent, type TestAgent } from '../../testing/agent.js'
import { startStandIn, type StandIn } from '../../testing/stand-in.js'
import { createTestApp, type TestApp } from '../../testing/test-app.js'
import { discord } from './discord.js'

const TOKEN = 'bot-token-1234'
const FIRST_ID = 1001
const SEARCH_MATCHES = 300

type Posted = { channel: string; body: unknown }

type DiscordMessage = {
  id: string
  channel: string
  sent_at: string
  author: string | null
  content: string
}

type Coverage = {
  returned: number
  found_oldest: boolean
  found_newest: boolean
  oldest_id: string | null
  newest_id: string | null
  next: string | null
}

type MessagesResult = { messages: DiscordMessage[]; coverage: Coverage }

function historyLength(channel: string): number {
  if (channel === '30') {
    return 250
  }

  if (channel === '40') {
    return 800
  }

  return 0
}

function inventedMessage(channel: string, id: number): unknown {
  const author = id % 2 === 0 ? 'Sam' : 'Alex'

  return {
    id: String(id),
    channel_id: channel,
    timestamp: '2026-10-27T09:00:00Z',
    author: { username: author.toLowerCase(), global_name: author },
    content: `Note ${id}`,
  }
}

let test: TestApp
let standIn: StandIn
let agent: TestAgent
let posted: Posted[]

beforeAll(async () => {
  test = await createTestApp({}, { services: [discord] })
})

beforeEach(async () => {
  await test.clear()
  posted = []
  standIn = await startStandIn((app) => {
    app.get('/users/@me', (request, response) => {
      if (request.headers.authorization === `Bot ${TOKEN}`) {
        response.json({ id: '1', username: 'mycelium-bot' })
      } else {
        response.status(401).json({ message: '401: Unauthorized' })
      }
    })
    app.get('/users/@me/guilds', (_request, response) => {
      response.json([{ id: '10', name: 'Garden club' }])
    })
    app.get('/guilds/:server/channels', (request, response) => {
      response.json([{ id: '20', name: 'general', type: 0, parent_id: null, server: request.params.server }])
    })
    app.get('/guilds/:server/messages/search', (request, response) => {
      const query = new URL(request.originalUrl, 'http://stand-in.test').searchParams

      if (query.get('content') === 'notes') {
        const offset = Number(query.get('offset') ?? '0')
        const limit = Number(query.get('limit'))
        const hits: unknown[] = []

        for (let index = offset; index < Math.min(SEARCH_MATCHES, offset + limit); index++) {
          hits.push([inventedMessage('30', FIRST_ID + SEARCH_MATCHES - 1 - index)])
        }

        response.json({ messages: hits, total_results: SEARCH_MATCHES })

        return
      }

      response.json({
        messages: [
          [
            {
              id: '31',
              channel_id: '20',
              timestamp: '2026-10-27T09:00:00Z',
              author: { username: 'sam' },
              content: 'Seeds arrived',
            },
          ],
        ],
      })
    })
    app.get('/channels/:channel/messages', (request, response) => {
      const query = new URL(request.originalUrl, 'http://stand-in.test').searchParams
      const channel = String(request.params.channel)
      const length = historyLength(channel)

      if (length > 0) {
        const last = FIRST_ID + length - 1
        const limit = Number(query.get('limit'))
        const ids: number[] = []
        const before = query.get('before')
        const after = query.get('after')

        if (before !== null) {
          for (let id = Number(before) - 1; id >= FIRST_ID && ids.length < limit; id--) {
            ids.push(id)
          }
        } else if (after !== null) {
          for (let id = Number(after) + 1; id <= last && ids.length < limit; id++) {
            ids.push(id)
          }

          ids.reverse()
        } else {
          for (let id = last; id >= FIRST_ID && ids.length < limit; id--) {
            ids.push(id)
          }
        }

        response.json(ids.map((id) => inventedMessage(channel, id)))

        return
      }

      response.json([
        {
          id: '31',
          channel_id: channel,
          timestamp: '2026-10-27T09:00:00Z',
          author: { username: 'sam', global_name: 'Sam' },
          content: 'Seeds arrived',
        },
      ])
    })
    app.post('/channels/:channel/messages', (request, response) => {
      const channel = String(request.params.channel)

      posted.push({ channel, body: request.body })
      response.json({ id: '99', channel_id: channel })
    })
  })
  agent = await connectAgent(test)
  await test.runtime
    .post('/api/accounts', {
      kind: 'discord',
      name: 'Discord',
      address: standIn.url,
      account: 'Sam',
      secret: TOKEN,
      settings: {},
    })
    .expect(201)
})

afterEach(async () => {
  await agent.close()
  await standIn.close()
})

afterAll(() => test.close())

async function readMessages(args: Record<string, unknown>): Promise<MessagesResult> {
  const answer = await agent.call('discord__get_messages', args)

  expect(answer.isError).toBe(false)

  return answer.json as MessagesResult
}

function ids(result: MessagesResult): string[] {
  return result.messages.map((message) => message.id)
}

function readsOf(channel: string) {
  return standIn.seen.filter(
    (request) => request.method === 'GET' && request.path === `/channels/${channel}/messages`,
  )
}

describe('discord', () => {
  it('checks the bot token against Discord and refuses one Discord does not accept without showing it', async () => {
    expect(standIn.seen[0]).toMatchObject({ method: 'GET', path: '/users/@me' })
    expect(standIn.seen[0]?.headers.authorization).toBe(`Bot ${TOKEN}`)

    const refused = await test.runtime
      .post('/api/accounts', {
        kind: 'discord',
        name: 'Other',
        address: standIn.url,
        account: 'Sam',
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
            'Discord did not accept this bot token. Copy it again from the Bot page of your application in the Discord Developer Portal, then try again.',
        },
      ],
    })
    expect(refused.text).not.toContain('invented-wrong-token')

    const unreachable = await test.runtime
      .post('/api/accounts', {
        kind: 'discord',
        name: 'Unreachable',
        address: 'http://127.0.0.1:1',
        account: 'Sam',
        secret: TOKEN,
        settings: {},
      })
      .expect(400)

    expect(unreachable.body).toMatchObject({
      code: 'service_refused',
      errors: [{ field: 'address', message: 'Mycelium could not reach Discord. Try again in a moment.' }],
    })
  })

  it('lists servers and channels and reads and searches messages', async () => {
    const servers = await agent.call('discord__list_servers', {})

    expect(servers.json).toEqual([{ id: '10', name: 'Garden club' }])

    const channels = await agent.call('discord__list_channels', { server: '10' })

    expect(channels.json).toEqual([{ id: '20', name: 'general', kind: 0, category: null }])

    const readAnswer = await agent.call('discord__get_messages', { channel: '20', limit: 5 })
    const readResult = readAnswer.json as MessagesResult

    expect(readResult.messages[0]).toMatchObject({ content: 'Seeds arrived', author: 'Sam' })

    const found = await agent.call('discord__search_messages', { server: '10', query: 'seeds' })

    expect(JSON.stringify(found.json)).toContain('Seeds arrived')
  })

  it("opens a sent message with a line saying the Mycelium agent posted it on the person's behalf", async () => {
    const sent = await agent.call('discord__send_message', {
      channel: '20',
      content: 'Seeds are in the shed.',
    })

    expect(sent.isError).toBe(false)
    expect(sent.json).toEqual({ id: '99', channel: '20' })
    expect(posted).toHaveLength(1)
    expect(posted[0]?.channel).toBe('20')

    const body = posted[0]?.body as { content: string }

    expect(body.content.startsWith('*Posted by the Mycelium agent on behalf of Sam.*')).toBe(true)
    expect(body.content.endsWith('Seeds are in the shed.')).toBe(true)
  })

  it('refuses ids that are not digits instead of extending the request path', async () => {
    const readAnswer = await agent.call('discord__get_messages', { channel: '20/../../users/@me' })
    const channels = await agent.call('discord__list_channels', { server: '10?x=1' })
    const sent = await agent.call('discord__send_message', {
      channel: '20/../../users/@me',
      content: 'Seeds are in the shed.',
    })

    expect(readAnswer.isError).toBe(true)
    expect(readAnswer.text).toContain('digits only')
    expect(channels.isError).toBe(true)
    expect(sent.isError).toBe(true)
    expect(posted).toEqual([])
  })

  it('reads a limit of 250 back in three requests, each before the oldest message so far', async () => {
    const result = await readMessages({ channel: '30', limit: 250 })
    const newestFirst = Array.from({ length: 250 }, (_, index) => String(FIRST_ID + 249 - index))

    expect(ids(result)).toEqual(newestFirst)
    expect(readsOf('30').map((request) => [request.query.get('limit'), request.query.get('before')])).toEqual(
      [
        ['100', null],
        ['100', '1151'],
        ['50', '1051'],
      ],
    )
    expect(result.coverage.returned).toBe(250)
    expect(result.coverage.found_newest).toBe(true)
    expect(result.coverage.next).toBe('1001')
  })

  it('starts below a before message and ends when the channel does', async () => {
    const result = await readMessages({ channel: '30', before: '1011', limit: 100 })

    expect(ids(result)).toHaveLength(10)
    expect(result.coverage).toEqual({
      returned: 10,
      found_oldest: true,
      found_newest: false,
      oldest_id: '1001',
      newest_id: '1010',
      next: null,
    })
  })

  it('pages forwards from an after message and next continues from the newest returned', async () => {
    const readResult = await readMessages({ channel: '30', after: '1000', limit: 250 })
    const following = await readMessages({ channel: '30', after: '1240', limit: 100 })
    const newestFirst = Array.from({ length: 250 }, (_, index) => String(FIRST_ID + 249 - index))

    expect(ids(readResult)).toEqual(newestFirst)
    expect(
      readsOf('30')
        .slice(0, 3)
        .map((request) => [request.query.get('limit'), request.query.get('after')]),
    ).toEqual([
      ['100', '1000'],
      ['100', '1100'],
      ['50', '1200'],
    ])
    expect(readResult.coverage.next).toBe('1250')
    expect(ids(following)).toHaveLength(10)
    expect(following.coverage.found_newest).toBe(true)
    expect(following.coverage.next).toBeNull()
  })

  it('clamps a limit above 500 to 500', async () => {
    const result = await readMessages({ channel: '40', limit: 9999 })

    expect(ids(result)).toHaveLength(500)
    expect(readsOf('40')).toHaveLength(5)
    expect(result.coverage.next).toBe('1301')
  })

  it('pages search results with offsets of 25 and stops at the page cap saying where to continue', async () => {
    const found = await agent.call('discord__search_messages', { server: '10', query: 'notes', limit: 500 })
    const rest = await agent.call('discord__search_messages', {
      server: '10',
      query: 'notes',
      limit: 500,
      offset: 250,
    })
    const foundResult = found.json as MessagesResult
    const restResult = rest.json as MessagesResult
    const searches = standIn.seen.filter(
      (request) => request.method === 'GET' && request.path === '/guilds/10/messages/search',
    )

    expect(ids(foundResult)).toHaveLength(250)
    expect(searches.slice(0, 10).map((request) => request.query.get('offset'))).toEqual(
      Array.from({ length: 10 }, (_, index) => String(index * 25)),
    )
    expect(foundResult.coverage.next).toBe('250')
    expect(ids(restResult)).toHaveLength(50)
    expect(restResult.coverage.next).toBeNull()
  })
})

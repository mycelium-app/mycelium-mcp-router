import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connectAgent, type TestAgent } from '../testing/agent.js'
import { startStandIn, type StandIn } from '../testing/stand-in.js'
import { createTestApp, type TestApp } from '../testing/test-app.js'
import { basicAuth } from './http.js'
import { zulip } from './zulip.js'

const ACCOUNT = 'sam@example.com'
const API_KEY = 'zulip-key-0123456789abcdef'
const DAY = 86_400
const START = 1_700_000_000

type FakeMessage = {
  id: number
  type: string
  timestamp: number
  sender_full_name: string
  sender_email: string
  display_recipient: string
  subject: string
  content: string
}

type FakeOperator = { operator?: unknown; operand?: unknown; negated?: unknown }

type ZulipMessage = {
  id: number
  sent_at: number
  sender: string
  sender_email: string
  place: { channel?: unknown; topic?: unknown; direct_with?: string[] }
  content: string
}

type Coverage = {
  returned: number
  found_oldest: boolean
  found_newest: boolean
  oldest_id: number | null
  newest_id: number | null
  next: number | null
}

type MessagesResult = { messages: ZulipMessage[]; coverage: Coverage }

function message(
  id: number,
  sentAt: number,
  sender: [string, string],
  channel: string,
  topic: string,
  content: string,
): FakeMessage {
  return {
    id,
    type: 'stream',
    timestamp: sentAt,
    sender_full_name: sender[0],
    sender_email: sender[1],
    display_recipient: channel,
    subject: topic,
    content,
  }
}

function history(): FakeMessage[] {
  const alex: [string, string] = ['Alex', 'alex@example.com']
  const robin: [string, string] = ['Robin', 'robin@example.com']
  const sam: [string, string] = ['Sam', ACCOUNT]
  const all = [
    message(41, START, alex, 'general', 'lunch', 'Noon?'),
    message(42, START + 60, robin, 'general', 'lunch', 'Pizza secret-recipe?'),
  ]

  for (let index = 0; index < 8; index++) {
    const id = 51 + index
    const who = [alex, robin, sam][index % 3] as [string, string]
    const topic = id === 56 ? 'ops' : 'release'

    all.push(message(id, START + DAY * (index + 1), who, 'dev', topic, `Release note ${id}`))
  }

  return all
}

function applies(message: FakeMessage, operator: FakeOperator): boolean {
  const operand = String(operator.operand ?? '')
  let held: boolean

  switch (operator.operator) {
    case 'stream':
      held = message.display_recipient === operand
      break
    case 'topic':
      held = message.subject === operand
      break
    case 'sender':
      held = message.sender_email === operand
      break
    case 'search':
      held = message.content.toLowerCase().includes(operand.toLowerCase())
      break
    default:
      held = true
  }

  return held !== (operator.negated === true)
}

function page(query: URLSearchParams): unknown {
  const narrow = JSON.parse(query.get('narrow') ?? '[]') as FakeOperator[]
  const matching = history().filter((message) => narrow.every((operator) => applies(message, operator)))
  const before = Number(query.get('num_before'))
  const after = Number(query.get('num_after'))
  const include = query.get('include_anchor') === null || query.get('include_anchor') === 'true'
  let extra = 0
  let older: FakeMessage[]
  let newer: FakeMessage[]
  const anchor = query.get('anchor')

  if (anchor === 'newest') {
    older = matching
    newer = []
  } else if (anchor === 'oldest' || anchor === 'first_unread') {
    older = []
    newer = matching
  } else {
    const anchorId = Number(anchor)

    older = matching.filter((entry) => entry.id < anchorId)
    newer = matching.filter((entry) => entry.id > anchorId)

    if (include) {
      const held = matching.find((entry) => entry.id === anchorId)

      if (held !== undefined) {
        newer.unshift(held)
        extra = 1
      }
    }
  }

  const takenOlder = older.slice(Math.max(0, older.length - before))
  const takenNewer = newer.slice(0, after + extra)

  return {
    result: 'success',
    messages: [...takenOlder, ...takenNewer],
    found_oldest: older.length <= before,
    found_newest: newer.length <= after + extra,
    found_anchor: true,
  }
}

let test: TestApp
let standIn: StandIn
let agent: TestAgent

beforeAll(async () => {
  test = await createTestApp({}, { services: [zulip] })
})

beforeEach(async () => {
  await test.clear()
  standIn = await startStandIn((app) => {
    app.use((request, response) => {
      const expected = `Basic ${Buffer.from(`${ACCOUNT}:${API_KEY}`).toString('base64')}`

      if (request.headers.authorization !== expected) {
        response.status(401).json({ result: 'error', msg: 'Invalid API key', code: 'UNAUTHORIZED' })

        return
      }

      const query = new URL(request.originalUrl, 'http://stand-in.test').searchParams

      if (request.method === 'GET' && request.path === '/api/v1/users/me') {
        response.json({ result: 'success', email: ACCOUNT })
      } else if (request.method === 'GET' && request.path === '/api/v1/users/me/subscriptions') {
        response.json({
          result: 'success',
          subscriptions: [{ stream_id: 7, name: 'general', description: 'Everything' }],
        })
      } else if (request.method === 'GET' && request.path === '/api/v1/users') {
        response.json({
          result: 'success',
          members: [
            { email: 'alex@example.com', full_name: 'Alex Reed' },
            { email: 'robin@example.com', full_name: 'Robin' },
            { email: ACCOUNT, full_name: 'Sam' },
          ],
        })
      } else if (request.method === 'GET' && request.path === '/api/v1/messages') {
        response.json(page(query))
      } else if (request.method === 'GET' && request.path.startsWith('/api/v1/messages/')) {
        const found = history().find((entry) => request.path.endsWith(`/${entry.id}`))

        if (found !== undefined) {
          response.json({ result: 'success', message: found })
        } else {
          response.status(400).json({ result: 'error', msg: 'Invalid message(s)' })
        }
      } else if (request.method === 'POST' && request.path === '/api/v1/messages') {
        response.json({ result: 'success', id: 99 })
      } else {
        response.status(404).send()
      }
    })
  })
  agent = await connectAgent(test)
  await test.runtime
    .post('/api/accounts', {
      kind: 'zulip',
      name: 'Zulip',
      address: standIn.url,
      account: ACCOUNT,
      secret: API_KEY,
      settings: {},
    })
    .expect(201)
})

afterEach(async () => {
  await agent.close()
  await standIn.close()
})

afterAll(() => test.close())

async function read(tool: string, args: Record<string, unknown>): Promise<MessagesResult> {
  const answer = await agent.call(`zulip__${tool}`, args)

  expect(answer.isError).toBe(false)

  return answer.json as MessagesResult
}

function ids(result: MessagesResult): number[] {
  return result.messages.map((message) => message.id)
}

describe('zulip', () => {
  it('offers its tools under its own name, with the arguments and operators its descriptions name', async () => {
    const { tools } = await agent.client.listTools()
    const described = (name: string) =>
      tools.find((tool) => tool.name === `zulip__${name}`)?.description ?? ''

    expect(described('send_message')).not.toContain("person's approval")

    for (const word of ['anchor', 'before', 'after', 'since', 'until', 'sender', 'message', 'next']) {
      expect(described('get_messages')).toContain(word)
    }

    for (const word of ['from:', 'stream:', 'topic:', 'has:', 'is:', 'near:', 'id:', 'me']) {
      expect(described('search_messages')).toContain(word)
    }
  })

  it('checks the login against Zulip with the account credentials and refuses one Zulip does not accept without showing it', async () => {
    expect(standIn.seen[0]).toMatchObject({ method: 'GET', path: '/api/v1/users/me' })
    expect(standIn.seen[0]?.headers.authorization).toBe(basicAuth(ACCOUNT, API_KEY))

    const refused = await test.runtime
      .post('/api/accounts', {
        kind: 'zulip',
        name: 'Other',
        address: standIn.url,
        account: ACCOUNT,
        secret: 'invented-wrong-key',
        settings: {},
      })
      .expect(400)

    expect(refused.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'secret',
          message:
            'Zulip did not accept this email and API key. Check them in Zulip under Personal settings, Account and privacy, then try again.',
        },
      ],
    })
    expect(refused.text).not.toContain('invented-wrong-key')

    const unreachable = await test.runtime
      .post('/api/accounts', {
        kind: 'zulip',
        name: 'Unreachable',
        address: 'http://127.0.0.1:1',
        account: ACCOUNT,
        secret: API_KEY,
        settings: {},
      })
      .expect(400)

    expect(unreachable.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'address',
          message:
            'Mycelium could not reach Zulip. Check the Zulip address and that the server is running, then try again.',
        },
      ],
    })
  })

  it('lists channels and reads, searches and sends messages with the requests Zulip expects', async () => {
    const channels = await agent.call('zulip__list_channels', {})

    expect(channels.json).toEqual([{ id: 7, name: 'general', description: 'Everything' }])

    const messages = await read('get_messages', { channel: 'general', topic: 'lunch', before: 5 })

    expect(messages.messages[0]?.content).toBe('Noon?')
    expect(messages.messages[0]?.place).toEqual({ channel: 'general', topic: 'lunch' })

    await read('search_messages', { query: 'lunch plans' })

    const sent = await agent.call('zulip__send_message', {
      channel: 'general',
      topic: 'lunch',
      content: 'Yes, noon.',
    })
    const direct = await agent.call('zulip__send_message', {
      direct_to: ['alex@example.com'],
      content: 'Hi',
    })
    const neither = await agent.call('zulip__send_message', { content: 'Hi' })

    expect(sent.isError).toBe(false)
    expect(sent.json).toEqual({ sent: true, id: 99 })
    expect(direct.isError).toBe(false)
    expect(neither.isError).toBe(true)
    expect(neither.text).toBe('Give either channel and topic, or direct_to, not both and not neither.')

    const fetched = standIn.seen.filter(
      (request) => request.method === 'GET' && request.path === '/api/v1/messages',
    )

    expect(fetched).toHaveLength(2)
    expect(fetched[0]?.query.get('num_before')).toBe('5')
    expect(fetched[0]?.query.get('anchor')).toBe('newest')
    expect(fetched[0]?.query.get('narrow')).toContain('{"operator":"stream","operand":"general"}')
    expect(fetched[0]?.query.get('narrow')).toContain('{"operator":"topic","operand":"lunch"}')
    expect(fetched[1]?.query.get('narrow')).toContain('"operator":"search"')
    expect(fetched[1]?.query.get('narrow')).toContain('"operand":"lunch plans"')

    const posts = standIn.seen.filter(
      (request) => request.method === 'POST' && request.path === '/api/v1/messages',
    )

    expect(posts.map((request) => request.body.toString())).toEqual([
      'type=stream&to=general&topic=lunch&content=Yes%2C+noon.',
      'type=private&to=%5B%22alex%40example.com%22%5D&content=Hi',
    ])
  })

  it('returns a message id with its neighbours in the same topic', async () => {
    const result = await read('get_messages', { message: 54, before: 1, after: 1 })

    expect(ids(result)).toEqual([53, 54, 55])
    expect(result.coverage).toEqual({
      returned: 3,
      found_oldest: false,
      found_newest: false,
      oldest_id: 53,
      newest_id: 55,
      next: 53,
    })
  })

  it('still honours the older limit argument', async () => {
    const limited = await read('get_messages', { limit: 2 })
    const counted = await read('get_messages', { before: 2 })

    expect(ids(limited)).toEqual(ids(counted))
    expect(limited.coverage.returned).toBe(2)
  })

  it('returns a permalink message with the replies around it in its topic', async () => {
    const link = 'https://zulip.example.com/#narrow/channel/12-dev/topic/release/near/57'
    const result = await read('get_messages', { message: link })

    expect(ids(result)).toEqual([51, 52, 53, 54, 55, 57, 58])
    expect(result.coverage.found_oldest).toBe(true)
    expect(result.coverage.found_newest).toBe(true)
    expect(result.coverage.next).toBeNull()
    expect(standIn.seen.some((request) => request.path === '/api/v1/messages/57')).toBe(true)
  })

  it('refuses a link without a message id without reaching Zulip', async () => {
    const answer = await agent.call('zulip__get_messages', {
      message: 'https://zulip.example.com/#narrow/channel/12-dev/topic/release',
    })

    expect(answer.isError).toBe(true)
    expect(answer.text).toContain('/near/')
    expect(standIn.seen.filter((request) => request.path.startsWith('/api/v1/messages'))).toHaveLength(0)
  })

  it('pages back through history with the next cursor without repeating a message', async () => {
    const first = await read('get_messages', { channel: 'dev', before: 3 })
    const second = await read('get_messages', { channel: 'dev', before: 3, anchor: first.coverage.next })
    const third = await read('get_messages', { channel: 'dev', before: 3, anchor: second.coverage.next })

    expect(ids(first)).toEqual([56, 57, 58])
    expect(first.coverage.found_oldest).toBe(false)
    expect(first.coverage.found_newest).toBe(true)
    expect(ids(second)).toEqual([53, 54, 55])
    expect(ids(third)).toEqual([51, 52])
    expect(third.coverage.found_oldest).toBe(true)
    expect(third.coverage.next).toBeNull()
  })

  it('reads forward from the oldest message and pages with next', async () => {
    const first = await read('get_messages', { channel: 'dev', anchor: 'oldest', after: 5 })
    const second = await read('get_messages', { channel: 'dev', after: 5, anchor: first.coverage.next })

    expect(ids(first)).toEqual([51, 52, 53, 54, 55])
    expect(first.coverage.next).toBe(55)
    expect(ids(second)).toEqual([56, 57, 58])
    expect(second.coverage.found_newest).toBe(true)
    expect(second.coverage.next).toBeNull()
  })

  it('stops at the since boundary and says nothing older is in range', async () => {
    const since = new Date((START + DAY * 6) * 1000).toISOString()
    const result = await read('get_messages', { channel: 'dev', since })

    expect(ids(result)).toEqual([56, 57, 58])
    expect(result.coverage.found_oldest).toBe(true)
    expect(result.coverage.next).toBeNull()
    expect(standIn.seen.filter((request) => request.path === '/api/v1/messages')).toHaveLength(1)
  })

  it('drops newer messages than until and includes the whole day a date-only until names', async () => {
    const day = (offset: number) => new Date((START + DAY * offset) * 1000).toISOString().slice(0, 10)
    const window = await read('get_messages', { channel: 'dev', since: day(2), until: day(4) })
    const capped = await read('get_messages', { channel: 'dev', until: day(4), before: 2 })

    expect(ids(window)).toEqual([52, 53, 54])
    expect(window.coverage.found_oldest).toBe(true)
    expect(window.coverage.found_newest).toBe(true)
    expect(ids(capped)).toEqual([53, 54])
    expect(capped.coverage.found_oldest).toBe(false)
    expect(capped.coverage.next).toBe(53)
  })

  it('refuses a date it cannot read with the format to use', async () => {
    const answer = await agent.call('zulip__get_messages', { channel: 'dev', since: 'last Thursday' })

    expect(answer.isError).toBe(true)
    expect(answer.text).toContain('ISO 8601')
    expect(standIn.seen.filter((request) => request.path === '/api/v1/messages')).toHaveLength(0)
  })

  it('searches by topic, sender name and dates alongside keywords', async () => {
    const since = new Date((START + DAY * 3) * 1000).toISOString().slice(0, 10)
    const byTopic = await read('search_messages', { channel: 'dev', topic: 'ops' })
    const byName = await read('search_messages', { channel: 'dev', sender: 'alex', query: 'release' })
    const byDate = await read('search_messages', { channel: 'dev', sender: 'robin@example.com', since })

    expect(ids(byTopic)).toEqual([56])
    expect(ids(byName)).toEqual([51, 54, 57])
    expect(ids(byDate)).toEqual([55, 58])
  })

  it('turns from:, sender:, channel:, quoted values and near: in the query into the narrow', async () => {
    const mine = await read('search_messages', { query: 'from:me' })
    const senderMe = await read('search_messages', { query: 'sender:me channel:dev -topic:ops' })
    const quoted = await read('search_messages', { query: 'stream:general topic:"lunch" pizza' })
    const near = await read('search_messages', { query: 'near:53 channel:dev', before: 1, after: 1 })

    expect(ids(mine)).toEqual([53, 56])
    expect(ids(senderMe)).toEqual([53])
    expect(ids(quoted)).toEqual([42])
    expect(ids(near)).toEqual([52, 53, 54])

    const narrows = standIn.seen
      .filter((request) => request.path === '/api/v1/messages')
      .map((request) => request.query.get('narrow') ?? '')

    expect(narrows.some((narrow) => narrow.includes('"operand":"sam@example.com"'))).toBe(true)
  })

  it('refuses an operator it is not given, naming it, without reaching Zulip', async () => {
    const answer = await agent.call('zulip__search_messages', { query: 'frm:me lunch' })

    expect(answer.isError).toBe(true)
    expect(answer.text).toContain('frm:')
    expect(answer.text).toContain('not supported')
    expect(answer.text).toContain('from')
    expect(standIn.seen.filter((request) => request.path === '/api/v1/messages')).toHaveLength(0)
  })
})

import { once } from 'node:events'
import type { AddressInfo } from 'node:net'

import { afterEach, vi } from 'vitest'
import { type ClientOptions, WebSocket } from 'ws'

import type { ConnectedApp, RuntimeState } from '../apps/apps.schemas.js'
import { AppsService } from '../apps/apps.service.js'
import { at } from '../common/values.js'
import { ACCESS_TOKEN_SECONDS, LIVE_RUNTIME_PATH } from '../constants.js'
import { LIVE } from '../mentions/mentions.gateway.js'
import { WAITS } from '../mentions/listeners.service.js'
import type { RuleEntry } from '../mentions/rules.schemas.js'
import { discord } from '../services/discord/discord.js'
import type { Mention } from '../services/service.js'
import { STOAT_LIMITS } from '../services/stoat/mentions.js'
import { stoat } from '../services/stoat/stoat.js'
import { zulip } from '../services/zulip.js'
import {
  type FakeGateway,
  type FakeSocketServer,
  startFakeGateway,
  startFakeSocketServer,
} from './fake-gateway.js'
import { startStandIn, type StandIn } from './stand-in.js'
import { createTestApp, type TestApp } from './test-app.js'

export const DISCORD = {
  bot: '1190000000000000900',
  role: '1190000000000000800',
  server: '1190000000000000001',
  channel: '1190000000000000101',
  thread: '1190000000000000150',
  sam: '1190000000000000201',
  alex: '1190000000000000202',
  orion: '1190000000000000250',
  message: '1190000000000000301',
}
export const STOAT = {
  own: '01JGPZZZW1A2B3C4D5E6F7G8HA',
  robin: '01JGPZZZZ1A2B3C4D5E6F7G8HJ',
  willow: '01JGPZZZX1A2B3C4D5E6F7G8HK',
  helper: '01JGPZZZV1A2B3C4D5E6F7G8HB',
  server: '01JGQ0Y0C2D3E4F5G6H7J8K9MA',
  channel: '01JGQ0Y0C2D3E4F5G6H7J8K9MB',
  direct: '01JGQ0Y1C2D3E4F5G6H7J8K9MN',
  message: '01MBG96030ABCDEFGHJKMNPQRS',
  answered: '01JGQ0Z6A1B2C3D4E5F6G7H8JK',
}

type Answers = Map<string, unknown>

export type FakeDiscord = {
  api: StandIn
  answers: Answers
  gateway: FakeGateway
  say(change?: Record<string, unknown>): void
}

export type FakeStoat = {
  api: StandIn
  answers: Answers
  events: FakeSocketServer
  ready: { users: unknown[]; servers: unknown[]; channels: unknown[] }
  say(change?: Record<string, unknown>): void
}

const defaults = { waits: { ...WAITS }, live: { ...LIVE }, stoat: { ...STOAT_LIMITS } }
const opened: { close(): Promise<void> }[] = []

afterEach(async () => {
  for (const { close } of opened.splice(0).toReversed()) {
    await close()
  }

  Object.assign(WAITS, defaults.waits)
  Object.assign(LIVE, defaults.live)
  Object.assign(STOAT_LIMITS, defaults.stoat)
})

export function closeAfterTest<T extends { close(): Promise<void> }>(context: T): T {
  opened.push(context)

  return context
}

export async function becomes(check: () => void | Promise<void>): Promise<void> {
  await vi.waitFor(check, { timeout: 4500, interval: 10 })
}

function startAnswering(answers: Answers): Promise<StandIn> {
  return startStandIn((app) => {
    app.use((request, response) => {
      const answer = answers.get(request.path) ?? 404

      if (typeof answer === 'number') {
        response.status(answer).json({})
      } else {
        response.json(answer)
      }
    })
  })
}

export async function startDiscord(): Promise<FakeDiscord> {
  const gateway = closeAfterTest(await startFakeGateway(DISCORD.bot))
  const answers: Answers = new Map<string, unknown>([
    ['/gateway/bot', { url: gateway.url }],
    ['/users/@me', { id: DISCORD.bot, username: 'mycelium-bot', global_name: 'Mycelium bot' }],
    ['/users/@me/guilds', [{ id: DISCORD.server, name: 'Garden club' }]],
    [`/guilds/${DISCORD.server}`, { id: DISCORD.server, name: 'Garden club' }],
    [`/guilds/${DISCORD.server}/roles`, [{ id: DISCORD.role, tags: { bot_id: DISCORD.bot } }]],
    [`/channels/${DISCORD.channel}`, { id: DISCORD.channel, name: 'planting', type: 0, parent_id: '1' }],
    [
      `/channels/${DISCORD.thread}`,
      { id: DISCORD.thread, name: 'beans', type: 11, parent_id: DISCORD.channel },
    ],
    [`/channels/${DISCORD.channel}/messages`, []],
    [`/channels/${DISCORD.thread}/messages`, []],
  ])
  const api = closeAfterTest(await startAnswering(answers))
  let sequence = 1

  return {
    api,
    answers,
    gateway,
    say(change = {}) {
      sequence += 1
      gateway.send({
        op: 0,
        t: 'MESSAGE_CREATE',
        s: sequence,
        d: {
          id: DISCORD.message,
          type: 0,
          channel_id: DISCORD.channel,
          guild_id: DISCORD.server,
          content: 'when do the beans go in?',
          timestamp: '2027-01-04T12:00:00.000Z',
          author: { id: DISCORD.sam, username: 'sam', global_name: 'Sam' },
          mentions: [{ id: DISCORD.bot }],
          mention_roles: [],
          attachments: [],
          ...change,
        },
      })
    },
  }
}

export async function startStoat(): Promise<FakeStoat> {
  const ready: FakeStoat['ready'] = {
    users: [
      { _id: STOAT.own, username: 'atlas', relationship: 'User' },
      { _id: STOAT.robin, username: 'robin', display_name: 'Robin' },
      { _id: STOAT.willow, username: 'willow' },
    ],
    servers: [{ _id: STOAT.server, name: 'Lab' }],
    channels: [
      { _id: STOAT.direct, channel_type: 'DirectMessage', recipients: [STOAT.own, STOAT.robin] },
      { _id: STOAT.channel, channel_type: 'TextChannel', server: STOAT.server, name: 'pumps' },
    ],
  }
  const events = closeAfterTest(
    await startFakeSocketServer(
      () => undefined,
      (socket, message) => {
        if (at(message, 'type') === 'Authenticate') {
          socket.send(JSON.stringify({ type: 'Authenticated' }))
          socket.send(JSON.stringify({ type: 'Ready', ...ready }))
        }
      },
    ),
  )
  const answers: Answers = new Map<string, unknown>([
    ['/', { ws: `${events.url}/` }],
    ['/users/@me', { _id: STOAT.own, username: 'atlas' }],
    [`/channels/${STOAT.direct}/messages`, { messages: [], users: [] }],
    [`/channels/${STOAT.channel}/messages`, { messages: [], users: [] }],
  ])
  const api = closeAfterTest(await startAnswering(answers))

  return {
    api,
    answers,
    events,
    ready,
    say: (change = {}) =>
      events.send({
        type: 'Message',
        _id: STOAT.message,
        channel: STOAT.direct,
        author: STOAT.robin,
        content: 'Is the pump on?',
        ...change,
      }),
  }
}

export async function startRouter(
  env: Record<string, string> = {},
  options: Parameters<typeof createTestApp>[1] = {},
): Promise<TestApp> {
  const test = await createTestApp(env, { services: [discord, stoat, zulip], ...options })
  let closing: Promise<void> | undefined
  const { close } = test

  return closeAfterTest(Object.assign(test, { close: () => (closing ??= close()) }))
}

export async function connectDiscord(test: TestApp, fake: FakeDiscord): Promise<string> {
  const created = await test.sam
    .post('/api/accounts', {
      kind: 'discord',
      name: 'Garden bot',
      address: fake.api.url,
      account: 'Sam',
      secret: 'invented-discord-token',
      settings: {},
    })
    .expect(201)

  await signedIn(test, created.body.id)

  return created.body.id
}

export async function connectStoat(test: TestApp, fake: FakeStoat): Promise<string> {
  const created = await test.sam
    .post('/api/accounts', {
      kind: 'stoat',
      name: 'Lab bot',
      address: fake.api.url,
      secret: 'invented-stoat-token',
      settings: { token_kind: 'bot' },
    })
    .expect(201)

  await signedIn(test, created.body.id)

  return created.body.id
}

export async function signedIn(test: TestApp, id: string): Promise<void> {
  await becomes(async () => {
    const row = await test.db
      .selectFrom('accounts')
      .select(['botName', 'mentionsError'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow()

    if (row.botName === null || row.mentionsError !== null) {
      throw new Error('The account has not signed in yet.')
    }
  })
}

export async function becomesStored(test: TestApp, count: number): Promise<void> {
  await becomes(async () => {
    const rows = await test.db.selectFrom('mentions').select('messageId').execute()

    if (rows.length !== count) {
      throw new Error(`${rows.length} mentions are stored, not ${count}.`)
    }
  })
}

export async function portOf(test: TestApp): Promise<number> {
  if (!test.server.listening) {
    test.server.listen(0, '127.0.0.1')
    await once(test.server, 'listening')
  }

  return (test.server.address() as AddressInfo).port
}

export type SentMention = Mention & { id: string; group: string; account: string }

export type Live = {
  socket: WebSocket
  closed: Promise<number>
  accept(id: string): void
  describe(change?: Partial<RuntimeState['runtime']>): void
  received(count: number): Promise<SentMention[]>
}

export type Opening = { path?: string; token?: string; options?: ClientOptions }

export const RUNTIME: RuntimeState['runtime'] = {
  network: '7d0c5b1e-3c43-4a7e-9a39-0b7a5f0e4d21',
  machines: ['atlas', 'orion'],
  groups: [
    { id: 'group-work', name: 'Work' },
    { id: 'group-seeds', name: 'Seeds' },
  ],
  mentions: true,
}

const runtimeTokens = new WeakMap<TestApp, { token: string; until: number }>()

export async function runtimeToken(test: TestApp): Promise<string> {
  const known = runtimeTokens.get(test)

  if (known && known.until > test.clock.now().getTime()) {
    return known.token
  }

  const { network, machines } = RUNTIME
  const { access_token: token } = await test.app
    .get(AppsService)
    .signIn(test.sam.ownerId, { name: 'Mycelium Runtime', network, machines })

  runtimeTokens.set(test, {
    token,
    until: test.clock.now().getTime() + ACCESS_TOKEN_SECONDS * 1000,
  })

  return token
}

export async function openLive(test: TestApp, opening: Opening = {}): Promise<Live | number> {
  const messages: SentMention[] = []
  const token = opening.token ?? (await runtimeToken(test))
  const socket = new WebSocket(`ws://127.0.0.1:${await portOf(test)}${opening.path ?? LIVE_RUNTIME_PATH}`, {
    ...opening.options,
    headers: { authorization: `Bearer ${token}` },
  })

  socket.on('message', (data) => messages.push(JSON.parse(data.toString()).mention))

  const closed = new Promise<number>((resolve) => socket.on('close', resolve))
  const status = await new Promise<number>((resolve, reject) => {
    socket.on('open', () => resolve(101))
    socket.on('unexpected-response', (_, response) => {
      resolve(response.statusCode ?? 0)
      response.destroy()
    })
    socket.on('error', reject)
  })

  if (status !== 101) {
    return status
  }

  return {
    socket,
    closed,
    accept: (id) => socket.send(JSON.stringify({ accepted: id })),
    describe: (change = {}) => socket.send(JSON.stringify({ runtime: { ...RUNTIME, ...change } })),
    async received(count) {
      await becomes(() => {
        if (messages.length < count) {
          throw new Error(`${messages.length} mentions arrived, not ${count}.`)
        }
      })

      return [...messages]
    },
  }
}

export async function connectLive(test: TestApp, opening?: Opening): Promise<Live> {
  const live = await openLive(test, opening)

  if (typeof live === 'number') {
    throw new Error(`The router answered with status ${live}.`)
  }

  live.describe()

  return live
}

export async function connectedRuntime(test: TestApp): Promise<string> {
  const live = await connectLive(test)
  let id = ''

  await becomes(async () => {
    const { body } = await test.sam.get('/api/apps').expect(200)

    id = body.find(
      (app: ConnectedApp) => app.takesMentions && app.groups?.length === RUNTIME.groups.length,
    ).id
  })
  live.socket.close()
  await live.closed

  return id
}

export async function addRule(
  test: TestApp,
  account: string,
  change: Partial<RuleEntry> & { appId: string },
): Promise<string> {
  const { body } = await test.sam
    .post(`/api/accounts/${account}/rules`, {
      server: { id: DISCORD.server, name: 'Garden club' },
      channels: null,
      people: null,
      groupId: 'group-work',
      ...change,
    })
    .expect(201)

  return body.id
}

export async function listeningToAnyone(
  test: TestApp,
  account: string,
  servers: string[] = [DISCORD.server],
): Promise<string> {
  const appId = await connectedRuntime(test)

  await addRule(test, account, { appId, server: null })

  for (const id of servers) {
    await addRule(test, account, { appId, server: { id, name: 'Garden club' } })
  }

  return account
}

import { connect } from 'node:net'

import { sql } from 'kysely'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { SealingService } from '../accounts/sealing.js'
import { AppsService } from '../apps/apps.service.js'
import {
  addRule,
  becomes,
  becomesStored,
  closeAfterTest,
  connectDiscord,
  connectedRuntime,
  connectLive,
  DISCORD,
  type FakeDiscord,
  openLive,
  portOf,
  RUNTIME,
  runtimeToken,
  startDiscord,
  startRouter,
  STOAT,
  startStoat,
  connectStoat,
} from '../testing/mentions.js'
import type { TestApp } from '../testing/test-app.js'
import { createTestDatabase } from '../testing/test-database.js'
import { ListenersService } from './listeners.service.js'
import { LIVE } from './mentions.gateway.js'

const messageId = (number: number) => String(1_190_000_000_000_001_000n + BigInt(number))
const timeOf = (number: number) => new Date(Date.UTC(2027, 0, 4, 11, 0, number)).toISOString()

function sayMany(fake: FakeDiscord, first: number, last: number): void {
  for (let number = first; number <= last; number += 1) {
    fake.say({ id: messageId(number), timestamp: timeOf(number) })
  }
}

async function start() {
  const fake = await startDiscord()
  const test = await startRouter()
  const account = await connectDiscord(test, fake)
  const appId = await connectedRuntime(test)

  await addRule(test, account, { appId })

  return { fake, test, account, appId, idOf: (number: number) => `${account}:${messageId(number)}` }
}

async function insertAccount(test: TestApp, id: string, kind: string, address: string, settings: object) {
  const sealing = test.app.get(SealingService)

  await test.db
    .insertInto('accounts')
    .values({
      id,
      ownerId: test.sam.ownerId,
      kind,
      name: kind,
      toolPrefix: kind,
      namedByService: false,
      address,
      account: null,
      settings: sealing.seal({ accountId: id, field: 'settings' }, JSON.stringify(settings)),
      secret: sealing.seal({ accountId: id, field: 'secret' }, 'invented-token'),
    })
    .execute()
  test.app.get(ListenersService).start(id)
}

describe('opening the live connection', () => {
  it('refuses a wrong token with 401', async () => {
    const test = await startRouter()

    expect(await openLive(test, { token: 'another-invented-token-0123456789abcdef' })).toBe(401)
  })

  it('refuses a connection of an app that was disconnected', async () => {
    const test = await startRouter()
    const token = await runtimeToken(test)
    const [app] = await test.app.get(AppsService).list(test.sam.ownerId)

    await test.sam.delete(`/api/apps/${app?.id ?? ''}`).expect(204)

    expect(await openLive(test, { token })).toBe(401)
  })

  it('refuses an ordinary MCP client, which has no mentions', async () => {
    const test = await startRouter()
    const { access_token: token } = await test.app
      .get(AppsService)
      .signIn(test.sam.ownerId, { name: 'Notebook', network: null, machines: [] })

    expect(await openLive(test, { token })).toBe(403)
  })

  it('answers 404 at any other address', async () => {
    expect(await openLive(await startRouter(), { path: '/api/live/other' })).toBe(404)
  })

  it('answers 404 to an address that is no address', async () => {
    const test = await startRouter()

    expect(await openLive(test, { path: '//' })).toBe(404)
    await request(test.server).get('/healthz').expect(200)
  })

  it('goes on when the other side leaves while it is being checked', async () => {
    const test = await startRouter()
    const token = await runtimeToken(test)
    const socket = connect(await portOf(test), '127.0.0.1')

    await new Promise<void>((resolve) =>
      socket.write(
        [
          'GET /api/live/runtime HTTP/1.1',
          'Host: router.test',
          'Connection: Upgrade',
          'Upgrade: websocket',
          'Sec-WebSocket-Version: 13',
          'Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==',
          `Authorization: Bearer ${token}`,
          '',
          '',
        ].join('\r\n'),
        () => resolve(),
      ),
    )
    socket.resetAndDestroy()

    await connectLive(test)
  })

  it('answers 503 while the router starts', async () => {
    const test = await startRouter({ SKIP_MIGRATIONS: 'true' })

    expect(await openLive(test, { token: 'an-invented-token' })).toBe(503)
  })
})

describe('delivering mentions', () => {
  it('sends a mention with the group of its rule', async () => {
    const { fake, test, account } = await start()
    const live = await connectLive(test)

    fake.answers.set(`/channels/${DISCORD.channel}/messages`, [
      {
        id: '1190000000000000300',
        timestamp: '2027-01-04T11:59:00.000Z',
        author: { id: DISCORD.alex, username: 'alex', global_name: 'Alex' },
        content: 'The frost is over.',
      },
    ])
    fake.say({ attachments: [{ filename: 'bed.jpg', url: 'https://cdn.example.com/bed.jpg' }] })

    expect(await live.received(1)).toEqual([
      {
        id: `${account}:${DISCORD.message}`,
        group: 'group-work',
        account,
        service: 'Discord',
        at: 1_799_064_000_000,
        message: DISCORD.message,
        server: { id: DISCORD.server, name: 'Garden club' },
        place: { id: DISCORD.channel, name: 'planting', parent: null },
        author: { id: DISCORD.sam, name: 'Sam', bot: false },
        text: 'when do the beans go in?',
        link: `https://discord.com/channels/${DISCORD.server}/${DISCORD.channel}/${DISCORD.message}`,
        reply_to: null,
        attachments: [{ name: 'bed.jpg', link: 'https://cdn.example.com/bed.jpg' }],
        context: [
          { author: { id: DISCORD.alex, name: 'Alex' }, text: 'The frost is over.', at: 1_799_063_940_000 },
        ],
      },
    ])
  })

  it('sends a direct message on Stoat to the group of its rule', async () => {
    const fake = await startStoat()
    const test = await startRouter()
    const account = await connectStoat(test, fake)

    await addRule(test, account, {
      appId: await connectedRuntime(test),
      server: null,
      people: [{ id: STOAT.robin, name: 'Robin', username: 'robin' }],
      groupId: 'group-seeds',
    })

    const live = await connectLive(test)

    fake.say()
    expect((await live.received(1))[0]).toMatchObject({
      group: 'group-seeds',
      server: null,
      service: 'Stoat',
    })
  })

  it('keeps nothing that no rule matches, but shows when it came', async () => {
    const { fake, test, account, idOf } = await start()

    fake.say({
      id: messageId(1),
      timestamp: timeOf(1),
      author: { id: DISCORD.orion, username: 'orion', bot: true },
    })
    sayMany(fake, 2, 2)
    await becomesStored(test, 1)
    expect((await (await connectLive(test)).received(1)).map(({ id }) => id)).toEqual([idOf(2)])

    const { body } = await test.sam.get(`/api/accounts/${account}`).expect(200)

    expect(body.mentions.lastAt).toBe(timeOf(2))
  })

  it('sends nothing on a connection before the Runtime has described itself there', async () => {
    const { fake, test, idOf } = await start()
    const described = await connectLive(test)

    sayMany(fake, 1, 1)
    await described.received(1)

    const newer = await openLive(test)

    if (typeof newer === 'number') {
      throw new Error('The router refused the connection.')
    }

    sayMany(fake, 2, 2)
    await described.received(2)
    expect(await newer.received(0)).toEqual([])
    newer.describe({ machines: ['willow'] })
    expect((await newer.received(2)).map(({ id }) => id)).toEqual([idOf(1), idOf(2)])

    const { body } = await test.sam.get('/api/apps').expect(200)

    expect(body[0].machines).toEqual(['willow'])
  })

  it.each([
    ['mentions are turned off', { mentions: false }, 'mentions_off'],
    ['the group is deleted', { groups: [{ id: 'group-seeds', name: 'Seeds' }] }, 'group_deleted'],
  ])('deletes what waits and keeps nothing new while %s', async (_, change, problem) => {
    const { fake, test, account, idOf } = await start()
    const live = await connectLive(test)
    const problemShown = async () => {
      const { body } = await test.sam.get(`/api/accounts/${account}/rules`).expect(200)

      return body[0].problem
    }

    sayMany(fake, 1, 1)
    await live.received(1)
    live.describe(change)
    await becomes(async () => expect(await problemShown()).toBe(problem))
    sayMany(fake, 2, 2)
    await becomes(async () => {
      const { body } = await test.sam.get(`/api/accounts/${account}`).expect(200)

      expect(body.mentions.lastAt).toBe(timeOf(2))
    })
    live.describe()
    await becomes(async () => expect(await problemShown()).toBeNull())
    sayMany(fake, 3, 3)
    expect((await live.received(2)).map(({ id }) => id)).toEqual([idOf(1), idOf(3)])
    expect((await (await connectLive(test)).received(1)).map(({ id }) => id)).toEqual([idOf(3)])
  })

  it('closes with 4401 when the app is disconnected, and the rule stops', async () => {
    const { test, account, appId } = await start()
    const live = await connectLive(test)

    await test.sam.delete(`/api/apps/${appId}`).expect(204)
    expect(await live.closed).toBe(4401)

    const { body } = await test.sam.get(`/api/accounts/${account}/rules`).expect(200)

    expect(body[0].problem).toBe('app_disconnected')
  })

  it('sends nothing to the Runtime of somebody else', async () => {
    const { fake, test, account, idOf } = await start()
    const alex = await test.person('Alex')
    const { access_token: token } = await test.app
      .get(AppsService)
      .signIn(alex.ownerId, { name: 'Mycelium Runtime', network: RUNTIME.network, machines: ['willow'] })
    const live = await connectLive(test)
    const other = await openLive(test, { token })

    if (typeof other === 'number') {
      throw new Error('The router refused the connection.')
    }

    other.describe()
    sayMany(fake, 1, 1)
    await live.received(1)
    other.accept(idOf(1))
    other.socket.close()
    await other.closed
    expect(await other.received(0)).toEqual([])
    expect((await (await connectLive(test)).received(1)).map(({ account: id }) => id)).toEqual([account])
  })

  it('sends what was not accepted again on a new connection, oldest first', async () => {
    const { fake, test, idOf } = await start()

    sayMany(fake, 2, 3)
    sayMany(fake, 1, 1)
    await becomesStored(test, 3)

    const first = await connectLive(test)

    await first.received(3)
    first.socket.close()
    await first.closed

    const again = await (await connectLive(test)).received(3)

    expect(again.map(({ id }) => id)).toEqual([idOf(1), idOf(2), idOf(3)])
  })

  it('never sends an accepted mention again, also when Discord repeats it', async () => {
    const { fake, test, idOf } = await start()
    const first = await connectLive(test)

    sayMany(fake, 1, 1)
    await first.received(1)
    first.accept(idOf(1))
    await becomes(async () => {
      const row = await test.db.selectFrom('mentions').select('contents').executeTakeFirstOrThrow()

      expect(row.contents).toBeNull()
    })
    sayMany(fake, 1, 2)
    expect((await first.received(2)).map(({ id }) => id)).toEqual([idOf(1), idOf(2)])
    expect((await (await connectLive(test)).received(1)).map(({ id }) => id)).toEqual([idOf(2)])
  })

  it('sends only what was not accepted after a restart', async () => {
    const database = await createTestDatabase()

    closeAfterTest({ close: () => database.drop() })

    const fake = await startDiscord()
    const before = await startRouter({}, { database })
    const account = await connectDiscord(before, fake)

    await addRule(before, account, { appId: await connectedRuntime(before) })

    const first = await connectLive(before)

    sayMany(fake, 1, 2)
    await first.received(2)
    first.accept(`${account}:${messageId(1)}`)
    await becomes(async () => {
      const accepted = await before.db
        .selectFrom('mentions')
        .where('contents', 'is', null)
        .selectAll()
        .execute()

      expect(accepted).toHaveLength(1)
    })

    const token = await runtimeToken(before)

    await before.close()

    const after = await connectLive(await startRouter({}, { database }), { token })

    expect((await after.received(1)).map(({ message }) => message)).toEqual([messageId(2)])
  })

  it('sends only to the newest connection, and to the other when that closes', async () => {
    const { fake, test, idOf } = await start()
    const first = await connectLive(test)
    const second = await connectLive(test)

    sayMany(fake, 1, 1)
    await second.received(1)
    second.accept(idOf(1))
    await becomes(async () => {
      const row = await test.db.selectFrom('mentions').select('contents').executeTakeFirstOrThrow()

      expect(row.contents).toBeNull()
    })
    second.socket.close()
    await second.closed
    sayMany(fake, 2, 2)
    expect((await first.received(1)).map(({ id }) => id)).toEqual([idOf(2)])
  })

  it('has at most 100 waiting for an answer', async () => {
    const { fake, test, idOf } = await start()

    sayMany(fake, 1, 101)
    await becomesStored(test, 101)

    const live = await connectLive(test)

    expect(await live.received(100)).toHaveLength(100)
    live.accept(idOf(50))
    expect((await live.received(101)).at(-1)?.id).toBe(idOf(101))
  })

  it('counts an answer that arrives on an older connection', async () => {
    const { fake, test, idOf } = await start()

    sayMany(fake, 1, 101)
    await becomesStored(test, 101)

    const older = await connectLive(test)

    await older.received(100)

    const newer = await connectLive(test)

    await newer.received(100)
    older.accept(idOf(1))
    expect((await newer.received(101)).at(-1)?.id).toBe(idOf(101))
  })

  it('counts an answer for an account that was turned off meanwhile', async () => {
    const { fake, test, account, idOf } = await start()
    const live = await connectLive(test)

    sayMany(fake, 1, 100)
    await live.received(100)
    await test.sam.patch(`/api/accounts/${account}`, { enabled: false }).expect(200)
    await test.sam.patch(`/api/accounts/${account}`, { enabled: true }).expect(200)
    live.accept(idOf(1))
    await becomes(() => expect(fake.gateway.received).toHaveLength(2))
    sayMany(fake, 101, 101)
    expect((await live.received(101)).at(-1)?.id).toBe(idOf(101))
  })

  it('leaves out the oldest messages before a mention that would be over 1 MiB', async () => {
    const { fake, test } = await start()
    const history = Array.from({ length: 10 }, (_, number) => ({
      id: messageId(20 - number),
      timestamp: timeOf(20 - number),
      author: { id: DISCORD.alex, username: 'alex' },
      content: `${20 - number}${'é'.repeat(100_000)}`,
    }))
    const live = await connectLive(test)

    fake.answers.set(`/channels/${DISCORD.channel}/messages`, history)
    fake.say()

    const [mention] = await live.received(1)

    expect(Buffer.byteLength(JSON.stringify(mention))).toBeLessThanOrEqual(1024 * 1024)
    expect(mention?.text).toBe('when do the beans go in?')
    expect(mention?.context.map(({ text }) => text.slice(0, 2))).toEqual(['16', '17', '18', '19', '20'])
  })

  it('shortens a mention that is over 1 MiB on its own', async () => {
    const { fake, test, account } = await start()
    const live = await connectLive(test)

    fake.say({
      content: `beans ${'🌱'.repeat(400_000)}`,
      attachments: Array.from({ length: 2000 }, (_, number) => ({
        filename: `${number}.jpg`,
        url: `https://cdn.example.com/${'a'.repeat(900)}`,
      })),
    })

    const [mention] = await live.received(1)

    expect(Buffer.byteLength(JSON.stringify(mention))).toBeLessThanOrEqual(1024 * 1024)
    expect(mention?.id).toBe(`${account}:${DISCORD.message}`)
    expect(mention?.text).toMatch(/^beans 🌱/)
    expect(mention?.attachments).toHaveLength(100)
  })

  it('ignores an answer it does not know', async () => {
    const { fake, test, idOf } = await start()
    const live = await connectLive(test)

    live.accept('nobody:nothing')
    live.accept(idOf(9))
    sayMany(fake, 1, 1)
    expect(await live.received(1)).toHaveLength(1)
  })

  it.each([
    'not json',
    '{}',
    '{"accepted":1}',
    '{"runtime":{}}',
    JSON.stringify({ runtime: { ...RUNTIME, network: 'another-network' } }),
  ])('closes with 1008 after %s', async (text) => {
    const live = await connectLive(await startRouter())

    live.socket.send(text)
    expect(await live.closed).toBe(1008)
  })

  it('closes with 1011 when an answer cannot be saved', async () => {
    const { test, idOf } = await start()
    const live = await connectLive(test)

    await sql`alter table mentions rename to moved`.execute(test.db)
    live.accept(idOf(1))
    expect(await live.closed).toBe(1011)
  })

  it('never sends a mention older than 7 days, and deletes it', async () => {
    const { fake, test, idOf } = await start()

    sayMany(fake, 1, 1)
    await becomesStored(test, 1)
    test.clock.advance(7 * 86_400)
    fake.say({ id: messageId(2), timestamp: test.clock.now().toISOString() })
    await becomesStored(test, 2)
    expect((await (await connectLive(test)).received(1)).map(({ id }) => id)).toEqual([idOf(2)])
    await becomesStored(test, 1)
  })

  it('drops a connection that has gone silent and sends to the other', async () => {
    Object.assign(LIVE, { pingMs: 20, lostMs: 400 })

    const { fake, test } = await start()
    const answering = await connectLive(test)
    const silent = await connectLive(test, { options: { autoPong: false } })

    expect(await silent.closed).toBe(1006)
    sayMany(fake, 1, 1)
    expect(await answering.received(1)).toHaveLength(1)
  })

  it('closes with 1001 when the router stops', async () => {
    const { test } = await start()
    const live = await connectLive(test)

    await test.close()
    expect(await live.closed).toBe(1001)
  })

  it('stops even when the other side does not close', async () => {
    LIVE.closeMs = 20

    const { test } = await start()
    const live = await connectLive(test)

    live.socket.pause()
    await test.close()
    live.socket.resume()
    await live.closed
  })
})

it('has no servers for an account of another service', async () => {
  const test = await startRouter()
  const id = '3d1a7c52-90be-4c1f-8f43-6b2e5d0c7a19'

  await insertAccount(test, id, 'zulip', 'https://chat.example.com', {})

  const { status, body } = await test.sam.get(`/api/accounts/${id}/servers`)

  expect([status, body.code]).toEqual([400, 'mentions_unsupported'])
})

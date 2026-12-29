import { readFileSync } from 'node:fs'
import { connect } from 'node:net'

import { sql } from 'kysely'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { SealingService } from '../accounts/sealing.js'
import { listAt, textAt } from '../common/values.js'
import {
  becomes,
  becomesStored,
  closeAfterTest,
  connectDiscord,
  connectLive,
  DISCORD,
  type FakeDiscord,
  openLive,
  portOf,
  startDiscord,
  startRouter,
  startStoat,
  STOAT,
} from '../testing/mentions.js'
import { NETWORK, signAccountsCall } from '../testing/signing.js'
import type { TestApp } from '../testing/test-app.js'
import { createTestDatabase } from '../testing/test-database.js'
import { ListenersService } from './listeners.service.js'
import { LIVE } from './mentions.gateway.js'

type Vectors = {
  openings: { name: string; token: string; accepted: boolean }[]
  conversation: { connection: number; from: string; message: Record<string, unknown> }[]
}

const vectors: Vectors = JSON.parse(
  readFileSync(new URL('../../../../docs/mentions-vectors.json', import.meta.url), 'utf8'),
)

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

  return { fake, test, account, idOf: (number: number) => `${account}:${messageId(number)}` }
}

async function insertAccount(test: TestApp, id: string, kind: string, address: string, settings: object) {
  const sealing = test.app.get(SealingService)

  await test.db
    .insertInto('accounts')
    .values({
      id,
      network: NETWORK,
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
  it.each(vectors.openings)('answers $name as the test vectors say', async ({ token, accepted }) => {
    const test = await startRouter({ ORIGIN: 'https://router.example.com' })
    const answer = await openLive(test, { signature: token })

    expect(answer).toEqual(accepted ? expect.objectContaining({ socket: expect.anything() }) : 403)
  })

  it('refuses a wrong token with 401', async () => {
    const test = await startRouter()

    expect(await openLive(test, { token: 'another-invented-token-0123456789abcdef' })).toBe(401)
  })

  it('refuses the same signed request a second time', async () => {
    const test = await startRouter()
    const signature = signAccountsCall({ tool: 'GET /api/live/mentions', args: {}, now: test.clock.now() })

    await openLive(test, { signature })

    expect(await openLive(test, { signature })).toBe(403)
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
    const signature = signAccountsCall({ tool: 'GET /api/live/mentions', args: {}, now: test.clock.now() })
    const socket = connect(await portOf(test), '127.0.0.1')

    await new Promise<void>((resolve) =>
      socket.write(
        [
          'GET /api/live/mentions HTTP/1.1',
          'Host: router.test',
          'Connection: Upgrade',
          'Upgrade: websocket',
          'Sec-WebSocket-Version: 13',
          'Sec-WebSocket-Key: AAAAAAAAAAAAAAAAAAAAAA==',
          `Mycelium-Call: ${signature}`,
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

    expect(await openLive(test)).toBe(503)
  })
})

describe('delivering mentions', () => {
  it('has the conversation of the test vectors', async () => {
    const fake = await startDiscord()
    const fakeStoat = await startStoat()
    const test = await startRouter()
    const [beans, pump, , , , watered] = vectors.conversation.map(({ message }) => message)
    const [discordId, stoatId] = [String(beans?.['account']), String(pump?.['account'])]
    const pumpNow = { ...pump, id: `${stoatId}:${STOAT.message}`, message: STOAT.message }

    fake.answers.set(`/channels/${DISCORD.channel}/messages`, [
      {
        id: '1190000000000000300',
        timestamp: '2027-01-04T11:59:00.000Z',
        author: { id: DISCORD.alex, username: 'alex', global_name: 'Alex' },
        content: 'The frost is over.',
      },
    ])
    fakeStoat.answers.set(`/channels/${STOAT.direct}/messages/${STOAT.answered}`, {
      _id: STOAT.answered,
      author: STOAT.willow,
      content: 'The pump is off.',
    })
    await insertAccount(test, discordId, 'discord', fake.api.url, {})
    await insertAccount(test, stoatId, 'stoat', fakeStoat.api.url, { token_kind: 'bot' })
    await becomes(async () => {
      const { body } = await test.runtime.get('/api/accounts').expect(200)

      expect(listAt(body).map((account) => textAt(account, 'signedInAs'))).toEqual(
        expect.arrayContaining(['Mycelium bot', 'atlas']),
      )
    })

    const first = await connectLive(test)

    fake.say({
      content: `<@${DISCORD.bot}> when do the beans go in?`,
      attachments: [{ filename: 'bed.jpg', url: 'https://cdn.example.com/bed.jpg' }],
    })
    expect(await first.received(1)).toEqual([beans])
    fakeStoat.say({ replies: [STOAT.answered] })
    expect((await first.received(2))[1]).toEqual(pumpNow)
    first.accept(pumpNow.id)
    await becomes(async () => {
      const waiting = await test.db
        .selectFrom('mentions')
        .where('contents', 'is not', null)
        .selectAll()
        .execute()

      expect(waiting).toHaveLength(1)
    })

    const second = await connectLive(test)

    expect(await second.received(1)).toEqual([beans])
    second.accept(String(beans?.['id']))
    fake.say({
      id: '1190000000000000302',
      channel_id: DISCORD.thread,
      content: `<@${DISCORD.bot}> watered.`,
      timestamp: '2027-01-04T12:02:00.000Z',
      author: { id: DISCORD.orion, username: 'orion', bot: true },
    })
    expect((await second.received(2))[1]).toEqual(watered)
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
    await before.close()

    const after = await connectLive(await startRouter({}, { database }))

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
    await test.runtime.patch(`/api/accounts/${account}`, { enabled: false }).expect(200)
    await test.runtime.patch(`/api/accounts/${account}`, { enabled: true }).expect(200)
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

  it.each(['not json', '{}', '{"accepted":1}'])('closes with 1008 after %s', async (text) => {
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
    const silent = await connectLive(test, { autoPong: false })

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

  const { status, body } = await test.runtime.get(`/api/accounts/${id}/servers`)

  expect([status, body.code]).toEqual([400, 'mentions_unsupported'])
})

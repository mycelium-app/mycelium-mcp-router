import type { LoggerService } from '@nestjs/common'
import { sql } from 'kysely'
import pg from 'pg'
import { describe, expect, it } from 'vitest'

import {
  becomes,
  becomesStored,
  closeAfterTest,
  connectDiscord,
  connectLive,
  connectStoat,
  listeningToAnyone,
  signedIn,
  startDiscord,
  startRouter,
  startStoat,
  STOAT,
} from '../testing/mentions.js'
import type { TestApp } from '../testing/test-app.js'
import { ADMIN_URL, createTestDatabase } from '../testing/test-database.js'
import { WAITS } from './listeners.service.js'

const TEN_MINUTES = 600_000

const services = [
  {
    kind: 'discord',
    bind: async (test: TestApp) => {
      const fake = await startDiscord()

      return {
        say: fake.say,
        events: fake.gateway,
        id: await listeningToAnyone(test, await connectDiscord(test, fake)),
      }
    },
  },
  {
    kind: 'stoat',
    bind: async (test: TestApp) => {
      const fake = await startStoat()

      return {
        say: fake.say,
        events: fake.events,
        id: await listeningToAnyone(test, await connectStoat(test, fake)),
      }
    },
  },
]

describe.each(services)('listening for $kind', ({ bind }) => {
  it('shows who signed in and when the last mention came', async () => {
    const test = await startRouter()
    const { say, id } = await bind(test)

    say()
    await becomesStored(test, 1)

    const { body } = await test.sam.get(`/api/accounts/${id}`).expect(200)

    expect(body.signedInAs).toMatch(/^(Mycelium bot|atlas)$/)
    expect(body.mentions).toEqual({ lastAt: expect.stringMatching(/^2027-01-04T12:0/), error: null })
  })

  it('stops and deletes the mentions when the account is turned off', async () => {
    const test = await startRouter()
    const { say, events, id } = await bind(test)

    say()
    await becomesStored(test, 1)
    await test.sam.patch(`/api/accounts/${id}`, { enabled: false }).expect(200)
    await becomesStored(test, 0)
    await becomes(() => expect(events.connected()).toBe(0))
  })

  it('listens again when the account is turned on', async () => {
    const test = await startRouter()
    const { say, id } = await bind(test)

    await test.sam.patch(`/api/accounts/${id}`, { enabled: false }).expect(200)
    await test.sam.patch(`/api/accounts/${id}`, { enabled: true }).expect(200)
    await signedIn(test, id)
    say()
    await becomesStored(test, 1)
  })

  it('stops when the account is deleted', async () => {
    const test = await startRouter()
    const { events, id } = await bind(test)

    await test.sam.delete(`/api/accounts/${id}`).expect(204)
    await becomes(() => expect(events.connected()).toBe(0))
  })

  it('deletes the mentions and signs in again after a new login', async () => {
    const test = await startRouter()
    const { say, events, id } = await bind(test)

    say()
    await becomesStored(test, 1)
    await test.sam.patch(`/api/accounts/${id}`, { secret: 'another-invented-token' }).expect(200)
    await becomesStored(test, 0)
    await signedIn(test, id)
    await becomes(() => expect(events.connected()).toBe(1))
    expect(JSON.stringify(events.received.at(-1))).toContain('another-invented-token')
  })

  it('keeps its connection when the account is renamed', async () => {
    const test = await startRouter()
    const { say, events, id } = await bind(test)

    await test.sam.patch(`/api/accounts/${id}`, { name: 'Orchard' }).expect(200)
    say()
    await becomesStored(test, 1)
    expect(events.opened()).toBe(1)
  })

  it('connects again after every connection that ends', async () => {
    WAITS.firstMs = 10
    WAITS.longestMs = TEN_MINUTES

    const test = await startRouter()
    const { say, events } = await bind(test)

    for (let time = 1; time <= 12; time += 1) {
      const id = `${STOAT.message.slice(0, -2)}${time + 10}`

      await becomes(() => expect(events.received).toHaveLength(time))
      say({ id, _id: id })
      await becomesStored(test, time)
      events.closeWith(1001)
    }
  })

  it('stores nothing readable in the database', async () => {
    const test = await startRouter()
    const { say } = await bind(test)

    say()
    await becomesStored(test, 1)

    const mentions = await sql`select * from mentions`.execute(test.db)
    const accounts = await sql`select mentions_state from accounts`.execute(test.db)
    const stored = JSON.stringify([mentions.rows, accounts.rows])

    expect(stored).not.toMatch(/beans|pump|Sam|Robin|Garden|planting|gateway-session/)
  })
})

describe('listening', () => {
  it('starts when the database becomes ready after the router', async () => {
    const database = await createTestDatabase()
    const name = new URL(database.url).pathname.slice(1)
    const admin = new pg.Client({ connectionString: ADMIN_URL })

    closeAfterTest({ close: () => database.drop() })
    await admin.connect()
    closeAfterTest({ close: () => admin.end() })

    const fake = await startDiscord()
    const before = await startRouter({}, { database })

    await connectDiscord(before, fake)
    await before.close()
    await admin.query(`alter database ${name} rename to ${name}_away`)
    await startRouter({}, { database })
    expect(fake.gateway.connected()).toBe(0)
    await admin.query(`alter database ${name}_away rename to ${name}`)
    await becomes(() => expect(fake.gateway.connected()).toBe(1))
  })

  it('never moves the time of the last mention back', async () => {
    const fake = await startDiscord()
    const test = await startRouter()
    const id = await listeningToAnyone(test, await connectDiscord(test, fake))

    fake.say()
    fake.say({ id: '1190000000000000299', timestamp: '2027-01-04T10:00:00.000Z' })
    await becomesStored(test, 2)

    const { body } = await test.sam.get(`/api/accounts/${id}`).expect(200)

    expect(body.mentions.lastAt).toBe('2027-01-04T12:00:00.000Z')
  })

  it('deletes mentions after 7 days when nothing else happens', async () => {
    WAITS.expiryMs = 20

    const fake = await startDiscord()
    const test = await startRouter()

    await listeningToAnyone(test, await connectDiscord(test, fake))
    fake.say()
    await becomesStored(test, 1)
    test.clock.advance(7 * 86_400 + 1)
    await becomesStored(test, 0)
  })

  it('tries again soon when the service was out of reach for a moment', async () => {
    WAITS.firstMs = 10
    WAITS.longestMs = 100
    WAITS.refusedMs = TEN_MINUTES

    const fake = await startDiscord()
    const test = await startRouter()
    const id = await listeningToAnyone(test, await connectDiscord(test, fake))

    fake.answers.set('/gateway/bot', 503)
    fake.gateway.behaviour.resumes = false
    fake.gateway.closeWith(1001)
    await becomes(async () => {
      const { body } = await test.sam.get(`/api/accounts/${id}`)

      expect(body.mentions.error).toBe('Discord answered with status 503. Try again in a moment.')
    })
    fake.answers.set('/gateway/bot', { url: fake.gateway.url })
    await signedIn(test, id)
  })

  it('never logs what a message says', async () => {
    WAITS.firstMs = 10

    const lines: string[] = []
    const log = (...values: unknown[]) => void lines.push(values.map(String).join(' '))
    const logger: LoggerService = { log, warn: log, error: log, debug: log, verbose: log, fatal: log }
    const fake = await startDiscord()
    const test = await startRouter({}, { logger })

    await listeningToAnyone(test, await connectDiscord(test, fake))

    const live = await connectLive(test)

    fake.say()
    await live.received(1)
    fake.gateway.closeWith(1001)
    await becomes(() => expect(fake.gateway.opened()).toBe(2))
    expect(lines.join('\n')).toContain('lost its connection')
    expect(lines.join('\n')).not.toMatch(/beans|Sam|Garden|planting|invented|gateway-session/)
  })
})

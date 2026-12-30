import { sql } from 'kysely'
import { describe, expect, it } from 'vitest'

import { at, listAt } from '../../common/values.js'
import { WAITS } from '../../mentions/listeners.service.js'
import {
  becomes,
  becomesStored,
  closeAfterTest,
  connectDiscord,
  connectLive,
  DISCORD,
  type FakeDiscord,
  listeningToAnyone,
  signedIn,
  startDiscord,
  startRouter,
} from '../../testing/mentions.js'
import { createTestDatabase } from '../../testing/test-database.js'

const TEN_MINUTES = 600_000
const INTENT_REFUSED =
  'Discord does not let this bot read messages. Turn on Message Content Intent on the Bot page of your application in the Discord Developer Portal.'
const TOKEN_REFUSED =
  'Discord did not accept this bot token. Copy it again from the Bot page of your application in the Discord Developer Portal, then try again.'

const resumed = (fake: FakeDiscord) => fake.gateway.received.filter((message) => at(message, 'op') === 6)
const identified = (fake: FakeDiscord) => fake.gateway.received.filter((message) => at(message, 'op') === 2)

async function start() {
  const fake = await startDiscord()
  const test = await startRouter()
  const account = await listeningToAnyone(test, await connectDiscord(test, fake))

  return { fake, test, account }
}

async function mentionsFrom(prepare: (fake: FakeDiscord) => void, count: number) {
  const { fake, test } = await start()
  const live = await connectLive(test)

  prepare(fake)

  return live.received(count)
}

async function mentionOf(change: Record<string, unknown>, prepare: (fake: FakeDiscord) => void = () => {}) {
  const [mention] = await mentionsFrom((fake) => {
    prepare(fake)
    fake.say(change)
  }, 1)

  return mention
}

describe('a Discord mention', () => {
  it('is a message that names the bot', async () => {
    expect(await mentionOf({})).toMatchObject({
      service: 'Discord',
      server: { id: DISCORD.server, name: 'Garden club' },
      place: { id: DISCORD.channel, name: 'planting', parent: null },
      author: { id: DISCORD.sam, name: 'Sam', bot: false },
    })
  })

  it('is a message that names the role of the bot', async () => {
    const mention = await mentionOf({ mentions: [], mention_roles: ['1', DISCORD.role] })

    expect(mention?.message).toBe(DISCORD.message)
  })

  it('is a direct message', async () => {
    expect(await mentionOf({ guild_id: undefined, mentions: [] })).toMatchObject({
      server: null,
      place: { id: DISCORD.channel, name: null, parent: null },
      link: `https://discord.com/channels/@me/${DISCORD.channel}/${DISCORD.message}`,
    })
  })

  it.each([
    ['a message without a mention', { mentions: [{ id: DISCORD.alex }] }],
    ['a message that names another role', { mentions: [], mention_roles: ['1190000000000000801'] }],
    ['a message of the bot itself', { author: { id: DISCORD.bot, username: 'mycelium-bot', bot: true } }],
    ['a message of another bot', { author: { id: DISCORD.orion, username: 'orion', bot: true } }],
    [
      'a message of a webhook',
      { author: { id: '1190000000000000260', username: 'Weather' }, webhook_id: '1190000000000000260' },
    ],
  ])('is not %s', async (_, change) => {
    const [first] = await mentionsFrom((fake) => {
      fake.say(change)
      fake.say({ id: '1190000000000000399' })
    }, 1)

    expect(first?.message).toBe('1190000000000000399')
  })

  it('names the channel of a thread', async () => {
    expect((await mentionOf({ channel_id: DISCORD.thread }))?.place).toEqual({
      id: DISCORD.thread,
      name: 'beans',
      parent: { id: DISCORD.channel, name: 'planting' },
    })
  })

  it('shows the name the author has on the server', async () => {
    expect((await mentionOf({ member: { nick: 'Sam of the shed' } }))?.author.name).toBe('Sam of the shed')
  })

  it('holds the message it answers', async () => {
    const answered = {
      id: '1190000000000000300',
      author: { id: DISCORD.alex, username: 'alex', global_name: 'Alex' },
      content: 'The frost is over.',
    }

    expect((await mentionOf({ type: 19, referenced_message: answered }))?.reply_to).toEqual({
      message: answered.id,
      author: { id: DISCORD.alex, name: 'Alex' },
      text: 'The frost is over.',
    })
  })

  it('names a deleted message it answers', async () => {
    const change = {
      type: 19,
      referenced_message: null,
      message_reference: { message_id: '1190000000000000300' },
    }

    expect((await mentionOf(change))?.reply_to).toEqual({
      message: '1190000000000000300',
      author: null,
      text: null,
    })
  })

  it('arrives when its channel, server and history cannot be read', async () => {
    const mention = await mentionOf({}, ({ answers }) => {
      answers.set(`/channels/${DISCORD.channel}`, 403)
      answers.set(`/guilds/${DISCORD.server}`, 403)
      answers.set(`/channels/${DISCORD.channel}/messages`, 403)
    })

    expect(mention).toMatchObject({
      server: { id: DISCORD.server, name: DISCORD.server },
      place: { id: DISCORD.channel, name: null, parent: null },
      context: [],
    })
  })

  it('arrives when the roles cannot be read', async () => {
    const mention = await mentionOf({ mention_roles: [DISCORD.role] }, ({ answers }) =>
      answers.set(`/guilds/${DISCORD.server}/roles`, 403),
    )

    expect(mention?.message).toBe(DISCORD.message)
  })
})

describe('the Discord gateway', () => {
  it('asks for messages, direct messages and their contents', async () => {
    const { fake } = await start()

    expect(at(identified(fake)[0], 'd', 'intents')).toBe((1 << 9) | (1 << 12) | (1 << 15))
  })

  it('is resumed after the last event when the router restarts', async () => {
    const database = await createTestDatabase()

    closeAfterTest({ close: () => database.drop() })

    const fake = await startDiscord()
    const before = await startRouter({}, { database })

    await listeningToAnyone(before, await connectDiscord(before, fake))
    fake.say()
    await becomesStored(before, 1)
    fake.say({ id: '1190000000000000302', mentions: [] })
    fake.say({ id: '1190000000000000303' })
    await becomesStored(before, 2)
    await before.close()
    await startRouter({}, { database })
    await becomes(() => expect(resumed(fake)).toHaveLength(1))
    expect(resumed(fake)[0]).toMatchObject({ d: { session_id: 'gateway-session-1', seq: 4 } })
  })

  it('is resumed when Discord asks for it', async () => {
    WAITS.firstMs = 10

    const { fake } = await start()

    fake.gateway.send({ op: 7 })
    await becomes(() => expect(resumed(fake)).toHaveLength(1))
  })

  it('starts a new session when the old one was dropped, and saves that', async () => {
    WAITS.firstMs = 10

    const { fake, test } = await start()

    fake.gateway.behaviour.resumes = false
    fake.gateway.closeWith(1001)
    await becomes(() => expect(identified(fake)).toHaveLength(2))
    fake.say()
    await becomesStored(test, 1)
    expect(resumed(fake)).toHaveLength(1)
  })

  it('repeats a mention that could not be stored', async () => {
    WAITS.firstMs = 10

    const { fake, test } = await start()

    await sql`alter table mentions rename to moved`.execute(test.db)
    fake.say()
    await becomes(() => expect(resumed(fake).length).toBeGreaterThan(0))
    expect(at(resumed(fake)[0], 'd', 'seq')).toBe(1)
  })

  it('is opened again when it stops answering heartbeats', async () => {
    WAITS.firstMs = 10

    const fake = await startDiscord()

    Object.assign(fake.gateway.behaviour, { heartbeatMs: 30, answersHeartbeats: false })
    await connectDiscord(await startRouter(), fake)
    await becomes(() => expect(fake.gateway.opened()).toBeGreaterThan(1))
  })

  it('stays open while it answers heartbeats', async () => {
    const fake = await startDiscord()

    fake.gateway.behaviour.heartbeatMs = 10
    await connectDiscord(await startRouter(), fake)
    await becomes(() =>
      expect(fake.gateway.received.filter((message) => at(message, 'op') === 1).length).toBeGreaterThan(5),
    )
    expect(fake.gateway.opened()).toBe(1)
  })

  it.each([
    [4014, INTENT_REFUSED],
    [4004, TOKEN_REFUSED],
  ])('shows what to do after code %i, waits longer, and clears it later', async (code, text) => {
    WAITS.firstMs = TEN_MINUTES
    WAITS.refusedMs = 500

    const { fake, test, account } = await start()

    fake.gateway.closeWith(code)
    await becomes(async () => {
      const { body } = await test.sam.get(`/api/accounts/${account}`)

      expect(body.mentions.error).toBe(text)
    })
    await signedIn(test, account)
  })

  it('shows what to do when the token is refused', async () => {
    WAITS.firstMs = 10
    WAITS.refusedMs = 500

    const { fake, test, account } = await start()

    fake.answers.set('/gateway/bot', 401)
    fake.gateway.behaviour.resumes = false
    fake.gateway.closeWith(1001)
    await becomes(async () => {
      const { body } = await test.sam.get(`/api/accounts/${account}`)

      expect(body).toMatchObject({ status: 'login_refused', mentions: { error: TOKEN_REFUSED } })
    })
    fake.answers.set('/gateway/bot', { url: fake.gateway.url })
    await signedIn(test, account)
    await becomes(async () =>
      expect((await test.sam.get(`/api/accounts/${account}`)).body.status).toBe('connected'),
    )
  })
})

describe('the servers, channels and people of a Discord account', () => {
  const search = `/guilds/${DISCORD.server}/members/search`
  const member = (id: string, username: string, more: object = {}) => ({ user: { id, username, ...more } })

  async function ask(
    path: string,
    prepare: (answers: FakeDiscord['answers'], fake: FakeDiscord) => void = () => {},
  ) {
    const { fake, test, account } = await start()

    prepare(fake.answers, fake)

    const { status, body } = await test.sam.get(`/api/accounts/${account}${path}`)

    return { status, body, fake }
  }

  it('lists the servers', async () => {
    expect((await ask('/servers')).body).toEqual({ servers: [{ id: DISCORD.server, name: 'Garden club' }] })
  })

  it('lists the channels without the categories', async () => {
    const { body } = await ask(`/servers/${DISCORD.server}/channels`, (answers) =>
      answers.set(`/guilds/${DISCORD.server}/channels`, [
        { id: '1', name: 'Outdoors', type: 4 },
        { id: DISCORD.channel, name: 'planting', type: 0 },
      ]),
    )

    expect(body).toEqual({ channels: [{ id: DISCORD.channel, name: 'planting' }] })
  })

  it('finds people, the exact username first and without bots', async () => {
    const { body, fake } = await ask(`/servers/${DISCORD.server}/people?query=sam`, (answers) =>
      answers.set(search, [
        { ...member(DISCORD.alex, 'samson'), nick: 'Samson' },
        member(DISCORD.orion, 'sambot', { bot: true }),
        member(DISCORD.sam, 'sam', { global_name: 'Sam' }),
      ]),
    )

    expect(body).toEqual({
      people: [
        { id: DISCORD.sam, name: 'Sam', username: 'sam' },
        { id: DISCORD.alex, name: 'Samson', username: 'samson' },
      ],
    })
    expect(String(fake.api.seen.find(({ path }) => path === search)?.query)).toBe('query=sam&limit=100')
  })

  it('lists at most 10 people', async () => {
    const { body } = await ask(`/people?query=s`, (answers) =>
      answers.set(
        search,
        Array.from({ length: 12 }, (_, number) => member(String(number), `s${number}`)),
      ),
    )

    expect(body.people).toHaveLength(10)
  })

  it('finds a user ID on the server', async () => {
    const { body } = await ask(`/servers/${DISCORD.server}/people?query=${DISCORD.sam}`, (answers) => {
      answers.set(search, [])
      answers.set(`/guilds/${DISCORD.server}/members/${DISCORD.sam}`, member(DISCORD.sam, 'sam'))
    })

    expect(body).toEqual({ people: [{ id: DISCORD.sam, name: 'sam', username: 'sam' }] })
  })

  it('finds a user ID that shares no server with the bot', async () => {
    const { body } = await ask(`/people?query=${DISCORD.alex}`, (answers) => {
      answers.set(search, [])
      answers.set(`/users/${DISCORD.alex}`, { id: DISCORD.alex, username: 'alex', global_name: 'Alex' })
    })

    expect(body).toEqual({ people: [{ id: DISCORD.alex, name: 'Alex', username: 'alex' }] })
  })

  it('answers with an empty list when nobody is found', async () => {
    const { status, body } = await ask('/people?query=zebra', (answers) => answers.set(search, []))

    expect([status, body]).toEqual([200, { people: [] }])
  })

  it('leaves out a server that cannot be searched', async () => {
    const { body } = await ask('/people?query=sam', (answers) => {
      answers.set('/users/@me/guilds', [
        { id: '7', name: 'Closed' },
        { id: DISCORD.server, name: 'Garden club' },
      ])
      answers.set('/guilds/7/members/search', 403)
      answers.set(search, [member(DISCORD.sam, 'sam')])
    })

    expect(listAt(body, 'people')).toHaveLength(1)
  })

  it('fails when no server can be searched', async () => {
    const { status, body } = await ask('/people?query=sam', (answers) => answers.set(search, 403))

    expect([status, body.code]).toEqual([502, 'service_failed'])
  })

  it.each(['channels', 'people?query=sam'])('does not know a server it is not on: %s', async (path) => {
    const { status, body } = await ask(`/servers/999/${path}`)

    expect([status, body.code]).toEqual([404, 'server_not_found'])
  })

  it.each(['', '?query=', '?query=%20', `?query=${'x'.repeat(101)}`])(
    'asks for a query of 1 to 100 characters: %s',
    async (query) => {
      const { status, body } = await ask(`/people${query}`)

      expect([status, body.code]).toEqual([400, 'query_invalid'])
    },
  )
})

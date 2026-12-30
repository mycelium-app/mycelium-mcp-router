import { describe, expect, it } from 'vitest'

import { at } from '../../common/values.js'
import { WAITS } from '../../mentions/listeners.service.js'
import {
  becomes,
  connectLive,
  connectStoat,
  type FakeStoat,
  listeningToAnyone,
  startRouter,
  startStoat,
  STOAT,
} from '../../testing/mentions.js'
import { STOAT_LIMITS } from './mentions.js'

const JOINED = '01JGQ0Y0C2D3E4F5G6H7J8K9MC'
const LATER = '01MBG96030ABCDEFGHJKMNPQRT'

async function start(prepare: (fake: FakeStoat) => void = () => {}) {
  const fake = await startStoat()

  prepare(fake)

  const test = await startRouter()

  const account = await listeningToAnyone(test, await connectStoat(test, fake), [STOAT.server, JOINED])

  return { fake, test, account }
}

async function mentionOf(change: Record<string, unknown>, prepare: (fake: FakeStoat) => void = () => {}) {
  const { fake, test } = await start(prepare)
  const live = await connectLive(test)

  fake.say(change)

  return (await live.received(1))[0]
}

const onServer = { channel: STOAT.channel, mentions: [STOAT.own] }

describe('a Stoat mention', () => {
  it('is a direct message', async () => {
    expect(await mentionOf({})).toMatchObject({
      service: 'Stoat',
      message: STOAT.message,
      server: null,
      place: { id: STOAT.direct, name: null, parent: null },
      author: { id: STOAT.robin, name: 'Robin', bot: false },
      text: 'Is the pump on?',
      link: null,
      reply_to: null,
      attachments: [],
      context: [],
    })
  })

  it('is a message on a server that names the account', async () => {
    expect(await mentionOf(onServer)).toMatchObject({
      server: { id: STOAT.server, name: 'Lab' },
      place: { id: STOAT.channel, name: 'pumps', parent: null },
    })
  })

  it.each([
    ['a message without a mention', { channel: STOAT.channel, mentions: [STOAT.willow] }],
    ['a message of the account itself', { author: STOAT.own }],
    [
      'a message of a bot',
      { user: { _id: STOAT.helper, username: 'helper', bot: { owner: STOAT.robin } }, author: STOAT.helper },
    ],
    ['a message of a webhook', { author: STOAT.helper, webhook: { name: 'Weather' } }],
    ['a system message', { system: { type: 'user_joined', id: STOAT.robin } }],
  ])('is not %s', async (_, change) => {
    const { fake, test } = await start()
    const live = await connectLive(test)

    fake.say(change)
    fake.say({ _id: LATER })
    expect((await live.received(1))[0]?.message).toBe(LATER)
  })

  it('shows the nickname', async () => {
    const mention = await mentionOf({
      ...onServer,
      author: STOAT.helper,
      user: { _id: STOAT.helper, username: 'helper' },
      member: { nickname: 'Pump helper' },
    })

    expect(mention?.author).toEqual({ id: STOAT.helper, name: 'Pump helper', bot: false })
  })

  it('lists its attachments by name', async () => {
    const mention = await mentionOf({ attachments: [{ _id: '1', filename: 'pump.jpg' }] })

    expect(mention?.attachments).toEqual([{ name: 'pump.jpg', link: null }])
  })

  it('names the message it answers when that cannot be read', async () => {
    expect((await mentionOf({ replies: [STOAT.answered] }))?.reply_to).toEqual({
      message: STOAT.answered,
      author: null,
      text: null,
    })
  })

  it('holds the messages before it, oldest first', async () => {
    const mention = await mentionOf({}, ({ answers }) =>
      answers.set(`/channels/${STOAT.direct}/messages`, {
        messages: [
          { _id: '01MBG96020ABCDEFGHJKMNPQRS', author: STOAT.robin, content: 'Second' },
          { _id: '01MBG96010ABCDEFGHJKMNPQRS', author: STOAT.helper, content: 'First' },
        ],
        users: [{ _id: STOAT.helper, username: 'helper' }],
      }),
    )

    expect(mention?.context.map(({ author, text }) => [author.name, text])).toEqual([
      ['helper', 'First'],
      ['Robin', 'Second'],
    ])
  })

  it('knows a server the account joined later', async () => {
    const { fake, test } = await start()
    const live = await connectLive(test)
    const server = JOINED
    const channel = '01JGQ0Y0C2D3E4F5G6H7J8K9MD'

    fake.events.send({
      type: 'ServerCreate',
      id: server,
      server: { _id: server, name: 'Orchard' },
      channels: [{ _id: channel, channel_type: 'TextChannel', server, name: 'apples' }],
    })
    fake.say({ channel, mentions: [STOAT.own] })
    expect((await live.received(1))[0]).toMatchObject({
      server: { id: server, name: 'Orchard' },
      place: { id: channel, name: 'apples', parent: null },
    })
  })

  it('asks for a channel it does not know', async () => {
    const channel = '01JGQ0Y0C2D3E4F5G6H7J8K9ME'
    const mention = await mentionOf({ channel, mentions: [STOAT.own] }, ({ answers }) =>
      answers.set(`/channels/${channel}`, {
        _id: channel,
        channel_type: 'TextChannel',
        server: STOAT.server,
        name: 'valves',
      }),
    )

    expect(mention).toMatchObject({ server: { name: 'Lab' }, place: { name: 'valves' } })
  })
})

describe('the connection for Stoat events', () => {
  it('shows what to do when the token is refused', async () => {
    WAITS.firstMs = 10

    const { fake, test, account } = await start()

    fake.events.send({ type: 'Error', error: 'InvalidSession' })
    await becomes(async () => {
      const { body } = await test.sam.get(`/api/accounts/${account}`)

      expect(body.mentions.error).toBe(
        'Stoat did not accept this token. Check that it is current and that the token type matches it, then try again.',
      )
    })
  })

  it('is opened again when it goes silent', async () => {
    WAITS.firstMs = 10
    STOAT_LIMITS.pingMs = 100

    const { fake } = await start()

    await becomes(() => expect(fake.events.opened()).toBeGreaterThan(1))
    expect(fake.events.received.some((message) => at(message, 'type') === 'Ping')).toBe(true)
  })
})

describe('the servers, channels and people of a Stoat account', () => {
  const members = `/servers/${STOAT.server}/members`
  const everybody = {
    members: [{ _id: { user: STOAT.robin }, nickname: 'Pump keeper' }],
    users: [
      { _id: STOAT.willow, username: 'willow', display_name: 'Robinia' },
      { _id: STOAT.helper, username: 'robin-helper', bot: { owner: STOAT.robin } },
      { _id: STOAT.robin, username: 'robin', display_name: 'Robin' },
    ],
  }

  async function ask(path: string, prepare: (fake: FakeStoat) => void = () => {}) {
    const { test, account } = await start((fake) => {
      fake.answers.set(members, everybody)
      prepare(fake)
    })
    const { status, body } = await test.sam.get(`/api/accounts/${account}${path}`)

    return { status, body }
  }

  it('lists the servers', async () => {
    expect((await ask('/servers')).body).toEqual({ servers: [{ id: STOAT.server, name: 'Lab' }] })
  })

  it('lists the channels of one server', async () => {
    expect((await ask(`/servers/${STOAT.server}/channels`)).body).toEqual({
      channels: [{ id: STOAT.channel, name: 'pumps' }],
    })
  })

  it('finds people, the exact username first and without bots', async () => {
    expect((await ask(`/servers/${STOAT.server}/people?query=robin`)).body).toEqual({
      people: [
        { id: STOAT.robin, name: 'Pump keeper', username: 'robin' },
        { id: STOAT.willow, name: 'Robinia', username: 'willow' },
      ],
    })
  })

  it('finds a nickname', async () => {
    const { body } = await ask(`/people?query=keeper`)

    expect(body.people).toEqual([{ id: STOAT.robin, name: 'Pump keeper', username: 'robin' }])
  })

  it('finds a user ID on the server', async () => {
    const { body } = await ask(`/servers/${STOAT.server}/people?query=${STOAT.willow}`)

    expect(body.people).toEqual([{ id: STOAT.willow, name: 'Robinia', username: 'willow' }])
  })

  it('finds the user ID of a friend who is on no shared server', async () => {
    const friend = '01JGPZZZT1A2B3C4D5E6F7G8HC'
    const { body } = await ask(`/people?query=${friend}`, ({ answers }) =>
      answers.set(`/users/${friend}`, { _id: friend, username: 'alex', display_name: 'Alex Reed' }),
    )

    expect(body.people).toEqual([{ id: friend, name: 'Alex Reed', username: 'alex' }])
  })

  it.each([403, 404])('finds nobody when the ID is answered with %i', async (status) => {
    const stranger = '01JGPZZZT1A2B3C4D5E6F7G8HD'
    const answer = await ask(`/people?query=${stranger}`, ({ answers }) =>
      answers.set(`/users/${stranger}`, status),
    )

    expect(answer).toEqual({ status: 200, body: { people: [] } })
  })

  it('still answers when only the ID cannot be asked for', async () => {
    const { status, body } = await ask(`/people?query=${STOAT.willow}`, ({ answers }) =>
      answers.set(`/users/${STOAT.willow}`, 500),
    )

    expect([status, body.people.length]).toEqual([200, 1])
  })

  it('leaves out a server that cannot be searched', async () => {
    const { body } = await ask('/people?query=robin', ({ ready }) =>
      ready.servers.unshift({ _id: '01JGQ0Y0C2D3E4F5G6H7J8K9MF', name: 'Closed' }),
    )

    expect(body.people).toHaveLength(2)
  })

  it('fails when no server can be searched', async () => {
    const { status, body } = await ask('/people?query=robin', ({ answers }) => answers.set(members, 500))

    expect([status, body.code]).toEqual([502, 'service_failed'])
  })

  it('does not know a server it is not on', async () => {
    const { status, body } = await ask('/servers/01JGQ0Y0C2D3E4F5G6H7J8K9MF/people?query=robin')

    expect([status, body.code]).toEqual([404, 'server_not_found'])
  })
})

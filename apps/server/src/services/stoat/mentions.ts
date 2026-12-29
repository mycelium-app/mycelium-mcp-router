import { at, listAt, textAt } from '../../common/values.js'
import { parsed } from '../http.js'
import {
  type Credentials,
  ListeningRefused,
  type Mention,
  type MentionEvents,
  type MentionSource,
} from '../service.js'
import { Socket } from '../socket.js'
import { channels, people, servers } from './lookup.js'
import { eventsAddressOf, millisOfId, stoatRequest, stoatSend, TOKEN_REFUSED, userName } from './stoat.js'

const CONTEXT_MESSAGES = 10
const CONTEXT_TIMEOUT_MS = 10_000
export const STOAT_LIMITS = { pingMs: 20_000 }

type User = { name: string; isBot: boolean }
type Channel = { name: string | null; server: string | null; isDirect: boolean }

class Reader {
  private readonly users = new Map<string, User>()
  private readonly serverNames = new Map<string, string>()
  private readonly channels = new Map<string, Channel>()
  private ownId = ''

  constructor(private readonly credentials: Credentials) {}

  get ownName(): string {
    return this.users.get(this.ownId)?.name ?? this.ownId
  }

  learn(event: unknown): void {
    this.learnUsers(listAt(event, 'users'))
    this.learnServers([...listAt(event, 'servers'), at(event, 'server')])
    this.learnChannels(listAt(event, 'channels'))
  }

  learnChannels(list: unknown[]): void {
    for (const channel of list) {
      const id = textAt(channel, '_id')

      if (id !== undefined) {
        this.channels.set(id, {
          name: textAt(channel, 'name') ?? null,
          server: textAt(channel, 'server') ?? null,
          isDirect: at(channel, 'channel_type') === 'DirectMessage',
        })
      }
    }
  }

  async mentionOf(message: unknown): Promise<Mention | null> {
    const author = textAt(message, 'author') ?? ''

    if (this.ownId === '' || author === this.ownId || at(message, 'system') !== null) {
      return null
    }

    const place = textAt(message, 'channel') ?? ''
    const channel = await this.channelOf(place)

    if (!channel.isDirect && !listAt(message, 'mentions').includes(this.ownId)) {
      return null
    }

    this.learnUsers([at(message, 'user')])

    const id = textAt(message, '_id') ?? ''
    const known = this.users.get(author)
    const { server } = channel

    return {
      service: 'stoat',
      message: id,
      at: millisOfId(id) ?? 0,
      server: server === null ? null : { id: server, name: await this.serverName(server) },
      place: { id: place, name: channel.name, parent: null },
      author: {
        id: author,
        name:
          textAt(message, 'webhook', 'name') ??
          textAt(message, 'member', 'nickname') ??
          known?.name ??
          author,
        bot: known?.isBot === true || at(message, 'webhook') !== null,
      },
      text: textAt(message, 'content') ?? '',
      link: null,
      reply_to: await this.replyOf(place, listAt(message, 'replies')[0]),
      attachments: listAt(message, 'attachments').map((file) => ({
        name: textAt(file, 'filename') ?? '',
        link: null,
      })),
      context: await this.contextOf(place, id),
    }
  }

  private learnUsers(list: unknown[]): void {
    for (const user of list) {
      const id = textAt(user, '_id')

      if (id === undefined) {
        continue
      }

      this.users.set(id, { name: userName(user) ?? id, isBot: at(user, 'bot') !== null })

      if (at(user, 'relationship') === 'User') {
        this.ownId = id
      }
    }
  }

  private learnServers(list: unknown[]): void {
    for (const server of list) {
      const id = textAt(server, '_id')

      if (id !== undefined) {
        this.serverNames.set(id, textAt(server, 'name') ?? id)
      }
    }
  }

  private personOf(id: string): { id: string; name: string } {
    return { id, name: this.users.get(id)?.name ?? id }
  }

  private async channelOf(id: string): Promise<Channel> {
    if (!this.channels.has(id)) {
      this.learnChannels([await this.read(`channels/${id}`)])
    }

    return this.channels.get(id) ?? { name: null, server: null, isDirect: false }
  }

  private async serverName(id: string): Promise<string> {
    if (!this.serverNames.has(id)) {
      this.learnServers([await this.read(`servers/${id}`)])
    }

    return this.serverNames.get(id) ?? id
  }

  private async replyOf(channel: string, answered: unknown): Promise<Mention['reply_to']> {
    if (typeof answered !== 'string') {
      return null
    }

    const body = await this.read(`channels/${channel}/messages/${answered}`)
    const author = textAt(body, 'author')

    return author === undefined
      ? { message: answered, author: null, text: null }
      : { message: answered, author: this.personOf(author), text: textAt(body, 'content') ?? '' }
  }

  private async contextOf(channel: string, before: string): Promise<Mention['context']> {
    const parameters = new URLSearchParams({
      limit: String(CONTEXT_MESSAGES),
      sort: 'Latest',
      include_users: 'true',
      before,
    })
    const body = await this.read(`channels/${channel}/messages?${parameters}`)

    this.learnUsers(listAt(body, 'users'))

    return listAt(body, 'messages')
      .slice(0, CONTEXT_MESSAGES)
      .toReversed()
      .map((message) => ({
        author: this.personOf(textAt(message, 'author') ?? ''),
        text: textAt(message, 'content') ?? '',
        at: millisOfId(textAt(message, '_id') ?? '') ?? 0,
      }))
  }

  private read(path: string): Promise<unknown> {
    const request = stoatRequest(this.credentials, 'GET', path)

    return stoatSend({ ...request, timeoutMs: CONTEXT_TIMEOUT_MS }).catch(() => null)
  }
}

async function listen(
  credentials: Credentials,
  _saved: unknown,
  on: MentionEvents,
  signal: AbortSignal,
): Promise<void> {
  const address = await eventsAddressOf(credentials)
  const socket = await Socket.open(address.href, signal)
  const reader = new Reader(credentials)
  const ping = setInterval(() => {
    if (!socket.heardSinceLastAsked()) {
      socket.fail()

      return
    }

    socket.send({ type: 'Ping', data: 0 })
  }, STOAT_LIMITS.pingMs)

  try {
    socket.send({ type: 'Authenticate', token: credentials.secret })

    for (;;) {
      const text = await socket.next()

      if (text === null) {
        throw new Error('The connection for Stoat events closed.')
      }

      const event = parsed(text)
      const type = at(event, 'type')

      if (type === 'Error') {
        throw new ListeningRefused(TOKEN_REFUSED)
      } else if (type === 'Ready') {
        reader.learn(event)
        on.signedIn(reader.ownName)
      } else if (type === 'ServerCreate') {
        reader.learn(event)
      } else if (type === 'ChannelCreate') {
        reader.learnChannels([event])
      } else if (type === 'Message') {
        const mention = await reader.mentionOf(event)

        if (mention) {
          await on.mention(mention)
        }
      }
    }
  } finally {
    clearInterval(ping)
    socket.fail()
  }
}

export const stoatMentions: MentionSource = { listen, servers, channels, people }

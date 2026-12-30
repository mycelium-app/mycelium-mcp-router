import { at, booleanAt, listAt, numberAt, textAt } from '../../common/values.js'
import { parsed } from '../http.js'
import {
  type Credentials,
  ListeningRefused,
  LoginRefused,
  type Mention,
  type MentionEvents,
  type MentionSource,
  ServiceError,
} from '../service.js'
import { Socket } from '../socket.js'
import { discordReply, discordRequest, discordSend, TOKEN_REFUSED } from './discord.js'
import { channels, people, servers, shownName } from './lookup.js'

const CONTEXT_MESSAGES = 10
const CONTEXT_TIMEOUT_MS = 10_000
const HEARTBEAT_MS = 41_250
const GUILD_MESSAGES = 1 << 9
const DIRECT_MESSAGES = 1 << 12
const MESSAGE_CONTENT = 1 << 15
const THREAD_TYPES = [10, 11, 12]
const REPLY = 19
const INTENT_REFUSED =
  'Discord does not let this bot read messages. Turn on Message Content Intent on the Bot page of your application in the Discord Developer Portal.'

type Session = { id: string; gateway: string; sequence: number | null; botId: string; name: string }
type Channel = { name: string | null; parent: string | null }

function sessionOf(saved: unknown): Session {
  return {
    id: textAt(saved, 'id') ?? '',
    gateway: textAt(saved, 'gateway') ?? '',
    sequence: numberAt(saved, 'sequence') ?? null,
    botId: textAt(saved, 'botId') ?? '',
    name: textAt(saved, 'name') ?? '',
  }
}

async function gatewayOf(credentials: Credentials): Promise<string> {
  const request = discordRequest(credentials, 'GET', 'gateway/bot')
  const reply = await discordReply(request)

  if (reply.status === 401) {
    throw new LoginRefused(TOKEN_REFUSED)
  }

  const gateway = textAt(reply.json, 'url')

  if (gateway === undefined) {
    throw new ServiceError(`Discord answered with status ${reply.status}. Try again in a moment.`)
  }

  return gateway
}

function openGateway(credentials: Credentials, gateway: string, signal: AbortSignal): Promise<Socket> {
  const address = new URL(gateway)

  if (address.protocol !== 'wss:' && !credentials.address.startsWith('http:')) {
    throw new Error('The gateway does not use an encrypted connection.')
  }

  address.searchParams.set('v', '10')
  address.searchParams.set('encoding', 'json')

  return Socket.open(address.href, signal)
}

function timeOf(message: unknown): number {
  return Date.parse(textAt(message, 'timestamp') ?? '') || 0
}

function personOf(user: unknown, member?: unknown): { id: string; name: string } {
  const id = textAt(user, 'id') ?? ''

  return { id, name: shownName(user, member) ?? id }
}

function replyOf(message: unknown): Mention['reply_to'] {
  const answered = at(message, 'referenced_message')

  if (answered !== null) {
    return {
      message: textAt(answered, 'id') ?? '',
      author: personOf(at(answered, 'author')),
      text: textAt(answered, 'content') ?? '',
    }
  }

  const missing = textAt(message, 'message_reference', 'message_id')

  return numberAt(message, 'type') === REPLY && missing !== undefined
    ? { message: missing, author: null, text: null }
    : null
}

class Reader {
  private readonly serverNames = new Map<string, string>()
  private readonly channels = new Map<string, Channel>()
  private readonly ownRoles = new Map<string, string[]>()

  constructor(private readonly credentials: Credentials) {}

  async mentionOf(message: unknown, botId: string): Promise<Mention | null> {
    const server = textAt(message, 'guild_id')
    const author = at(message, 'author')

    if (textAt(author, 'id') === botId || !(await this.isForBot(message, server, botId))) {
      return null
    }

    const id = textAt(message, 'id') ?? ''
    const place = textAt(message, 'channel_id') ?? ''

    return {
      service: 'Discord',
      message: id,
      at: timeOf(message),
      server: server === undefined ? null : { id: server, name: await this.serverName(server) },
      place: await this.placeOf(place, server !== undefined),
      author: {
        ...personOf(author, at(message, 'member')),
        bot: booleanAt(author, 'bot') === true || at(message, 'webhook_id') !== null,
      },
      text: textAt(message, 'content') ?? '',
      link: `https://discord.com/channels/${server ?? '@me'}/${place}/${id}`,
      reply_to: replyOf(message),
      attachments: listAt(message, 'attachments').map((file) => ({
        name: textAt(file, 'filename') ?? '',
        link: textAt(file, 'url') ?? null,
      })),
      context: await this.contextOf(place, id),
    }
  }

  private async isForBot(message: unknown, server: string | undefined, botId: string): Promise<boolean> {
    if (server === undefined || listAt(message, 'mentions').some((user) => at(user, 'id') === botId)) {
      return true
    }

    const roles = listAt(message, 'mention_roles')

    if (roles.length === 0) {
      return false
    }

    let own = this.ownRoles.get(server)

    if (own === undefined) {
      const body = await this.read(`guilds/${server}/roles`)

      if (body === null) {
        return false
      }

      own = listAt(body)
        .filter((role) => at(role, 'tags', 'bot_id') === botId)
        .map((role) => textAt(role, 'id') ?? '')
      this.ownRoles.set(server, own)
    }

    return roles.some((role) => own.includes(String(role)))
  }

  private async serverName(id: string): Promise<string> {
    const name = this.serverNames.get(id) ?? textAt(await this.read(`guilds/${id}`), 'name')

    if (name !== undefined) {
      this.serverNames.set(id, name)
    }

    return name ?? id
  }

  private async placeOf(id: string, isOnServer: boolean): Promise<Mention['place']> {
    if (!isOnServer) {
      return { id, name: null, parent: null }
    }

    const { name, parent } = await this.channelOf(id)

    if (parent === null) {
      return { id, name, parent: null }
    }

    return { id, name, parent: { id: parent, name: (await this.channelOf(parent)).name ?? parent } }
  }

  private async channelOf(id: string): Promise<Channel> {
    const known = this.channels.get(id)

    if (known !== undefined) {
      return known
    }

    const body = await this.read(`channels/${id}`)
    const isThread = THREAD_TYPES.includes(numberAt(body, 'type') ?? 0)
    const channel = {
      name: textAt(body, 'name') ?? null,
      parent: isThread ? (textAt(body, 'parent_id') ?? null) : null,
    }

    if (body !== null) {
      this.channels.set(id, channel)
    }

    return channel
  }

  private async contextOf(channel: string, before: string): Promise<Mention['context']> {
    const path = `channels/${channel}/messages?limit=${CONTEXT_MESSAGES}&before=${before}`

    return listAt(await this.read(path))
      .slice(0, CONTEXT_MESSAGES)
      .toReversed()
      .map((message) => ({
        author: personOf(at(message, 'author')),
        text: textAt(message, 'content') ?? '',
        at: timeOf(message),
      }))
  }

  private read(path: string): Promise<unknown> {
    const request = discordRequest(this.credentials, 'GET', path)

    return discordSend({ ...request, timeoutMs: CONTEXT_TIMEOUT_MS }).catch(() => null)
  }
}

async function listen(
  credentials: Credentials,
  saved: unknown,
  on: MentionEvents,
  signal: AbortSignal,
): Promise<void> {
  let session = sessionOf(saved)
  let isSignedIn = false
  let isAnswered = true
  let heartbeat: NodeJS.Timeout | undefined
  let socket: Socket

  const gateway = session.gateway || (await gatewayOf(credentials))

  try {
    socket = await openGateway(credentials, gateway, signal)
  } catch (error) {
    on.saved({ ...session, gateway: '' })
    throw error
  }

  const reader = new Reader(credentials)
  const beat = () => {
    if (!isAnswered) {
      socket.fail()

      return
    }

    isAnswered = false
    socket.send({ op: 1, d: session.sequence })
  }
  const signedIn = () => {
    isSignedIn = true
    on.signedIn(session.name)
  }

  try {
    for (;;) {
      const text = await socket.next()

      if (text === null) {
        if (!isSignedIn && !signal.aborted) {
          session = sessionOf(null)
        }

        if (socket.closeCode === 4004) {
          throw new LoginRefused(TOKEN_REFUSED)
        }

        if (socket.closeCode === 4014) {
          throw new ListeningRefused(INTENT_REFUSED)
        }

        throw new Error('The Discord gateway closed.')
      }

      const event = parsed(text)
      const data = at(event, 'd')
      const kind = at(event, 't') ?? at(event, 'op')

      if (kind === 10) {
        clearInterval(heartbeat)
        heartbeat = setInterval(beat, numberAt(data, 'heartbeat_interval') ?? HEARTBEAT_MS)
        socket.send(
          session.id === ''
            ? {
                op: 2,
                d: {
                  token: credentials.secret,
                  intents: GUILD_MESSAGES | DIRECT_MESSAGES | MESSAGE_CONTENT,
                  properties: { os: 'linux', browser: 'mycelium', device: 'mycelium' },
                },
              }
            : { op: 6, d: { token: credentials.secret, session_id: session.id, seq: session.sequence } },
        )
      } else if (kind === 11) {
        isAnswered = true
      } else if (kind === 1) {
        socket.send({ op: 1, d: session.sequence })
      } else if (kind === 7) {
        return
      } else if (kind === 9) {
        if (data !== true) {
          session = sessionOf(null)
        }

        throw new Error('The Discord gateway ended the session.')
      } else if (kind === 'READY') {
        const user = at(data, 'user')

        session = {
          id: textAt(data, 'session_id') ?? '',
          gateway: textAt(data, 'resume_gateway_url') ?? gateway,
          sequence: null,
          botId: textAt(user, 'id') ?? '',
          name: personOf(user).name,
        }
        signedIn()
      } else if (kind === 'RESUMED') {
        signedIn()
      } else if (kind === 'MESSAGE_CREATE' && session.botId !== '') {
        const mention = await reader.mentionOf(data, session.botId)

        if (mention) {
          await on.mention(mention)
        }
      }

      session.sequence = numberAt(event, 's') ?? session.sequence

      if (kind === 'READY' || kind === 'MESSAGE_CREATE') {
        on.saved({ ...session })
      }
    }
  } finally {
    clearInterval(heartbeat)
    socket.fail()
    on.saved(session.id === '' ? null : { ...session })
  }
}

export const discordMentions: MentionSource = { listen, servers, channels, people }

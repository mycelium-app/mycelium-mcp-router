import { randomUUID } from 'node:crypto'
import { isIP } from 'node:net'

import { WebSocket } from 'undici'

import { at, countAt, listAt, textAt, trimmedAt } from '../../common/values.js'
import { agent, isSuccess, send, Unreachable, type HttpRequest, type Reply } from '../http.js'
import { collect, coverage, MOST_MESSAGES, PAGE_SIZE, totalLimit, type Direction } from '../message-paging.js'
import { addressField, expiryField, field, nameField, secretField } from '../form.js'
import type { CallContext, Credentials, Service, ToolDefinition, ToolOutput } from '../service.js'
import { stoatMentions } from './mentions.js'
import { LoginRefused, ServiceError } from '../service.js'

const SEND_MESSAGE = 'send_message'
const DEFAULT_LIMIT = 20
const MAX_SEARCH_QUERY = 64
const IDENTIFIER_LENGTH = 26
const EVENTS_TIMEOUT_MS = 30_000
const CROCKFORD = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

const channel = { type: 'string', description: "The channel's id, from list_servers." }
const limit = {
  type: 'integer',
  description: `How many messages to return. Defaults to ${DEFAULT_LIMIT}, at most ${MOST_MESSAGES} reading a channel (larger limits are read in several requests) and at most ${PAGE_SIZE} searching.`,
}
const before = {
  type: 'string',
  description:
    "A message id: return the messages sent before it. Pass a result's coverage.next to continue reading further back.",
}
const after = {
  type: 'string',
  description:
    "A message id: return the messages sent after it. Pass a result's coverage.next to continue reading forwards.",
}
const coverageText =
  'Every result of get_messages is {messages, coverage}: coverage says how many messages came back, the oldest_id and newest_id returned, whether found_oldest and found_newest (nothing older or newer remains), and next, the id to pass as before (or as after when reading forwards) to continue (null when there is nothing more).'

const tools: ToolDefinition[] = [
  {
    name: 'list_servers',
    description:
      'List the servers the account is in with their channels, and its direct message and group channels, with ids.',
    inputSchema: { type: 'object', properties: {} },
    effect: 'read',
  },
  {
    name: 'get_messages',
    description: `Get the most recent messages in a channel, oldest first. Page back with before, or forwards with after. ${coverageText}`,
    inputSchema: {
      type: 'object',
      properties: { channel, limit, before, after },
      required: ['channel'],
    },
    effect: 'read',
  },
  {
    name: 'search_messages',
    description:
      "Search one channel's messages by words. Returns the newest matches, oldest first. before and after narrow the search to messages sent before or after a message id.",
    inputSchema: {
      type: 'object',
      properties: {
        channel,
        query: {
          type: 'string',
          description: `Words to search for, at most ${MAX_SEARCH_QUERY} characters.`,
        },
        limit,
        before,
        after,
      },
      required: ['channel', 'query'],
    },
    effect: 'read',
  },
  {
    name: SEND_MESSAGE,
    description: 'Send a message to a channel.',
    inputSchema: {
      type: 'object',
      properties: {
        channel,
        content: { type: 'string', description: 'The message, in Markdown.' },
        reply_to: { type: 'string', description: 'The id of a message in the channel to reply to.' },
      },
      required: ['channel', 'content'],
    },
    effect: 'write',
  },
]

export const TOKEN_REFUSED =
  'Stoat did not accept this token. Check that it is current and that the token type matches it, then try again.'

export const stoat: Service = {
  kind: 'stoat',
  title: 'Stoat',
  icon: [
    'M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719',
  ],
  rows: [
    [nameField()],
    [addressField()],
    [
      field({
        key: 'token_kind',
        label: 'Sign in with',
        kind: 'choice',
        default: 'bot',
        options: [
          { value: 'bot', label: 'Bot token' },
          { value: 'user', label: 'Session token' },
        ],
      }),
    ],
    [
      {
        ...secretField('Token', 'Enter the token'),
        labelWhen: { field: 'token_kind', labels: { bot: 'Bot token', user: 'Session token' } },
      },
    ],
    [expiryField()],
  ],
  needsAddress: true,
  secretPrompt: 'Enter your Stoat token.',
  secretSettings: [],
  tools,
  mentions: stoatMentions,
  readSettings: (settings) => {
    const kind = textAt(settings, 'token_kind')

    if (kind === undefined || kind === 'user') {
      return { token_kind: 'user' }
    }

    if (kind === 'bot') {
      return { token_kind: 'bot' }
    }

    throw new ServiceError('Choose whether the token belongs to a user session or a bot.', 'token_kind')
  },
  verify: async (credentials) => {
    await stoatSend(stoatRequest(credentials, 'GET', 'users/@me'))

    return {}
  },
  call: ({ credentials }: CallContext, tool: string, args: unknown) => callTool(credentials, tool, args),
}

function base(credentials: Credentials): string {
  return credentials.address.replace(/\/+$/, '')
}

function tokenHeader(credentials: Credentials): string {
  return textAt(credentials.settings, 'token_kind') === 'bot' ? 'x-bot-token' : 'x-session-token'
}

export function stoatRequest(
  credentials: Credentials,
  method: string,
  path: string,
  extra: { headers?: Record<string, string>; body?: string } = {},
): HttpRequest {
  return {
    url: `${base(credentials)}/${path}`,
    method,
    headers: { [tokenHeader(credentials)]: credentials.secret, ...extra.headers },
    body: extra.body,
  }
}

export async function stoatReply(httpRequest: HttpRequest): Promise<Reply> {
  try {
    return await send(httpRequest)
  } catch (error) {
    if (error instanceof Unreachable) {
      throw new ServiceError(
        'Mycelium could not reach Stoat. Check the server address and that the server is running, then try again.',
        'address',
      )
    }

    throw error
  }
}

export async function stoatSend(httpRequest: HttpRequest): Promise<unknown> {
  const reply = await stoatReply(httpRequest)
  const body = reply.json

  if (reply.status === 401) {
    throw new LoginRefused(TOKEN_REFUSED)
  }

  if (!isSuccess(reply)) {
    const reason = textAt(body, 'type') ?? `status ${reply.status}`

    throw new ServiceError(`Stoat answered with an error: ${reason}`)
  }

  return body
}

function identifier(args: unknown, key: string): string {
  const value = trimmedAt(args, key) ?? ''

  if (
    [...value].length === IDENTIFIER_LENGTH &&
    [...value].every((character) => /[A-Za-z0-9]/.test(character))
  ) {
    return value
  }

  throw new ServiceError(
    `Give the id in ${key}, 26 letters and numbers, as listed by list_servers or get_messages.`,
  )
}

function optionalIdentifier(args: unknown, key: string): string | null {
  if (trimmedAt(args, key) === undefined) {
    return null
  }

  return identifier(args, key)
}

function messageId(message: unknown): string | null {
  return textAt(message, '_id') ?? null
}

export function userName(user: unknown): string | undefined {
  return textAt(user, 'display_name') ?? textAt(user, 'username')
}

export function millisOfId(id: string): number | null {
  let milliseconds = 0

  for (const character of [...id].slice(0, 10)) {
    const index = CROCKFORD.indexOf(character.toUpperCase())

    if (index < 0) {
      return null
    }

    milliseconds = milliseconds * 32 + index
  }

  return milliseconds
}

function stoatMessages(body: unknown): unknown {
  const list = Array.isArray(body) ? body : listAt(body, 'messages')
  const names = new Map<string, unknown>()

  for (const user of listAt(body, 'users')) {
    const id = textAt(user, '_id')

    if (id !== undefined) {
      names.set(id, userName(user) ?? null)
    }
  }

  const listed = [...list]

  listed.sort((left, right) => {
    const leftId = textAt(left, '_id')
    const rightId = textAt(right, '_id')

    if (leftId === rightId) {
      return 0
    }

    if (leftId === undefined) {
      return -1
    }

    if (rightId === undefined) {
      return 1
    }

    return leftId < rightId ? -1 : 1
  })

  return listed.map((message) => {
    const author = textAt(message, 'author') ?? ''
    const id = textAt(message, '_id')
    let sentAt: string | null = null

    if (id !== undefined) {
      let milliseconds = 0
      let valid = true

      for (const character of [...id].slice(0, 10)) {
        const index = CROCKFORD.indexOf(character.toUpperCase())

        if (index < 0) {
          valid = false

          break
        }

        milliseconds = milliseconds * 32 + index
      }

      if (valid) {
        const date = new Date(milliseconds)

        if (!Number.isNaN(date.getTime())) {
          const pad = (value: number, width = 2) => String(value).padStart(width, '0')
          const day = `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
          const time = `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`
          const fraction = date.getUTCMilliseconds() === 0 ? '' : `.${pad(date.getUTCMilliseconds(), 3)}`

          sentAt = `${day}T${time}${fraction}+00:00`
        }
      }
    }

    return {
      id: at(message, '_id'),
      sent_at: sentAt,
      author: names.get(author) ?? null,
      author_id: author,
      content: at(message, 'content'),
      attachments: listAt(message, 'attachments').map((file) => ({
        name: at(file, 'filename'),
        size: at(file, 'size'),
      })),
      edited: typeof at(message, 'edited') === 'string',
    }
  })
}

function eventsHostBelongsTo(events: URL, address: string): boolean {
  let account: string | null = null

  try {
    account = new URL(address).hostname.replace(/^\[|\]$/g, '')
  } catch {
    return false
  }

  const eventsHost = events.hostname.replace(/^\[|\]$/g, '')

  if (eventsHost === '') {
    return false
  }

  const labels = account.split('.')
  const family = labels.length > 2 && !isIP(account) ? labels.slice(1).join('.') : account

  return eventsHost === account || eventsHost === family || eventsHost.endsWith(`.${family}`)
}

class EventsFailed extends Error {}

function unreachableEvents(): ServiceError {
  return new ServiceError(
    "Mycelium could not open Stoat's events connection to list servers. Check the server address, then try again.",
  )
}

function openEventsSocket(address: string): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const socket = new WebSocket(address, { dispatcher: agent })
    const onOpen = () => {
      clearTimeout(timer)
      cleanup()
      resolve(socket)
    }
    const onFail = () => {
      clearTimeout(timer)
      cleanup()
      reject(new EventsFailed())
    }
    const cleanup = () => {
      socket.removeEventListener('open', onOpen)
      socket.removeEventListener('error', onFail)
      socket.removeEventListener('close', onFail)
    }
    const timer = setTimeout(() => {
      cleanup()
      socket.close()
      reject(new EventsFailed())
    }, EVENTS_TIMEOUT_MS)

    socket.addEventListener('open', onOpen)
    socket.addEventListener('error', onFail)
    socket.addEventListener('close', onFail)
  })
}

function readyEvent(socket: WebSocket): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const onMessage = (event: { data: unknown }) => {
      if (typeof event.data !== 'string') {
        return
      }

      let eventJson: unknown = null

      try {
        eventJson = JSON.parse(event.data)
      } catch {
        eventJson = null
      }

      const type = textAt(eventJson, 'type')

      if (type === 'Ready') {
        cleanup()
        resolve(eventJson)
      } else if (type === 'Error') {
        cleanup()
        reject(new LoginRefused(TOKEN_REFUSED))
      }
    }
    const onClose = () => {
      cleanup()
      reject(new EventsFailed())
    }
    const onError = () => {
      cleanup()
      reject(new EventsFailed())
    }
    const cleanup = () => {
      clearTimeout(timer)
      socket.removeEventListener('message', onMessage)
      socket.removeEventListener('close', onClose)
      socket.removeEventListener('error', onError)
    }
    const timer = setTimeout(() => {
      cleanup()
      reject(new EventsFailed())
    }, EVENTS_TIMEOUT_MS)

    socket.addEventListener('message', onMessage)
    socket.addEventListener('close', onClose)
    socket.addEventListener('error', onError)
  })
}

export async function eventsAddressOf(credentials: Credentials): Promise<URL> {
  const root = await stoatSend({ url: `${base(credentials)}/` })
  const events = textAt(root, 'ws')

  if (events === undefined) {
    throw new ServiceError(
      'This server did not say where its events are. Check the server address, then try again.',
    )
  }

  let address: URL

  try {
    address = new URL(events)
  } catch {
    throw unreachableEvents()
  }

  if (!eventsHostBelongsTo(address, credentials.address)) {
    throw new ServiceError(
      'This server named an events address on a different domain, so Mycelium did not send the token there. Check the server address, then try again.',
    )
  }

  address.searchParams.append('version', '1')
  address.searchParams.append('format', 'json')

  return address
}

export async function withReadyEvent<T>(credentials: Credentials, work: (ready: unknown) => T): Promise<T> {
  const address = await eventsAddressOf(credentials)
  let socket: WebSocket

  try {
    socket = await openEventsSocket(address.toString())
  } catch {
    throw unreachableEvents()
  }

  try {
    try {
      socket.send(JSON.stringify({ type: 'Authenticate', token: credentials.secret }))
    } catch {
      throw unreachableEvents()
    }

    let ready: unknown

    try {
      ready = await readyEvent(socket)
    } catch (error) {
      if (error instanceof ServiceError) {
        throw error
      }

      throw unreachableEvents()
    }

    return work(ready)
  } finally {
    socket.close()
  }
}

async function servers(credentials: Credentials): Promise<unknown> {
  return withReadyEvent(credentials, (ready) => {
    const people = new Map<string, [unknown, boolean]>()

    for (const user of listAt(ready, 'users')) {
      const id = textAt(user, '_id')

      if (id !== undefined) {
        people.set(id, [userName(user) ?? null, at(user, 'relationship') === 'User'])
      }
    }

    const channels = listAt(ready, 'channels')
    const listed = listAt(ready, 'servers').map((server) => {
      const inside = channels
        .filter((channel) => at(channel, 'server') === at(server, '_id'))
        .map((channel) => ({
          id: at(channel, '_id'),
          name: at(channel, 'name'),
          type: at(channel, 'channel_type'),
        }))

      return { id: at(server, '_id'), name: at(server, 'name'), channels: inside }
    })
    const direct = channels
      .filter((channel) => at(channel, 'server') === null)
      .map((channel) => {
        const others = listAt(channel, 'recipients')
          .map((id) => (typeof id === 'string' ? people.get(id) : undefined))
          .filter((entry): entry is [unknown, boolean] => entry !== undefined && !entry[1])
          .map((entry) => entry[0])
        const name =
          typeof at(channel, 'name') === 'string'
            ? at(channel, 'name')
            : others.filter((entry) => typeof entry === 'string').join(', ')

        return { id: at(channel, '_id'), name, type: at(channel, 'channel_type') }
      })

    return { servers: listed, direct_channels: direct }
  })
}

async function callTool(credentials: Credentials, tool: string, args: unknown): Promise<ToolOutput> {
  switch (tool) {
    case 'list_servers':
      return { json: await servers(credentials) }
    case 'get_messages': {
      const channel = identifier(args, 'channel')
      const before = optionalIdentifier(args, 'before')
      const after = optionalIdentifier(args, 'after')

      if (before !== null && after !== null) {
        throw new ServiceError('Give either before or after, not both.')
      }

      const forward = after !== null
      const direction: Direction = forward ? 'forward' : 'backward'
      const cursorName = forward ? 'after' : 'before'
      const users: unknown[] = []
      const collected = await collect(
        totalLimit(countAt(args, 'limit'), DEFAULT_LIMIT),
        direction,
        before ?? after,
        messageId,
        (size, cursor) => {
          const params = new URLSearchParams()

          params.append('limit', String(size))
          params.append('sort', forward ? 'Oldest' : 'Latest')
          params.append('include_users', 'true')

          if (cursor !== null) {
            params.append(cursorName, cursor)
          }

          return stoatSend(
            stoatRequest(credentials, 'GET', `channels/${channel}/messages?${params.toString()}`),
          ).then((body) => {
            users.push(...listAt(body, 'users'))

            return Array.isArray(body) ? body : listAt(body, 'messages')
          })
        },
      )

      return {
        json: {
          messages: stoatMessages({ messages: collected.messages, users }),
          coverage: collected.coverage,
        },
      }
    }
    case 'search_messages': {
      const channel = identifier(args, 'channel')
      const query = trimmedAt(args, 'query')

      if (query === undefined) {
        throw new ServiceError('Give the words to search for in query.')
      }

      if ([...query].length > MAX_SEARCH_QUERY) {
        throw new ServiceError(`Shorten query to ${MAX_SEARCH_QUERY} characters or fewer.`)
      }

      const asked = Math.min(totalLimit(countAt(args, 'limit'), DEFAULT_LIMIT), PAGE_SIZE)
      const payload: Record<string, unknown> = { query, limit: asked, sort: 'Latest', include_users: true }
      let foundNewest = true
      const before = optionalIdentifier(args, 'before')

      if (before !== null) {
        payload['before'] = before
        foundNewest = false
      }

      const after = optionalIdentifier(args, 'after')

      if (after !== null) {
        payload['after'] = after
      }

      const body = await stoatSend(
        stoatRequest(credentials, 'POST', `channels/${channel}/search`, {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        }),
      )
      const found = stoatMessages(body)
      const foundList = Array.isArray(found) ? found : []
      const oldest = foundList.length > 0 ? (textAt(foundList[0], 'id') ?? null) : null
      const newest = foundList.length > 0 ? (textAt(foundList[foundList.length - 1], 'id') ?? null) : null
      const fullPage = foundList.length >= asked
      const next = fullPage ? oldest : null
      const coverageValue = coverage(foundList.length, oldest, newest, !fullPage, foundNewest, next)

      return { json: { messages: foundList, coverage: coverageValue } }
    }
    case SEND_MESSAGE: {
      const channel = identifier(args, 'channel')
      const content = trimmedAt(args, 'content')

      if (content === undefined) {
        throw new ServiceError('Give the message in content.')
      }

      const payload: Record<string, unknown> = { content }

      if (trimmedAt(args, 'reply_to') !== undefined) {
        payload['replies'] = [{ id: identifier(args, 'reply_to'), mention: false }]
      }

      const body = await stoatSend(
        stoatRequest(credentials, 'POST', `channels/${channel}/messages`, {
          headers: { 'content-type': 'application/json', 'idempotency-key': randomUUID() },
          body: JSON.stringify(payload),
        }),
      )

      return { json: { sent: true, id: at(body, '_id') } }
    }
    default:
      throw new ServiceError(`Stoat has no tool called ${tool}.`)
  }
}

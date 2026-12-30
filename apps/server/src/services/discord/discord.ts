import { at, countAt, listAt, textAt, trimmedAt } from '../../common/values.js'
import { collect, coverage, gather, MOST_MESSAGES, totalLimit, type Direction } from '../message-paging.js'
import { isSuccess, send, Unreachable, type HttpRequest, type Reply } from '../http.js'
import { accountField, expiryField, nameField, secretField } from '../form.js'
import type { CallContext, Credentials, Service, ToolDefinition, ToolOutput } from '../service.js'
import { discordMentions } from './mentions.js'
import { LoginRefused, ServiceError } from '../service.js'

const SEND_MESSAGE = 'send_message'
const DEFAULT_ADDRESS = 'https://discord.com/api/v10'
const DEFAULT_LIMIT = 20
const SEARCH_PAGE_SIZE = 25
const MAX_MESSAGE_CHARACTERS = 2000
const SNOWFLAKE_LENGTH = 20

const server = { type: 'string', description: "The server's id, from list_servers." }
const channel = { type: 'string', description: "The channel's id, from list_channels." }
const limit = {
  type: 'integer',
  description: `How many messages to return, newest first. Defaults to ${DEFAULT_LIMIT}, at most ${MOST_MESSAGES}. Larger limits are read in several requests.`,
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
  'Every result is {messages, coverage}: coverage says how many messages came back, the oldest_id and newest_id returned, whether found_oldest and found_newest (nothing older or newer remains), and next, the value to pass on to continue (null when there is nothing more).'

const tools: ToolDefinition[] = [
  {
    name: 'list_servers',
    description: 'List the Discord servers the bot is in, with their ids.',
    inputSchema: { type: 'object', properties: {} },
    effect: 'read',
  },
  {
    name: 'list_channels',
    description: 'List the channels of a server, with their ids, kinds and categories.',
    inputSchema: { type: 'object', properties: { server }, required: ['server'] },
    effect: 'read',
  },
  {
    name: 'get_messages',
    description: `Get the most recent messages in a channel, newest first. Page back with before, or forwards with after. ${coverageText}`,
    inputSchema: {
      type: 'object',
      properties: { channel, limit, before, after },
      required: ['channel'],
    },
    effect: 'read',
  },
  {
    name: 'search_messages',
    description: `Search a server's messages by words, optionally within one channel. Returns the newest matches. Pass a result's coverage.next as offset to continue. ${coverageText}`,
    inputSchema: {
      type: 'object',
      properties: {
        server,
        query: { type: 'string', description: 'Words to search for.' },
        channel,
        limit,
        offset: { type: 'integer', description: 'How many matches to skip.' },
      },
      required: ['server', 'query'],
    },
    effect: 'read',
  },
  {
    name: SEND_MESSAGE,
    description:
      "Send a message to a channel. Mycelium opens the message with a line saying the Mycelium agent posted it on the person's behalf.",
    inputSchema: {
      type: 'object',
      properties: {
        channel,
        content: { type: 'string', description: 'The message, in Discord Markdown.' },
      },
      required: ['channel', 'content'],
    },
    effect: 'write',
  },
]

export const TOKEN_REFUSED =
  'Discord did not accept this bot token. Copy it again from the Bot page of your application in the Discord Developer Portal, then try again.'

export const discord: Service = {
  kind: 'discord',
  title: 'Discord',
  icon: [
    'M16 10a2 2 0 0 1-2 2H6.828a2 2 0 0 0-1.414.586l-2.202 2.202A.71.71 0 0 1 2 14.286V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z',
    'M20 9a2 2 0 0 1 2 2v10.286a.71.71 0 0 1-1.212.502l-2.202-2.202A2 2 0 0 0 17.172 19H10a2 2 0 0 1-2-2v-1',
  ],
  rows: [
    [nameField()],
    [accountField('Name people know you by', 'Enter the name people know you by')],
    [secretField('Bot token', 'Enter the bot token')],
    [expiryField()],
  ],
  accountLabel: 'Account',
  needsAddress: true,
  defaultAddress: DEFAULT_ADDRESS,
  accountPrompt: 'Enter the name people know you by on Discord.',
  secretPrompt: 'Enter your Discord bot token.',
  secretSettings: [],
  tools,
  mentions: discordMentions,
  readSettings: () => ({}),
  verify: async (credentials) => {
    await discordSend(discordRequest(credentials, 'GET', 'users/@me'))

    return {}
  },
  call: ({ credentials }: CallContext, tool: string, args: unknown) => callTool(credentials, tool, args),
}

export function discordRequest(
  credentials: Credentials,
  method: string,
  path: string,
  extra: { headers?: Record<string, string>; body?: string } = {},
): HttpRequest {
  const base = credentials.address.replace(/\/+$/, '')

  return {
    url: `${base}/${path}`,
    method,
    headers: { authorization: `Bot ${credentials.secret}`, ...extra.headers },
    body: extra.body,
  }
}

export async function discordReply(httpRequest: HttpRequest): Promise<Reply> {
  try {
    return await send(httpRequest)
  } catch (error) {
    if (error instanceof Unreachable) {
      throw new ServiceError('Mycelium could not reach Discord. Try again in a moment.', 'address')
    }

    throw error
  }
}

export async function discordSend(httpRequest: HttpRequest): Promise<unknown> {
  const reply = await discordReply(httpRequest)
  const body = reply.json

  if (reply.status === 401) {
    throw new LoginRefused(TOKEN_REFUSED)
  }

  if (reply.status === 403) {
    throw new ServiceError(
      'The bot is not allowed to do that here. Give it the View Channel, Read Message History and Send Messages permissions for this channel in Discord, then try again.',
    )
  }

  if (reply.status === 202) {
    throw new ServiceError('Discord is still indexing this server for search. Try again in a moment.')
  }

  if (!isSuccess(reply)) {
    const reason = textAt(body, 'message') ?? `status ${reply.status}`

    throw new ServiceError(`Discord answered with an error: ${reason}`)
  }

  return body
}

function snowflake(args: unknown, key: string): string | undefined {
  const value = trimmedAt(args, key)

  if (value === undefined) {
    return undefined
  }

  if (
    [...value].length <= SNOWFLAKE_LENGTH &&
    [...value].every((character) => character >= '0' && character <= '9')
  ) {
    return value
  }

  return undefined
}

function messageId(message: unknown): string | null {
  return textAt(message, 'id') ?? null
}

function messageOf(message: unknown): unknown {
  const author = at(message, 'author')

  return {
    id: at(message, 'id'),
    channel: at(message, 'channel_id'),
    sent_at: at(message, 'timestamp'),
    author: textAt(author, 'global_name') ?? textAt(author, 'username') ?? null,
    content: at(message, 'content'),
  }
}

function listed(body: unknown): unknown[] {
  if (!Array.isArray(body)) {
    return []
  }

  return body.flatMap((entry) => (Array.isArray(entry) ? entry : [entry]))
}

async function callTool(credentials: Credentials, tool: string, args: unknown): Promise<ToolOutput> {
  switch (tool) {
    case 'list_servers': {
      const body = await discordSend(discordRequest(credentials, 'GET', 'users/@me/guilds'))
      const servers = listAt(body).map((server) => ({ id: at(server, 'id'), name: at(server, 'name') }))

      return { json: servers }
    }
    case 'list_channels': {
      const server = snowflake(args, 'server')

      if (server === undefined) {
        throw new ServiceError("Give the server's id in server, digits only, as listed by list_servers.")
      }

      const body = await discordSend(discordRequest(credentials, 'GET', `guilds/${server}/channels`))
      const channels = listAt(body).map((channel) => ({
        id: at(channel, 'id'),
        name: at(channel, 'name'),
        kind: at(channel, 'type'),
        category: at(channel, 'parent_id'),
      }))

      return { json: channels }
    }
    case 'get_messages': {
      const channel = snowflake(args, 'channel')

      if (channel === undefined) {
        throw new ServiceError("Give the channel's id in channel, digits only, as listed by list_channels.")
      }

      const beforeText = trimmedAt(args, 'before')
      const afterText = trimmedAt(args, 'after')

      if (beforeText !== undefined && afterText !== undefined) {
        throw new ServiceError('Give either before or after, not both.')
      }

      const forward = beforeText === undefined && afterText !== undefined
      const direction: Direction = forward ? 'forward' : 'backward'
      const start = (forward ? snowflake(args, 'after') : snowflake(args, 'before')) ?? null

      if (
        (beforeText !== undefined && snowflake(args, 'before') === undefined) ||
        (afterText !== undefined && snowflake(args, 'after') === undefined)
      ) {
        throw new ServiceError(
          'Give the message id in before or after, digits only, as returned by get_messages.',
        )
      }

      const cursorName = forward ? 'after' : 'before'
      const collected = await collect(
        totalLimit(countAt(args, 'limit'), DEFAULT_LIMIT),
        direction,
        start,
        messageId,
        (size, cursor) => {
          let path = `channels/${channel}/messages?limit=${size}`

          if (cursor !== null) {
            path += `&${cursorName}=${cursor}`
          }

          return discordSend(discordRequest(credentials, 'GET', path)).then((body) => listed(body))
        },
      )

      return {
        json: { messages: [...collected.messages].reverse().map(messageOf), coverage: collected.coverage },
      }
    }
    case 'search_messages': {
      const server = snowflake(args, 'server')
      const query = trimmedAt(args, 'query')

      if (server === undefined || query === undefined) {
        throw new ServiceError("Give the server's id in server and the words to search for in query.")
      }

      let channel: string | undefined

      if (trimmedAt(args, 'channel') !== undefined) {
        channel = snowflake(args, 'channel')

        if (channel === undefined) {
          throw new ServiceError("Give the channel's id in channel, digits only, as listed by list_channels.")
        }
      }

      const firstOffset = countAt(args, 'offset') ?? 0
      const gathered = await gather(
        totalLimit(countAt(args, 'limit'), DEFAULT_LIMIT),
        SEARCH_PAGE_SIZE,
        String(firstOffset),
        (size, offset) => {
          const params = new URLSearchParams()

          params.append('content', query)
          params.append('limit', String(size))
          params.append('offset', offset ?? '')

          if (channel !== undefined) {
            params.append('channel_id', channel)
          }

          return discordSend(
            discordRequest(credentials, 'GET', `guilds/${server}/messages/search?${params.toString()}`),
          ).then((body) => listed(at(body, 'messages')))
        },
        (_messages, count) => String(firstOffset + count),
      )
      const next = gathered.exhausted ? null : gathered.cursor
      const oldest =
        gathered.messages.length > 0 ? messageId(gathered.messages[gathered.messages.length - 1]) : null
      const newest = gathered.messages.length > 0 ? messageId(gathered.messages[0]) : null
      const coverageValue = coverage(
        gathered.messages.length,
        oldest,
        newest,
        gathered.exhausted,
        firstOffset === 0,
        next,
      )

      return { json: { messages: gathered.messages.map(messageOf), coverage: coverageValue } }
    }
    case SEND_MESSAGE: {
      const channel = snowflake(args, 'channel')
      const content = trimmedAt(args, 'content')

      if (channel === undefined || content === undefined) {
        throw new ServiceError("Give the channel's id in channel and the message in content.")
      }

      let person = credentials.account.trim()

      if (person === '') {
        person = 'the person who connected this bot'
      }

      const message = `*Posted by the Mycelium agent on behalf of ${person}.*\n\n${content}`

      if ([...message].length > MAX_MESSAGE_CHARACTERS) {
        throw new ServiceError(
          `Discord messages hold at most ${MAX_MESSAGE_CHARACTERS} characters, including the line saying the Mycelium agent posted it. Shorten the message and send it again.`,
        )
      }

      const body = await discordSend(
        discordRequest(credentials, 'POST', `channels/${channel}/messages`, {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: message, allowed_mentions: { parse: [] } }),
        }),
      )

      return { json: { id: at(body, 'id'), channel: at(body, 'channel_id') } }
    }
    default:
      throw new ServiceError(`Discord has no tool called ${tool}.`)
  }
}

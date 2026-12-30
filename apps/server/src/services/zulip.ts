import { at, booleanAt, countAt, listAt, numberAt, textAt, trimmedAt } from '../common/values.js'
import { basicAuth, isSuccess, send, Unreachable, type HttpRequest, type Reply } from './http.js'
import { accountField, addressField, expiryField, nameField, secretField } from './form.js'
import type { CallContext, Credentials, Service, ToolDefinition, ToolOutput } from './service.js'
import { LoginRefused, ServiceError } from './service.js'

const SEND_MESSAGE = 'send_message'
const DEFAULT_LIMIT = 20
const MAX_COUNT = 200
const MESSAGE_CONTEXT = 5
const DATE_PAGE = 100
const DATE_PAGES = 10
const SEARCH_OPERATORS = [
  'from',
  'sender',
  'stream',
  'channel',
  'topic',
  'has',
  'is',
  'near',
  'id',
  'dm',
  'pm-with',
  'dm-including',
  'search',
]
const RFC3339 = /^\d{4}-\d{2}-\d{2}[Tt]\d{2}:\d{2}:\d{2}(\.\d+)?([Zz]|[+-]\d{2}:\d{2})$/
const DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/
const DATE = /^(\d{4})-(\d{2})-(\d{2})$/

const channel = { type: 'string', description: "The channel's name." }
const topic = { type: 'string', description: 'A topic in the channel.' }
const peopleProperty = {
  type: 'array',
  items: { type: 'string' },
  description: 'Email addresses of the other people in a direct message conversation.',
}
const senderProperty = {
  type: 'string',
  description:
    "Who wrote the messages: an email address, a full name or me for the integration's own account.",
}
const since = {
  type: 'string',
  description:
    'Only messages sent at or after this ISO 8601 date or date and time, for example 2026-10-29 or 2026-10-29T09:00:00Z. A date or time without an offset is UTC.',
}
const until = {
  type: 'string',
  description:
    'Only messages sent before the end of this ISO 8601 date, or before this date and time. A date or time without an offset is UTC.',
}
const anchor = {
  type: 'string',
  description:
    "Where to start reading: a message id, newest, oldest or first_unread. Defaults to newest. A message id is not itself returned, so passing a result's next continues without repeating a message.",
}
const before = {
  type: 'integer',
  description: `How many messages to return before the anchor, newest last. Defaults to ${DEFAULT_LIMIT} (or ${MAX_COUNT} with since or until), at most ${MAX_COUNT}.`,
}
const after = {
  type: 'integer',
  description: `How many messages to return after the anchor, at most ${MAX_COUNT}. Cannot be combined with since or until.`,
}
const coverageText =
  'Every result is {messages, coverage}: coverage says how many messages came back, the oldest_id and newest_id returned, whether found_oldest and found_newest (nothing older or newer remains in the range), and next, the id to pass as anchor to continue (null when there is nothing more).'

const tools: ToolDefinition[] = [
  {
    name: 'list_channels',
    description: 'List the channels (streams) the person is subscribed to, with their ids and descriptions.',
    inputSchema: { type: 'object', properties: {} },
    effect: 'read',
  },
  {
    name: 'get_messages',
    description: `Read messages in Zulip. Give message (a message id or a Zulip permalink containing /near/<id>) to get that message with the messages before and after it in its topic. Otherwise read a channel, optionally one topic, or a direct message conversation (channel and direct_with are exclusive; give neither to read across everything), optionally narrowed to one sender and to a date range with since and until. Page back through history with anchor, before and after. ${coverageText}`,
    inputSchema: {
      type: 'object',
      properties: {
        message: {
          type: 'string',
          description: `A message id or a Zulip permalink. Returns the message and up to ${MESSAGE_CONTEXT} messages either side in its topic, or as many as before and after ask for.`,
        },
        channel,
        topic,
        direct_with: peopleProperty,
        sender: senderProperty,
        anchor,
        before,
        after,
        since,
        until,
      },
    },
    effect: 'read',
  },
  {
    name: 'search_messages',
    description: `Search Zulip messages. query takes keywords and Zulip search operators: from:/sender: (an email, a full name or me), stream:/channel:, topic:, has: (link, image, attachment), is: (starred, mentioned, unread, resolved), near:<id>, id:<id> and dm:/dm-including:; put a leading - in front of an operator to exclude it, and quote a value that has spaces, as in topic:"lunch plans". Any other operator is refused with an error. The structured channel, topic, sender, since and until arguments work with or without query. Returns the newest matches; page with anchor, before and after. ${coverageText}`,
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Keywords, with any Zulip search operators.' },
        channel,
        topic,
        sender: senderProperty,
        since,
        until,
        anchor,
        before,
        after,
      },
    },
    effect: 'read',
  },
  {
    name: SEND_MESSAGE,
    description:
      'Send a message to a channel topic, or directly to one or more people. Give either channel and topic, or direct_to.',
    inputSchema: {
      type: 'object',
      properties: {
        channel,
        topic: { type: 'string', description: 'The topic to post under. Needs channel.' },
        direct_to: peopleProperty,
        content: { type: 'string', description: 'The message, in Zulip Markdown.' },
      },
      required: ['content'],
    },
    effect: 'write',
  },
]

export const zulip: Service = {
  kind: 'zulip',
  title: 'Zulip',
  icon: ['M4 9L20 9', 'M4 15L20 15', 'M10 3L8 21', 'M16 3L14 21'],
  rows: [
    [nameField()],
    [addressField()],
    [accountField('Account email', 'Enter the email of the account')],
    [secretField('API key', 'Enter the API key')],
    [expiryField('Key expires (optional)')],
  ],
  accountLabel: 'Account',
  needsAddress: true,
  accountPrompt: 'Enter the email address of your Zulip account.',
  secretPrompt: 'Enter your Zulip API key.',
  secretSettings: [],
  tools,
  readSettings: () => ({}),
  verify: async (credentials) => {
    await zulipSend(request(credentials, 'GET', 'users/me'))

    return {}
  },
  call: ({ credentials }: CallContext, tool: string, args: unknown) => callTool(credentials, tool, args),
}

function request(
  credentials: Credentials,
  method: string,
  path: string,
  extra: { headers?: Record<string, string>; body?: string } = {},
): HttpRequest {
  const base = credentials.address.replace(/\/+$/, '')

  return {
    url: `${base}/api/v1/${path}`,
    method,
    headers: { authorization: basicAuth(credentials.account, credentials.secret), ...extra.headers },
    body: extra.body,
  }
}

async function zulipSend(httpRequest: HttpRequest): Promise<unknown> {
  let reply: Reply

  try {
    reply = await send(httpRequest)
  } catch (error) {
    if (error instanceof Unreachable) {
      throw new ServiceError(
        'Mycelium could not reach Zulip. Check the Zulip address and that the server is running, then try again.',
        'address',
      )
    }

    throw error
  }

  const body = reply.json

  if (reply.status === 401) {
    throw new LoginRefused(
      'Zulip did not accept this email and API key. Check them in Zulip under Personal settings, Account and privacy, then try again.',
    )
  }

  if (!isSuccess(reply) || at(body, 'result') === 'error') {
    const reason = textAt(body, 'msg') ?? `status ${reply.status}`

    throw new ServiceError(`Zulip answered with an error: ${reason}`)
  }

  return body
}

function encoded(pairs: [string, string][]): string {
  return new URLSearchParams(pairs).toString()
}

function operator(name: string, operand: string): Record<string, unknown> {
  return { operator: name, operand }
}

function people(args: unknown, key: string): string[] {
  const found: string[] = []

  for (const item of listAt(args, key)) {
    if (typeof item === 'string') {
      const trimmed = item.trim()

      if (trimmed !== '') {
        found.push(trimmed)
      }
    }
  }

  return found
}

function utcTimestamp(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
): number | null {
  const milliseconds = Date.UTC(year, month - 1, day, hour, minute, second)
  const date = new Date(milliseconds)

  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day ||
    date.getUTCHours() !== hour ||
    date.getUTCMinutes() !== minute ||
    date.getUTCSeconds() !== second
  ) {
    return null
  }

  return Math.trunc(milliseconds / 1000)
}

function instant(args: unknown, key: string): number | null {
  const value = trimmedAt(args, key)

  if (value === undefined) {
    return null
  }

  if (RFC3339.test(value)) {
    const milliseconds = Date.parse(value.replace(/[Tt]/, 'T').replace(/[Zz]$/, 'Z'))

    if (!Number.isNaN(milliseconds)) {
      return Math.trunc(milliseconds / 1000)
    }
  }

  const dateTime = DATE_TIME.exec(value)

  if (dateTime !== null) {
    const timestamp = utcTimestamp(
      Number(dateTime[1]),
      Number(dateTime[2]),
      Number(dateTime[3]),
      Number(dateTime[4]),
      Number(dateTime[5]),
      Number(dateTime[6]),
    )

    if (timestamp !== null) {
      return timestamp
    }
  }

  const date = DATE.exec(value)

  if (date !== null) {
    const timestamp = utcTimestamp(Number(date[1]), Number(date[2]), Number(date[3]), 0, 0, 0)

    if (timestamp !== null) {
      return key === 'until' ? timestamp + 86_400 : timestamp
    }
  }

  throw new ServiceError(
    `Enter ${key} as an ISO 8601 date or date and time, for example 2026-10-29 or 2026-10-29T09:00:00Z.`,
  )
}

function asciiDigits(text: string): boolean {
  return [...text].every((character) => character >= '0' && character <= '9')
}

async function sender(credentials: Credentials, who: string): Promise<string> {
  if (who.replace(/[A-Z]/g, (character) => character.toLowerCase()) === 'me') {
    return credentials.account
  }

  if (who.includes('@') || asciiDigits(who)) {
    return who
  }

  const body = await zulipSend(request(credentials, 'GET', 'users'))
  const members = listAt(body, 'members')
  const wanted = who.toLowerCase()
  const named = members.filter((member) => textAt(member, 'full_name') !== undefined)
  const exact = named.filter((member) => textAt(member, 'full_name')?.toLowerCase() === wanted)
  const partial = named.filter((member) => textAt(member, 'full_name')?.toLowerCase().includes(wanted))
  const matches = exact.length === 0 ? partial : exact

  if (matches.length === 1) {
    const email = textAt(matches[0], 'email')

    if (email === undefined) {
      throw new ServiceError(
        `Zulip did not give an email address for ${who}. Give their email address in sender.`,
      )
    }

    return email
  }

  if (matches.length === 0) {
    throw new ServiceError(`No one in Zulip is called ${who}. Give their email address in sender.`)
  }

  const names = matches
    .map((member) => textAt(member, 'full_name'))
    .filter((name) => name !== undefined)
    .join(', ')

  throw new ServiceError(
    `More than one person in Zulip matches ${who}: ${names}. Give an email address in sender.`,
  )
}

async function filters(credentials: Credentials, args: unknown): Promise<Record<string, unknown>[]> {
  const narrow: Record<string, unknown>[] = []
  const channel = trimmedAt(args, 'channel')

  if (channel !== undefined) {
    narrow.push(operator('stream', channel))
  }

  const topic = trimmedAt(args, 'topic')

  if (topic !== undefined) {
    narrow.push(operator('topic', topic))
  }

  const who = trimmedAt(args, 'sender')

  if (who !== undefined) {
    narrow.push(operator('sender', await sender(credentials, who)))
  }

  return narrow
}

async function messages(
  credentials: Credentials,
  narrow: Record<string, unknown>[],
  args: unknown,
  around: number | null,
): Promise<ToolOutput> {
  const since = instant(args, 'since')
  const until = instant(args, 'until')
  const anchorArgument = at(args, 'anchor')
  let given: string | null = null

  if (typeof anchorArgument === 'number') {
    given = String(anchorArgument)
  } else if (typeof anchorArgument === 'string') {
    const trimmed = anchorArgument.trim()

    given = trimmed === '' ? null : trimmed
  }

  const anchor = around !== null ? String(around) : (given ?? 'newest')

  if (!asciiDigits(anchor) && !['newest', 'oldest', 'first_unread'].includes(anchor)) {
    throw new ServiceError('Give anchor as a message id, newest, oldest or first_unread.')
  }

  const dated = since !== null || until !== null
  const beforeArgument = countAt(args, 'before') ?? countAt(args, 'limit')
  const askedBefore = beforeArgument === undefined ? undefined : Math.min(beforeArgument, MAX_COUNT)
  const afterArgument = countAt(args, 'after')
  const askedAfter = afterArgument === undefined ? undefined : Math.min(afterArgument, MAX_COUNT)
  const side = around !== null ? MESSAGE_CONTEXT : 0
  let before: number
  let after: number

  if (askedBefore === undefined && askedAfter === undefined) {
    if (around !== null) {
      before = MESSAGE_CONTEXT
      after = MESSAGE_CONTEXT
    } else if (dated) {
      before = MAX_COUNT
      after = 0
    } else if (anchor === 'oldest' || anchor === 'first_unread') {
      before = 0
      after = DEFAULT_LIMIT
    } else {
      before = DEFAULT_LIMIT
      after = 0
    }
  } else {
    before = askedBefore ?? side
    after = askedAfter ?? side
  }

  if (dated && after > 0) {
    throw new ServiceError('since and until read backwards from the anchor, so leave after out.')
  }

  let cursor = anchor
  let includeAnchor = around !== null
  let gathered: unknown[] = []
  let scannedOldest: number | null = null
  let foundOldest = false
  let foundNewest = false
  let reachedSince = false
  let droppedNewer = false

  for (let page = 0; page < (dated ? DATE_PAGES : 1); page++) {
    const sizeBefore = dated ? DATE_PAGE : before
    const sizeAfter = dated ? 0 : after
    const query: [string, string][] = [
      ['anchor', cursor],
      ['num_before', String(sizeBefore)],
      ['num_after', String(sizeAfter)],
      ['apply_markdown', 'false'],
      ['narrow', JSON.stringify(narrow)],
    ]

    if (asciiDigits(cursor)) {
      query.push(['include_anchor', String(includeAnchor)])
    }

    const body = await zulipSend(request(credentials, 'GET', `messages?${encoded(query)}`))
    const fetched = listAt(body, 'messages')

    if (page === 0) {
      foundNewest = booleanAt(body, 'found_newest') ?? false
    }

    foundOldest = booleanAt(body, 'found_oldest') ?? false

    const firstId = fetched.length > 0 ? countAt(fetched[0], 'id') : undefined

    if (firstId !== undefined) {
      scannedOldest = firstId
    }

    if (!dated) {
      gathered = fetched

      break
    }

    for (let index = fetched.length - 1; index >= 0; index--) {
      const message = fetched[index]
      const rawSent = numberAt(message, 'timestamp')
      const sent = typeof rawSent === 'number' && Number.isInteger(rawSent) ? rawSent : 0

      if (until !== null && sent >= until) {
        droppedNewer = true

        continue
      }

      if (since !== null && sent < since) {
        reachedSince = true

        break
      }

      gathered.push(message)
    }

    if (reachedSince || foundOldest || fetched.length === 0 || gathered.length >= before) {
      break
    }

    if (scannedOldest !== null) {
      cursor = String(scannedOldest)
    }

    includeAnchor = false
  }

  const truncated = dated && gathered.length > before

  if (dated) {
    gathered = gathered.slice(0, before)
    gathered.reverse()
  }

  const coverageOldest = !truncated && (foundOldest || reachedSince)
  const coverageNewest = foundNewest || droppedNewer
  const oldestId = gathered.length > 0 ? (countAt(gathered[0], 'id') ?? null) : null
  const newestId = gathered.length > 0 ? (countAt(gathered[gathered.length - 1], 'id') ?? null) : null
  let next: number | null

  if (after > 0 && before === 0) {
    next = coverageNewest ? null : newestId
  } else if (coverageOldest) {
    next = null
  } else if (truncated) {
    next = oldestId
  } else {
    next = scannedOldest
  }

  const listed = gathered.map((message) => {
    const place =
      textAt(message, 'type') === 'stream'
        ? { channel: at(message, 'display_recipient'), topic: at(message, 'subject') }
        : {
            direct_with: listAt(message, 'display_recipient')
              .map((person) => textAt(person, 'email'))
              .filter((email): email is string => email !== undefined),
          }

    return {
      id: at(message, 'id'),
      sent_at: at(message, 'timestamp'),
      sender: at(message, 'sender_full_name'),
      sender_email: at(message, 'sender_email'),
      place,
      content: at(message, 'content'),
    }
  })
  const coverageValue = {
    returned: listed.length,
    found_oldest: coverageOldest,
    found_newest: coverageNewest,
    oldest_id: oldestId,
    newest_id: newestId,
    next,
  }

  return { json: { messages: listed, coverage: coverageValue } }
}

async function getMessages(credentials: Credentials, args: unknown): Promise<ToolOutput> {
  const messageCount = countAt(args, 'message')
  const reference = trimmedAt(args, 'message') ?? (messageCount === undefined ? null : String(messageCount))

  if (reference !== null) {
    let id: number | null = null

    if (asciiDigits(reference)) {
      const parsed = Number(reference)

      id = Number.isSafeInteger(parsed) ? parsed : null
    } else {
      let link: URL | null = null

      try {
        link = new URL(reference)
      } catch {
        link = null
      }

      const parts = (link?.hash ?? '').replace(/^#/, '').split('/')
      const nearIndex = parts.findIndex((part) => part === 'near' || part === 'id')

      if (nearIndex >= 0) {
        const part = parts[nearIndex + 1]

        if (part !== undefined && /^[0-9]+$/.test(part)) {
          const parsed = Number(part)

          id = Number.isSafeInteger(parsed) ? parsed : null
        }
      }
    }

    if (id === null) {
      throw new ServiceError(
        'Give message as a message id, or a Zulip link that contains /near/ and the message id.',
      )
    }

    const body = await zulipSend(request(credentials, 'GET', `messages/${id}?apply_markdown=false`))
    const found = at(body, 'message')
    let narrow: Record<string, unknown>[]

    if (textAt(found, 'type') === 'stream') {
      narrow = [
        operator('stream', textAt(found, 'display_recipient') ?? ''),
        operator('topic', textAt(found, 'subject') ?? ''),
      ]
    } else {
      const everyone = listAt(found, 'display_recipient')
        .map((person) => textAt(person, 'email'))
        .filter((email): email is string => email !== undefined)
      const others = everyone.filter((email) => email !== credentials.account)
      const chosen = others.length === 0 ? everyone : others

      narrow = [operator('pm-with', chosen.join(','))]
    }

    return messages(credentials, narrow, args, id)
  }

  const channel = trimmedAt(args, 'channel')
  const direct = people(args, 'direct_with')

  if (channel !== undefined && direct.length > 0) {
    throw new ServiceError('Give either channel or direct_with, not both.')
  }

  if (channel === undefined && trimmedAt(args, 'topic') !== undefined) {
    throw new ServiceError('Give the channel that topic is in.')
  }

  const narrow = await filters(credentials, args)

  if (direct.length > 0) {
    narrow.push(operator('pm-with', direct.join(',')))
  }

  return messages(credentials, narrow, args, null)
}

async function searchMessages(credentials: Credentials, args: unknown): Promise<ToolOutput> {
  const narrow = await filters(credentials, args)
  const keywords: string[] = []
  let around: number | null = null
  const tokens: string[] = []
  let current = ''
  let quoted = false

  for (const character of trimmedAt(args, 'query') ?? '') {
    if (character === '"') {
      quoted = !quoted
    }

    if (/\s/.test(character) && !quoted) {
      if (current !== '') {
        tokens.push(current)
        current = ''
      }
    } else {
      current += character
    }
  }

  if (current !== '') {
    tokens.push(current)
  }

  for (const token of tokens) {
    const negated = token.startsWith('-')
    const body = negated ? token.slice(1) : token
    const colon = body.indexOf(':')
    let name: string | null = null
    let operand = ''

    if (colon > 0) {
      const candidateName = body.slice(0, colon)
      const candidateOperand = body.slice(colon + 1)
      const validName = [...candidateName].every(
        (character) => (character >= 'a' && character <= 'z') || character === '-',
      )

      if (validName && candidateOperand !== '' && !candidateOperand.startsWith('//')) {
        name = candidateName
        operand = candidateOperand
      }
    }

    if (name === null) {
      keywords.push(token)

      continue
    }

    const trimmedOperand = operand.replace(/^"+|"+$/g, '')

    if (!SEARCH_OPERATORS.includes(name)) {
      throw new ServiceError(
        `Zulip search operator ${name}: is not supported here. Use one of: ${SEARCH_OPERATORS.join(', ')}.`,
      )
    }

    if (name === 'near') {
      if (!/^[0-9]+$/.test(trimmedOperand)) {
        throw new ServiceError('Give near: a message id, for example near:565204.')
      }

      around = Number(trimmedOperand)

      continue
    }

    let entryName = name
    let entryOperand = trimmedOperand

    if (name === 'from' || name === 'sender') {
      entryName = 'sender'
      entryOperand = await sender(credentials, trimmedOperand)
    } else if (name === 'channel') {
      entryName = 'stream'
    }

    const entry = operator(entryName, entryOperand)

    if (negated) {
      entry['negated'] = true
    }

    narrow.push(entry)
  }

  if (keywords.length > 0) {
    narrow.push(operator('search', keywords.join(' ')))
  }

  if (
    narrow.length === 0 &&
    around === null &&
    trimmedAt(args, 'since') === undefined &&
    trimmedAt(args, 'until') === undefined
  ) {
    throw new ServiceError(
      'Give the keywords to search for in query, or filter by channel, topic, sender, since or until.',
    )
  }

  return messages(credentials, narrow, args, around)
}

async function sendMessage(credentials: Credentials, args: unknown): Promise<ToolOutput> {
  const content = trimmedAt(args, 'content')

  if (content === undefined) {
    throw new ServiceError('Give the message in content.')
  }

  const channel = trimmedAt(args, 'channel')
  const direct = people(args, 'direct_to')
  let form: [string, string][]

  if (channel !== undefined && direct.length === 0) {
    const topic = trimmedAt(args, 'topic')

    if (topic === undefined) {
      throw new ServiceError('Give the topic to post under in topic.')
    }

    form = [
      ['type', 'stream'],
      ['to', channel],
      ['topic', topic],
      ['content', content],
    ]
  } else if (channel === undefined && direct.length > 0) {
    form = [
      ['type', 'private'],
      ['to', JSON.stringify(direct)],
      ['content', content],
    ]
  } else {
    throw new ServiceError('Give either channel and topic, or direct_to, not both and not neither.')
  }

  const body = await zulipSend(
    request(credentials, 'POST', 'messages', {
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: encoded(form),
    }),
  )

  return { json: { sent: true, id: at(body, 'id') } }
}

async function callTool(credentials: Credentials, tool: string, args: unknown): Promise<ToolOutput> {
  switch (tool) {
    case 'list_channels': {
      const body = await zulipSend(request(credentials, 'GET', 'users/me/subscriptions'))
      const channels = listAt(body, 'subscriptions').map((channel) => ({
        id: at(channel, 'stream_id'),
        name: at(channel, 'name'),
        description: at(channel, 'description'),
      }))

      return { json: channels }
    }
    case 'get_messages':
      return getMessages(credentials, args)
    case 'search_messages':
      return searchMessages(credentials, args)
    case SEND_MESSAGE:
      return sendMessage(credentials, args)
    default:
      throw new ServiceError(`Zulip has no tool called ${tool}.`)
  }
}

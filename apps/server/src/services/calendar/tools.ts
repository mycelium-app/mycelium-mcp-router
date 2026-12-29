import { at, trimmedAt } from '../../common/values.js'
import type { CallContext, Credentials, ToolDefinition, ToolOutput } from '../service.js'
import { ServiceError } from '../service.js'
import { calendarsOf, calendarJson, chosen, entries, eventUrl, type Calendar } from './discovery.js'
import { createIcs, eventsIn, rangeQuery, updatedIcs } from './ics.js'
import { Failure, failureText, request, type Reply } from './requests.js'
import { attempt, rangeOf, textArgument } from './times.js'

const CONFLICT = 'The event changed on the server since you read it. List it again and retry.'
const READ_ONLY = 'That calendar is read only.'

const range = (what: string) => ({
  type: 'string',
  description: `${what}, as RFC 3339 such as 2026-03-02T09:00:00Z, or a date such as 2026-03-02.`,
})
const calendarProperty = {
  type: 'string',
  description: "The calendar's id or name from list_calendars. Defaults to every calendar.",
}
const eventFields: Record<string, unknown> = {
  summary: { type: 'string', description: "The event's title." },
  start: {
    type: 'string',
    description:
      'When it starts, as RFC 3339, a local date and time such as 2026-03-02T09:00:00 (read in timezone), or a date for an all day event.',
  },
  end: {
    type: 'string',
    description:
      'When it ends, in the same form as start. For an all day event the end date is the day after the last day.',
  },
  all_day: { type: 'boolean', description: 'Whether the event lasts whole days.' },
  location: { type: 'string' },
  description: { type: 'string' },
  timezone: {
    type: 'string',
    description:
      'An IANA time zone such as Europe/London, used to read a start or end that has no offset. Defaults to UTC. Events are stored in UTC.',
  },
}

export const tools: ToolDefinition[] = [
  {
    name: 'list_calendars',
    description: 'List the calendars of the account, with whether each is read only.',
    inputSchema: { type: 'object', properties: {} },
    effect: 'read',
  },
  {
    name: 'list_events',
    description: 'List the events in a date range, with recurring events expanded into their occurrences.',
    inputSchema: {
      type: 'object',
      properties: {
        calendar: calendarProperty,
        start: range('The start of the range'),
        end: range('The end of the range'),
      },
      required: ['start', 'end'],
    },
    effect: 'read',
  },
  {
    name: 'search_events',
    description: 'Find events in a date range whose title, location or description contains the text.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        calendar: calendarProperty,
        start: range('The start of the range'),
        end: range('The end of the range'),
      },
      required: ['query', 'start', 'end'],
    },
    effect: 'read',
  },
  {
    name: 'create_event',
    description: 'Create an event.',
    inputSchema: {
      type: 'object',
      properties: {
        ...eventFields,
        calendar: { type: 'string', description: "The calendar's id or name from list_calendars." },
      },
      required: ['calendar', 'summary', 'start', 'end'],
    },
    effect: 'write',
  },
  {
    name: 'update_event',
    description:
      'Change some properties of an event and leave the rest alone. Needs the href and etag from list_events.',
    inputSchema: {
      type: 'object',
      properties: {
        ...eventFields,
        href: { type: 'string', description: "The event's href from list_events." },
        etag: { type: 'string', description: "The event's etag from list_events." },
      },
      required: ['href', 'etag'],
    },
    effect: 'write',
  },
  {
    name: 'delete_event',
    description: 'Delete an event. Needs the href and etag from list_events.',
    inputSchema: {
      type: 'object',
      properties: { href: { type: 'string' }, etag: { type: 'string' } },
      required: ['href', 'etag'],
    },
    effect: 'delete',
  },
]

function failed(reply: Reply, what: string): string {
  if (reply.status === 412) {
    return CONFLICT
  }

  if (reply.status === 403) {
    return READ_ONLY
  }

  if (reply.status === 404) {
    return 'There is no event at that href. List the events again.'
  }

  return `The calendar server refused to ${what} the event (status ${reply.status}).`
}

function quoted(etag: string): string {
  return etag.startsWith('"') || etag.startsWith('W/') ? etag : `"${etag}"`
}

function matchesQuery(event: unknown, query: string): boolean {
  const needle = query.toLowerCase()

  return ['summary', 'location', 'description'].some((key) => {
    const value = at(event, key)

    return typeof value === 'string' && value.toLowerCase().includes(needle)
  })
}

async function eventsBetween(
  credentials: Credentials,
  calendar: Calendar,
  start: number,
  end: number,
): Promise<unknown[]> {
  const reply = await request(
    credentials,
    'REPORT',
    calendar.href.toString(),
    { depth: '1', 'content-type': 'application/xml; charset=utf-8' },
    rangeQuery(start, end),
  )
  const events: unknown[] = []

  for (const entry of entries(reply.body)) {
    if (entry.data === null) {
      continue
    }

    const href = attempt(() => new URL(entry.href, reply.url).pathname) ?? entry.href

    events.push(...eventsIn(entry.data, calendar.name, href, entry.etag))
  }

  return events
}

async function run(credentials: Credentials, tool: string, args: unknown): Promise<ToolOutput> {
  const calendars = await calendarsOf(credentials)

  switch (tool) {
    case 'list_calendars':
      return { json: calendars.map(calendarJson) }
    case 'list_events':
    case 'search_events': {
      const [start, end] = rangeOf(args)
      const query = tool === 'search_events' ? textArgument(args, 'query') : null
      const given = trimmedAt(args, 'calendar')
      const selected = given === undefined ? calendars : [chosen(calendars, given)]
      const events: unknown[] = []

      for (const calendar of selected) {
        events.push(...(await eventsBetween(credentials, calendar, start, end)))
      }

      return { json: query === null ? events : events.filter((event) => matchesQuery(event, query)) }
    }
    case 'create_event': {
      const calendar = chosen(calendars, textArgument(args, 'calendar'))

      if (calendar.readOnly) {
        throw new ServiceError(READ_ONLY)
      }

      const uid = crypto.randomUUID()
      const ics = createIcs(uid, args)
      const url = new URL(`${uid}.ics`, calendar.href)
      const reply = await request(
        credentials,
        'PUT',
        url.toString(),
        { 'content-type': 'text/calendar; charset=utf-8', 'if-none-match': '*' },
        ics,
      )

      if (![200, 201, 204].includes(reply.status)) {
        throw new ServiceError(failed(reply, 'create'))
      }

      let etag = reply.etag

      if (etag === null) {
        const fetched = await request(credentials, 'GET', url.toString(), {}, null).catch(() => null)

        etag = fetched?.etag ?? null
      }

      return { json: { uid, href: url.pathname, etag, calendar: calendar.name } }
    }
    case 'update_event': {
      const { url, calendar } = eventUrl(calendars, textArgument(args, 'href'))
      const etag = textArgument(args, 'etag')

      if (calendar.readOnly) {
        throw new ServiceError(READ_ONLY)
      }

      const current = await request(credentials, 'GET', url.toString(), {}, null)

      if (current.status !== 200) {
        throw new ServiceError(failed(current, 'read'))
      }

      const ics = updatedIcs(current.body, args)
      const reply = await request(
        credentials,
        'PUT',
        url.toString(),
        { 'content-type': 'text/calendar; charset=utf-8', 'if-match': quoted(etag) },
        ics,
      )

      if (![200, 201, 204].includes(reply.status)) {
        throw new ServiceError(failed(reply, 'change'))
      }

      return { json: { href: url.pathname, etag: reply.etag, calendar: calendar.name } }
    }
    case 'delete_event': {
      const { url, calendar } = eventUrl(calendars, textArgument(args, 'href'))
      const etag = textArgument(args, 'etag')

      if (calendar.readOnly) {
        throw new ServiceError(READ_ONLY)
      }

      const reply = await request(credentials, 'DELETE', url.toString(), { 'if-match': quoted(etag) }, null)

      if (![200, 204].includes(reply.status)) {
        throw new ServiceError(failed(reply, 'delete'))
      }

      return { json: { done: true } }
    }
    default:
      throw new ServiceError(`Calendar has no tool called ${tool}.`)
  }
}

export async function callTool(context: CallContext, tool: string, args: unknown): Promise<ToolOutput> {
  const credentials = context.credentials

  try {
    return await run(credentials, tool, args)
  } catch (error) {
    if (error instanceof Failure) {
      throw new ServiceError(failureText(error, credentials))
    }

    throw error
  }
}

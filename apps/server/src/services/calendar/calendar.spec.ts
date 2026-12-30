import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

import { connectAgent, type TestAgent } from '../../testing/agent.js'
import { startStandIn, type StandIn } from '../../testing/stand-in.js'
import { createTestApp, type TestApp } from '../../testing/test-app.js'
import { calendar } from './calendar.js'
import { entries } from './discovery.js'

const USERNAME = 'sam'
const PASSWORD = 'app-password-1234'
const AUTH = `Basic ${Buffer.from(`${USERNAME}:${PASSWORD}`).toString('base64')}`

const WEEKLY =
  'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//stand-in//EN\r\nBEGIN:VEVENT\r\nUID:sync\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20260302T090000Z\r\nDTEND:20260302T093000Z\r\nRRULE:FREQ=WEEKLY;COUNT=10\r\nSUMMARY:Weekly sync\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'
const LUNCH =
  'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//stand-in//EN\r\nBEGIN:VEVENT\r\nUID:lunch\r\nDTSTAMP:20260101T000000Z\r\nDTSTART:20260304T120000Z\r\nDTEND:20260304T130000Z\r\nSUMMARY:Lunch with Sam\r\nLOCATION:Canteen\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'

type StoredEvent = { ics: string; etag: string }

let calendarNames: { name: string; readOnly: boolean }[] = []
let events: Map<string, StoredEvent> = new Map()
let etagCounter = 0
let wellKnownEmpty = false

let test: TestApp
let standIn: StandIn
let agent: TestAgent

function multistatus(responses: string): string {
  return `<?xml version="1.0" encoding="utf-8"?><d:multistatus xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="http://apple.com/ns/ical/">${responses}</d:multistatus>`
}

function xmlEscape(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

function icsMs(stamp: string): number {
  const match = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(stamp)

  if (match === null) {
    return 0
  }

  return Date.UTC(
    Number(match[1]),
    Number(match[2]) - 1,
    Number(match[3]),
    Number(match[4] ?? 0),
    Number(match[5] ?? 0),
    Number(match[6] ?? 0),
  )
}

function stampOf(ms: number): string {
  const date = new Date(ms)
  const pad = (value: number) => String(value).padStart(2, '0')

  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
}

function expandEvent(ics: string, fromMs: number, toMs: number): string | null {
  const lines = ics
    .replaceAll('\r\n', '\n')
    .split('\n')
    .filter((line) => line !== '')
  const vevent: string[] = []
  let inside = false

  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') {
      inside = true
    }

    if (inside) {
      vevent.push(line)
    }

    if (line === 'END:VEVENT') {
      break
    }
  }

  const valueOf = (line: string) => line.slice(line.indexOf(':') + 1)
  const dtstartLine = vevent.find((line) => line.startsWith('DTSTART'))
  const dtendLine = vevent.find((line) => line.startsWith('DTEND'))
  const rrule = vevent.find((line) => line.startsWith('RRULE:'))?.slice('RRULE:'.length) ?? ''
  const startMs = icsMs(dtstartLine === undefined ? '' : valueOf(dtstartLine))
  const duration = dtendLine === undefined ? 0 : icsMs(valueOf(dtendLine)) - startMs
  const count = /COUNT=(\d+)/.exec(rrule)?.[1]
  const starts: number[] = []

  if (rrule.includes('FREQ=WEEKLY') && count !== undefined) {
    for (let index = 0; index < Number(count); index += 1) {
      starts.push(startMs + index * 7 * 24 * 3600 * 1000)
    }
  } else {
    starts.push(startMs)
  }

  const kept = starts.filter((start) => start < toMs && start + duration > fromMs)

  if (kept.length === 0) {
    return null
  }

  const blocks = kept.map((start) =>
    vevent
      .filter((line) => !line.startsWith('RRULE:'))
      .map((line) => {
        if (line.startsWith('DTSTART') || line.startsWith('DTEND')) {
          if (start === startMs) {
            return line
          }

          const prefix = line.slice(0, line.indexOf(':') + 1)
          const shifted = line.startsWith('DTSTART') ? stampOf(start) : stampOf(start + duration)

          return `${prefix}${shifted}`
        }

        return line
      })
      .join('\r\n'),
  )

  return `BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//stand-in//EN\r\n${blocks.join('\r\n')}\r\nEND:VCALENDAR\r\n`
}

beforeAll(async () => {
  test = await createTestApp({}, { services: [calendar] })
})

beforeEach(async () => {
  calendarNames = [{ name: 'Work', readOnly: false }]
  events = new Map()
  etagCounter = 0
  wellKnownEmpty = false
  await test.clear()
  standIn = await startStandIn((app) => {
    app.use((request, response) => {
      if (request.headers.authorization !== AUTH) {
        response.status(401).end()

        return
      }

      const raw = standIn.seen.at(-1)?.body.toString() ?? ''

      if (request.method === 'PROPFIND') {
        if (raw.includes('current-user-principal')) {
          if (wellKnownEmpty && request.path === '/.well-known/caldav') {
            response.status(207).type('xml').send(multistatus(''))

            return
          }

          response
            .status(207)
            .type('xml')
            .send(
              multistatus(
                '<d:response><d:href>/</d:href><d:propstat><d:prop><d:current-user-principal><d:href>/principals/sam/</d:href></d:current-user-principal></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>',
              ),
            )

          return
        }

        if (raw.includes('calendar-home-set')) {
          response
            .status(207)
            .type('xml')
            .send(
              multistatus(
                '<d:response><d:href>/principals/sam/</d:href><d:propstat><d:prop><c:calendar-home-set><d:href>/calendars/sam/</d:href></c:calendar-home-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>',
              ),
            )

          return
        }

        if (raw.includes('resourcetype')) {
          const responses = calendarNames
            .map(
              (entry) =>
                `<d:response><d:href>/calendars/sam/${entry.name}/</d:href><d:propstat><d:prop><d:resourcetype><c:calendar/></d:resourcetype><d:displayname>${entry.name}</d:displayname><d:current-user-privilege-set><d:privilege><d:${entry.readOnly ? 'read' : 'write'}/></d:privilege></d:current-user-privilege-set></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
            )
            .join('')

          response.status(207).type('xml').send(multistatus(responses))

          return
        }

        response.status(207).type('xml').send(multistatus(''))

        return
      }

      if (request.method === 'REPORT') {
        const fromMs = icsMs(/start="([^"]+)"/.exec(raw)?.[1] ?? '')
        const toMs = icsMs(/end="([^"]+)"/.exec(raw)?.[1] ?? '')
        const responses: string[] = []

        for (const [path, event] of events) {
          if (!path.startsWith(request.path)) {
            continue
          }

          const expanded = expandEvent(event.ics, fromMs, toMs)

          if (expanded === null) {
            continue
          }

          responses.push(
            `<d:response><d:href>${path}</d:href><d:propstat><d:prop><d:getetag>${event.etag}</d:getetag><c:calendar-data>${xmlEscape(expanded)}</c:calendar-data></d:prop><d:status>HTTP/1.1 200 OK</d:status></d:propstat></d:response>`,
          )
        }

        response
          .status(207)
          .type('xml')
          .send(multistatus(responses.join('')))

        return
      }

      if (request.method === 'PUT') {
        const parent = `${request.path.split('/').slice(0, -1).join('/')}/`
        const owner = calendarNames.find((entry) => `/calendars/sam/${entry.name}/` === parent)

        if (owner?.readOnly) {
          response.status(403).end()

          return
        }

        const existing = events.get(request.path)
        const ifNoneMatch = String(request.headers['if-none-match'] ?? '')
        const ifMatch = String(request.headers['if-match'] ?? '')

        if (ifNoneMatch === '*' && existing !== undefined) {
          response.status(412).end()

          return
        }

        if (ifMatch !== '' && (existing === undefined || ifMatch !== existing.etag)) {
          response.status(412).end()

          return
        }

        etagCounter += 1
        const etag = `"etag-${etagCounter}"`

        events.set(request.path, { ics: raw, etag })
        response
          .status(existing === undefined ? 201 : 200)
          .set('etag', etag)
          .end()

        return
      }

      if (request.method === 'GET') {
        const event = events.get(request.path)

        if (event === undefined) {
          response.status(404).end()

          return
        }

        response.status(200).set('etag', event.etag).type('text/calendar').send(event.ics)

        return
      }

      if (request.method === 'DELETE') {
        const parent = `${request.path.split('/').slice(0, -1).join('/')}/`
        const owner = calendarNames.find((entry) => `/calendars/sam/${entry.name}/` === parent)

        if (owner?.readOnly) {
          response.status(403).end()

          return
        }

        const ifMatch = String(request.headers['if-match'] ?? '')
        const existing = events.get(request.path)

        if (ifMatch !== '' && (existing === undefined || ifMatch !== existing.etag)) {
          response.status(412).end()

          return
        }

        events.delete(request.path)
        response.status(204).end()

        return
      }

      response.status(405).end()
    })
  })
  agent = await connectAgent(test)
  await test.sam
    .post('/api/accounts', {
      kind: 'caldav',
      name: 'Calendar',
      address: standIn.url,
      account: USERNAME,
      secret: PASSWORD,
      settings: {},
    })
    .expect(201)
})

afterEach(async () => {
  await agent.close()
  await standIn.close()
})

afterAll(() => test.close())

async function call(tool: string, args: Record<string, unknown> = {}) {
  return agent.call(`calendar__${tool}`, args)
}

function seen(method: string) {
  return standIn.seen.filter((request) => request.method === method)
}

function addAccount(name: string, address: string, secret: string) {
  return test.sam.post('/api/accounts', {
    kind: 'caldav',
    name,
    address,
    account: USERNAME,
    secret,
    settings: {},
  })
}

describe('calendar', () => {
  it('discovers through the well-known address and stores the home without returning the password', async () => {
    const created = await addAccount('Main', standIn.url, PASSWORD).expect(201)

    expect(created.body.settings).toMatchObject({
      principal: `${standIn.url}/principals/sam/`,
      calendar_home: `${standIn.url}/calendars/sam/`,
    })
    expect(created.body.found).toEqual({
      facts: [],
      items: [{ name: 'Work', note: null }],
      username: USERNAME,
      calendars: [{ name: 'Work', read_only: false }],
    })

    const listed = await test.sam.get('/api/accounts').expect(200)

    expect(listed.text).not.toContain(PASSWORD)
  })

  it('follows a well-known redirect to another origin without a login, then retries there with one', async () => {
    const front = await startStandIn((app) => {
      app.use((_request, response) => {
        response.status(301).set('location', standIn.url).end()
      })
    })

    const created = await addAccount('Front', front.url, PASSWORD).expect(201)

    expect(created.body.settings.calendar_home).toBe(`${standIn.url}/calendars/sam/`)
    expect(front.seen).toHaveLength(1)
    expect(front.seen[0]?.path).toBe('/.well-known/caldav')
    expect(front.seen[0]?.headers.authorization).toBe(AUTH)

    const targetRoot = standIn.seen.filter((request) => request.path === '/')

    expect(targetRoot).toHaveLength(2)
    expect(targetRoot[0]?.headers.authorization).toBeUndefined()
    expect(targetRoot[1]?.headers.authorization).toBe(AUTH)

    await front.close()
  })

  it('discovers from the base address when well-known holds no principal', async () => {
    wellKnownEmpty = true

    const created = await addAccount('Base', standIn.url, PASSWORD).expect(201)

    expect(created.body.settings.principal).toBe(`${standIn.url}/principals/sam/`)
    expect(standIn.seen.some((request) => request.method === 'PROPFIND' && request.path === '/')).toBe(true)
  })

  it('refuses a wrong app password on secret and never shows it', async () => {
    const refused = await addAccount('Wrong', standIn.url, 'wrong').expect(400)

    expect(refused.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'secret',
          message:
            '127.0.0.1 did not accept the username or app password. Check them, or create a new app password.',
        },
      ],
    })
    expect(refused.text).not.toContain('wrong')
  })

  it('refuses an account with no calendars and an unreachable address, both on address', async () => {
    calendarNames = []
    const empty = await addAccount('Empty', standIn.url, PASSWORD).expect(400)

    expect(empty.body.errors[0]).toMatchObject({ field: 'address' })
    expect(empty.body.errors[0].message).toContain('found no calendars for sam')

    const far = await addAccount('Far', 'http://127.0.0.1:9', PASSWORD).expect(400)

    expect(far.body).toMatchObject({ code: 'service_refused', errors: [{ field: 'address' }] })
    expect(far.body.errors[0].message).toMatch(/^Could not reach 127\.0\.0\.1: /)
  })

  it('refuses an address that redirects too many times', async () => {
    const loop = await startStandIn((app) => {
      app.use((_request, response) => {
        response.status(301).set('location', '/loop').end()
      })
    })

    const refused = await addAccount('Loop', loop.url, PASSWORD).expect(400)

    expect(refused.body.errors[0]).toMatchObject({ field: 'address' })
    expect(refused.body.errors[0].message).toContain('it redirected too many times')
    expect(loop.seen).toHaveLength(6)

    await loop.close()
  })

  it('lists calendars from the stored home and lists events in a range with a recurrence expanded', async () => {
    events.set('/calendars/sam/Work/sync.ics', { ics: WEEKLY, etag: '"etag-s1"' })
    events.set('/calendars/sam/Work/lunch.ics', { ics: LUNCH, etag: '"etag-s2"' })

    const before = standIn.seen.length
    const calendars = await call('list_calendars')

    expect(calendars.json).toEqual([
      { id: '/calendars/sam/Work/', name: 'Work', colour: null, read_only: false },
    ])

    const during = standIn.seen.slice(before)

    expect(
      during.some((request) => request.method === 'PROPFIND' && request.path === '/calendars/sam/'),
    ).toBe(true)
    expect(during.some((request) => request.path === '/.well-known/caldav')).toBe(false)

    const listed = await call('list_events', { start: '2026-03-01T00:00:00Z', end: '2026-03-22T00:00:00Z' })
    const rows = listed.json as Record<string, unknown>[]
    const occurrences = rows.filter((event) => event['summary'] === 'Weekly sync')

    expect(occurrences).toHaveLength(3)
    expect(occurrences[1]?.['start']).toBe('2026-03-09T09:00:00Z')
    expect(rows).toHaveLength(4)
  })

  it('searches title, location and description within the range only', async () => {
    events.set('/calendars/sam/Work/lunch.ics', { ics: LUNCH, etag: '"etag-s2"' })

    const byLocation = await call('search_events', {
      query: 'canteen',
      start: '2026-03-01',
      end: '2026-03-31',
    })
    const outside = await call('search_events', { query: 'canteen', start: '2026-04-01', end: '2026-04-30' })
    const unrelated = await call('search_events', {
      query: 'dentist',
      start: '2026-03-01',
      end: '2026-03-31',
    })

    expect((byLocation.json as unknown[]).length).toBe(1)
    expect((byLocation.json as Record<string, unknown>[])[0]?.['summary']).toBe('Lunch with Sam')
    expect(outside.json).toEqual([])
    expect(unrelated.json).toEqual([])
  })

  it('creates, changes and deletes an event, and a stale etag is a conflict', async () => {
    const range = { start: '2026-05-01', end: '2026-05-31' }
    const created = await call('create_event', {
      calendar: 'Work',
      summary: 'Dentist',
      start: '2026-05-04T09:00:00',
      end: '2026-05-04T10:00:00',
      timezone: 'Europe/London',
      location: 'High Street',
    })

    expect(created.isError).toBe(false)
    expect(JSON.stringify(created)).not.toContain(PASSWORD)

    const createdJson = created.json as Record<string, unknown>
    const createPut = seen('PUT').at(-1)

    expect(createPut?.headers['if-none-match']).toBe('*')
    expect(createPut?.body.toString()).toContain('DTSTART:20260504T080000Z')
    expect(createPut?.body.toString()).toContain('SUMMARY:Dentist')
    expect(createPut?.body.toString()).toContain('LOCATION:High Street')

    const listed = await call('list_events', range)
    const rows = listed.json as Record<string, unknown>[]

    expect(rows[0]?.['summary']).toBe('Dentist')
    expect(rows[0]?.['start']).toBe('2026-05-04T08:00:00Z')
    expect(rows[0]?.['href']).toBe(createdJson['href'])

    const changed = await call('update_event', {
      href: createdJson['href'],
      etag: createdJson['etag'],
      summary: 'Dentist (moved)',
    })

    expect(changed.isError).toBe(false)

    const updatePut = seen('PUT').at(-1)

    expect(updatePut?.headers['if-match']).toBe(createdJson['etag'])
    expect(updatePut?.body.toString()).toContain('SUMMARY:Dentist (moved)')
    expect(updatePut?.body.toString()).toContain('LOCATION:High Street')

    const after = await call('list_events', range)
    const afterRows = after.json as Record<string, unknown>[]

    expect(afterRows[0]?.['summary']).toBe('Dentist (moved)')
    expect(afterRows[0]?.['location']).toBe('High Street')
    expect(afterRows[0]?.['start']).toBe('2026-05-04T08:00:00Z')

    const stale = await call('update_event', {
      href: createdJson['href'],
      etag: createdJson['etag'],
      summary: 'Again',
    })

    expect(stale.isError).toBe(true)
    expect(stale.text).toBe('The event changed on the server since you read it. List it again and retry.')

    const staleDelete = await call('delete_event', { href: createdJson['href'], etag: createdJson['etag'] })

    expect(staleDelete.isError).toBe(true)

    const deleted = await call('delete_event', { href: afterRows[0]?.['href'], etag: afterRows[0]?.['etag'] })

    expect(deleted.isError).toBe(false)
    expect(deleted.json).toEqual({ done: true })

    const gone = await call('list_events', range)

    expect(gone.json).toEqual([])
  })

  it('reads a folded line, an escaped comma and a TZID back correctly', async () => {
    const folded =
      'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:fold\r\nDTSTAMP:20260101T000000Z\r\n' +
      'DTSTART;TZID=Europe/London:20260704T120000\r\nDTEND;TZID=Europe/London:20260704T130000\r\n' +
      'SUMMARY:Planning\\, review with the whole team about the roadmap and even more\r\n details here\r\n' +
      'END:VEVENT\r\nEND:VCALENDAR\r\n'

    events.set('/calendars/sam/Work/fold.ics', { ics: folded, etag: '"etag-f1"' })

    const listed = await call('list_events', { start: '2026-07-01T00:00:00Z', end: '2026-08-01T00:00:00Z' })
    const rows = listed.json as Record<string, unknown>[]

    expect(rows).toHaveLength(1)
    expect(rows[0]?.['start']).toBe('2026-07-04T12:00:00+01:00')
    expect(rows[0]?.['summary']).toBe(
      'Planning, review with the whole team about the roadmap and even moredetails here',
    )
    expect(JSON.stringify(rows[0])).not.toContain('\\,')
  })

  it('leaves unknown properties and alarms alone on update', async () => {
    const withAlarm =
      'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:alarm\r\nDTSTAMP:20260101T000000Z\r\n' +
      'DTSTART:20260504T080000Z\r\nDTEND:20260504T090000Z\r\nSUMMARY:Old\r\nX-CUSTOM:keepme\r\n' +
      'BEGIN:VALARM\r\nTRIGGER:-PT15M\r\nACTION:DISPLAY\r\nEND:VALARM\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n'

    events.set('/calendars/sam/Work/alarm.ics', { ics: withAlarm, etag: '"etag-a1"' })

    const changed = await call('update_event', {
      href: '/calendars/sam/Work/alarm.ics',
      etag: '"etag-a1"',
      summary: 'New',
    })

    expect(changed.isError).toBe(false)

    const body = seen('PUT').at(-1)?.body.toString() ?? ''

    expect(body).toContain('SUMMARY:New')
    expect(body).toContain('X-CUSTOM:keepme')
    expect(body).toContain('BEGIN:VALARM')
    expect(body).toContain('TRIGGER:-PT15M')
    expect(body).not.toContain('SUMMARY:Old')
  })

  it.each([
    ['in UTC', '2026-05-04T08:00:00Z', undefined],
    ['with an offset', '2026-05-04T09:00:00+01:00', undefined],
    ['local to a zone', '2026-05-04T09:00:00', 'Europe/London'],
    ['local without a zone', '2026-05-04T08:00', undefined],
  ])('writes a start %s as that instant', async (_, start, timezone) => {
    const end = '2026-05-04T20:00:00Z'
    const created = await call('create_event', { calendar: 'Work', summary: 'Forms', start, end, timezone })

    expect(created.isError).toBe(false)
    expect(seen('PUT').at(-1)?.body.toString()).toContain('DTSTART:20260504T080000Z')
  })

  it('logs nothing of a reply that is not well formed', async () => {
    const logged = vi.spyOn(console, 'error')
    const warned = vi.spyOn(console, 'warn')

    expect(entries('<response><href>/private</oops></response>')).toEqual([])
    expect(entries('<response><href>&private;</href></response>')).toEqual([])
    expect(logged).not.toHaveBeenCalled()
    expect(warned).not.toHaveBeenCalled()
  })

  it('refuses a local time that does not exist in the zone', async () => {
    const result = await call('create_event', {
      calendar: 'Work',
      summary: 'Gap',
      start: '2026-03-29T01:30:00',
      end: '2026-03-29T02:30:00',
      timezone: 'Europe/London',
    })

    expect(result.isError).toBe(true)
    expect(result.text).toBe('2026-03-29T01:30:00 does not exist in Europe/London.')
    expect(seen('PUT')).toHaveLength(0)
  })

  it('creates an all day event with the end date as the day after the last day', async () => {
    const created = await call('create_event', {
      calendar: 'Work',
      summary: 'Away',
      start: '2026-05-04',
      end: '2026-05-04',
      all_day: true,
    })

    expect(created.isError).toBe(false)

    const body = seen('PUT').at(-1)?.body.toString() ?? ''

    expect(body).toContain('DTSTART;VALUE=DATE:20260504')
    expect(body).toContain('DTEND;VALUE=DATE:20260505')

    const listed = await call('list_events', { start: '2026-05-01', end: '2026-05-31' })
    const rows = listed.json as Record<string, unknown>[]

    expect(rows[0]?.['all_day']).toBe(true)
    expect(rows[0]?.['start']).toBe('2026-05-04')
  })

  it('marks a calendar without write rights read only and refuses writes to it', async () => {
    calendarNames = [
      { name: 'Work', readOnly: false },
      { name: 'Archive', readOnly: true },
    ]
    const created = await addAccount('Second', standIn.url, PASSWORD).expect(201)

    expect(created.body.found).toEqual({
      facts: [],
      items: [
        { name: 'Work', note: null },
        { name: 'Archive', note: 'Read only' },
      ],
      username: USERNAME,
      calendars: [
        { name: 'Work', read_only: false },
        { name: 'Archive', read_only: true },
      ],
    })

    const result = await call('create_event', {
      calendar: 'Archive',
      summary: 'X',
      start: '2026-05-04T09:00:00Z',
      end: '2026-05-04T10:00:00Z',
    })

    expect(result.isError).toBe(true)
    expect(result.text).toBe('That calendar is read only.')
    expect(seen('PUT')).toHaveLength(0)
  })

  it('refuses an event href outside the account calendars before the event request', async () => {
    const result = await call('delete_event', { href: '/elsewhere/thing.ics', etag: '"e1"' })

    expect(result.isError).toBe(true)
    expect(result.text).toBe("/elsewhere/thing.ics is not in one of the account's calendars.")
    expect(seen('DELETE')).toHaveLength(0)
  })

  it('names a missing calendar and a backwards range', async () => {
    const missing = await call('list_events', { calendar: 'Nope', start: '2026-03-01', end: '2026-03-31' })

    expect(missing.isError).toBe(true)
    expect(missing.text).toBe('There is no calendar called Nope. Use list_calendars to see the calendars.')

    const backwards = await call('list_events', { start: '2026-03-31', end: '2026-03-01' })

    expect(backwards.isError).toBe(true)
    expect(backwards.text).toBe('The end of the range must be after the start.')
  })
})

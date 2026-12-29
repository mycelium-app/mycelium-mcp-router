import { at, textAt } from '../../common/values.js'
import { ServiceError } from '../service.js'
import type { When } from './times.js'
import { icsStamp, nowMs, spanOf, textArgument, timeJson } from './times.js'

const FOLD_AT = 73

export type IcsLine = { name: string; parameters: [string, string][]; value: string }

export function unfold(ics: string): string[] {
  const lines: string[] = []

  for (const line of ics.replaceAll('\r\n', '\n').split('\n')) {
    const continuation = line.startsWith(' ') ? line.slice(1) : line.startsWith('\t') ? line.slice(1) : null

    if (continuation !== null && lines.length > 0) {
      lines[lines.length - 1] += continuation
    } else {
      lines.push(line)
    }
  }

  return lines.filter((line) => line !== '')
}

export function fold(line: string): string {
  const characters = [...line]
  const chunks: string[] = []

  for (let index = 0; index < characters.length; index += FOLD_AT) {
    chunks.push(characters.slice(index, index + FOLD_AT).join(''))
  }

  return chunks.join('\r\n ')
}

export function unescape(value: string): string {
  let out = ''
  let index = 0

  while (index < value.length) {
    const character = value[index]

    if (character === '\\') {
      const next = value[index + 1]

      if (next !== undefined) {
        out += next === 'n' || next === 'N' ? '\n' : next
        index += 2
      } else {
        index += 1
      }
    } else {
      out += character
      index += 1
    }
  }

  return out
}

export function escape(value: string): string {
  return value
    .replaceAll('\\', '\\\\')
    .replaceAll(';', '\\;')
    .replaceAll(',', '\\,')
    .replaceAll('\r\n', '\\n')
    .replaceAll('\n', '\\n')
}

export function splitLine(line: string): IcsLine {
  const mark = line.indexOf(':')
  const head = mark < 0 ? line : line.slice(0, mark)
  const value = mark < 0 ? '' : line.slice(mark + 1)
  const parts = head.split(';')
  const parameters: [string, string][] = []

  for (const part of parts.slice(1)) {
    const eq = part.indexOf('=')

    if (eq >= 0) {
      parameters.push([part.slice(0, eq).toUpperCase(), part.slice(eq + 1).replace(/^"+|"+$/g, '')])
    }
  }

  return { name: (parts[0] ?? '').toUpperCase(), parameters, value }
}

export function eventsIn(
  ics: string,
  calendar: string,
  href: string,
  etag: string | null,
): Record<string, unknown>[] {
  const events: Record<string, unknown>[] = []
  let current: Record<string, unknown> | null = null
  let nested = 0

  for (const line of unfold(ics)) {
    const { name, parameters, value } = splitLine(line)

    if (name === 'BEGIN' && value === 'VEVENT' && current === null) {
      current = { href, etag, calendar, all_day: false }
    } else if (name === 'END' && value === 'VEVENT' && current !== null) {
      events.push(current)
      current = null
    } else if (name === 'BEGIN' && current !== null) {
      nested += 1
    } else if (name === 'END' && current !== null) {
      nested -= 1
    } else if (current !== null && nested === 0) {
      if (name === 'UID') {
        current['uid'] = value
      } else if (name === 'SUMMARY') {
        current['summary'] = unescape(value)
      } else if (name === 'LOCATION') {
        current['location'] = unescape(value)
      } else if (name === 'DESCRIPTION') {
        current['description'] = unescape(value)
      } else if (name === 'RRULE') {
        current['recurrence'] = value
      } else if (name === 'DTSTART') {
        const [start, allDay] = timeJson(value, parameters)

        current['start'] = start
        current['all_day'] = allDay
      } else if (name === 'DTEND') {
        current['end'] = timeJson(value, parameters)[0]
      }
    }
  }

  return events
}

export function whenLine(name: string, when: When): string {
  if (when.kind === 'date') {
    return `${name};VALUE=DATE:${when.date.toString().replaceAll('-', '')}`
  }

  return `${name}:${icsStamp(when.ms)}`
}

export function createIcs(uid: string, args: unknown): string {
  const [start, end] = spanOf(args)
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Mycelium//Calendar//EN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${icsStamp(nowMs())}`,
    whenLine('DTSTART', start),
    whenLine('DTEND', end),
    `SUMMARY:${escape(textArgument(args, 'summary'))}`,
  ]

  for (const [key, name] of [
    ['location', 'LOCATION'],
    ['description', 'DESCRIPTION'],
  ] as const) {
    const value = textAt(args, key)

    if (value !== undefined && value !== '') {
      lines.push(`${name}:${escape(value)}`)
    }
  }

  lines.push('END:VEVENT')
  lines.push('END:VCALENDAR')

  return `${lines.map(fold).join('\r\n')}\r\n`
}

export function updatedIcs(ics: string, args: unknown): string {
  const lines = unfold(ics)
  const begin = lines.indexOf('BEGIN:VEVENT')

  if (begin < 0) {
    throw new ServiceError('The server returned no event at that href.')
  }

  let end = lines.indexOf('END:VEVENT', begin)

  if (end < 0) {
    throw new ServiceError('The event on the server is malformed.')
  }

  const set = (names: string[], replacement: string | null): void => {
    let depth = 0
    let index = begin + 1

    while (index < end) {
      const { name, value } = splitLine(lines[index] ?? '')

      if (name === 'BEGIN') {
        depth += 1
      } else if (name === 'END' && value !== 'VEVENT') {
        depth -= 1
      } else if (depth === 0 && names.includes(name)) {
        lines.splice(index, 1)
        end -= 1
        continue
      }

      index += 1
    }

    if (replacement !== null) {
      lines.splice(end, 0, replacement)
      end += 1
    }
  }

  const summary = textAt(args, 'summary')

  if (summary !== undefined) {
    set(['SUMMARY'], `SUMMARY:${escape(summary)}`)
  }

  for (const [key, name] of [
    ['location', 'LOCATION'],
    ['description', 'DESCRIPTION'],
  ] as const) {
    const value = textAt(args, key)

    if (value !== undefined) {
      set([name], value === '' ? null : `${name}:${escape(value)}`)
    }
  }

  const changesTime =
    typeof at(args, 'start') === 'string' ||
    typeof at(args, 'end') === 'string' ||
    typeof at(args, 'all_day') === 'boolean'

  if (changesTime) {
    let span: [When, When]

    try {
      span = spanOf(args)
    } catch (error) {
      if (error instanceof ServiceError && error.message.startsWith('Give the')) {
        throw new ServiceError('Give both start and end to change when the event happens.')
      }

      throw error
    }

    set(['DTSTART'], whenLine('DTSTART', span[0]))
    set(['DTEND', 'DURATION'], whenLine('DTEND', span[1]))
  }

  return `${lines.map(fold).join('\r\n')}\r\n`
}

export function rangeQuery(start: number, end: number): string {
  const from = icsStamp(start)
  const to = icsStamp(end)

  return `<c:calendar-query xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><d:getetag/><c:calendar-data><c:expand start="${from}" end="${to}"/></c:calendar-data></d:prop><c:filter><c:comp-filter name="VCALENDAR"><c:comp-filter name="VEVENT"><c:time-range start="${from}" end="${to}"/></c:comp-filter></c:comp-filter></c:filter></c:calendar-query>`
}

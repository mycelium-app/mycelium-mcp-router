import { Temporal } from 'temporal-polyfill'

import { booleanAt, textAt, trimmedAt } from '../../common/values.js'
import { ServiceError } from '../service.js'

export type When = { kind: 'date'; date: Temporal.PlainDate } | { kind: 'instant'; ms: number }

export function attempt<T>(work: () => T): T | null {
  try {
    return work()
  } catch {
    return null
  }
}

export function textArgument(args: unknown, key: string): string {
  const value = trimmedAt(args, key)

  if (value === undefined) {
    throw new ServiceError(`Give the ${key}.`)
  }

  return value
}

export function parseWhen(givenRaw: string, timezone: string | undefined): When {
  const given = givenRaw.trim()
  const asDate = /^\d{4}-\d{1,2}-\d{1,2}$/.test(given) ? attempt(() => Temporal.PlainDate.from(given)) : null

  if (asDate !== null) {
    return { kind: 'date', date: asDate }
  }

  const asInstant = attempt(() => Temporal.Instant.from(given))

  if (asInstant !== null) {
    return { kind: 'instant', ms: asInstant.epochMilliseconds }
  }

  const local = attempt(() => Temporal.PlainDateTime.from(given))

  if (local === null) {
    throw new ServiceError(
      `${given} is not a date or time. Use RFC 3339, such as 2026-03-02T09:00:00Z, or a date such as 2026-03-02.`,
    )
  }

  const zone = timezone?.trim() ?? ''

  if (zone === '') {
    return { kind: 'instant', ms: local.toZonedDateTime('UTC').epochMilliseconds }
  }

  const resolved = attempt(() => local.toZonedDateTime(zone, { disambiguation: 'earlier' }))

  if (resolved === null) {
    throw new ServiceError(`${zone} is not a time zone name such as Europe/London.`)
  }

  if (!resolved.toPlainDateTime().equals(local)) {
    throw new ServiceError(`${given} does not exist in ${zone}.`)
  }

  return { kind: 'instant', ms: resolved.epochMilliseconds }
}

export function instantOf(when: When): number {
  return when.kind === 'date' ? when.date.toZonedDateTime('UTC').epochMilliseconds : when.ms
}

export function plainDateOf(ms: number): Temporal.PlainDate {
  const date = new Date(ms)

  return new Temporal.PlainDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate())
}

function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function rfc3339(ms: number): string {
  return new Date(ms).toISOString().replace(/\.\d+Z$/, 'Z')
}

export function icsStamp(ms: number): string {
  const date = new Date(ms)

  return `${date.getUTCFullYear()}${pad(date.getUTCMonth() + 1)}${pad(date.getUTCDate())}T${pad(date.getUTCHours())}${pad(date.getUTCMinutes())}${pad(date.getUTCSeconds())}Z`
}

export function nowMs(): number {
  return Temporal.Now.instant().epochMilliseconds
}

function parseIcsDate(value: string): Temporal.PlainDate | null {
  const match = /^(\d{4})(\d{2})(\d{2})$/.exec(value)

  if (match === null) {
    return null
  }

  return attempt(() => new Temporal.PlainDate(Number(match[1]), Number(match[2]), Number(match[3])))
}

function parseIcsDateTime(value: string): Temporal.PlainDateTime | null {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})$/.exec(value)

  if (match === null) {
    return null
  }

  return attempt(
    () =>
      new Temporal.PlainDateTime(
        Number(match[1]),
        Number(match[2]),
        Number(match[3]),
        Number(match[4]),
        Number(match[5]),
        Number(match[6]),
      ),
  )
}

function plainDateTimeText(local: Temporal.PlainDateTime): string {
  return `${local.year}-${pad(local.month)}-${pad(local.day)}T${pad(local.hour)}:${pad(local.minute)}:${pad(local.second)}`
}

export function timeJson(value: string, parameters: [string, string][]): [unknown, boolean] {
  const allDay = parameters.some(([key, entry]) => key === 'VALUE' && entry === 'DATE') || value.length === 8

  if (allDay) {
    const date = parseIcsDate(value)

    return [date === null ? value : date.toString(), true]
  }

  const local = parseIcsDateTime(value.replace(/Z+$/, ''))

  if (local === null) {
    return [value, false]
  }

  if (value.endsWith('Z')) {
    return [rfc3339(local.toZonedDateTime('UTC').epochMilliseconds), false]
  }

  const zone = parameters.find(([key]) => key === 'TZID')?.[1]
  const resolved =
    zone === undefined ? null : attempt(() => local.toZonedDateTime(zone, { disambiguation: 'earlier' }))

  if (resolved !== null && resolved.toPlainDateTime().equals(local)) {
    return [`${plainDateTimeText(local)}${resolved.offset === '+00:00' ? 'Z' : resolved.offset}`, false]
  }

  return [plainDateTimeText(local), false]
}

export function rangeOf(args: unknown): [number, number] {
  const timezone = textAt(args, 'timezone')
  const start = instantOf(parseWhen(textArgument(args, 'start'), timezone))
  const end = instantOf(parseWhen(textArgument(args, 'end'), timezone))

  if (end <= start) {
    throw new ServiceError('The end of the range must be after the start.')
  }

  return [start, end]
}

export function spanOf(args: unknown): [When, When] {
  const timezone = textAt(args, 'timezone')
  const allDay = booleanAt(args, 'all_day') ?? false
  const start = parseWhen(textArgument(args, 'start'), timezone)
  const end = parseWhen(textArgument(args, 'end'), timezone)

  if (allDay) {
    const first = plainDateOf(instantOf(start))
    const lastGiven = plainDateOf(instantOf(end))
    const last = lastGiven.toString() > first.toString() ? lastGiven : first.add({ days: 1 })

    return [
      { kind: 'date', date: first },
      { kind: 'date', date: last },
    ]
  }

  if (instantOf(end) <= instantOf(start)) {
    throw new ServiceError('The event must end after it starts.')
  }

  return [start, end]
}

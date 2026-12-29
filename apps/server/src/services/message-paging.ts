import { clamp } from '../common/values.js'

export const MOST_MESSAGES = 500
export const PAGE_SIZE = 100
export const MOST_PAGES = 10

export type Direction = 'backward' | 'forward'

export type Gathered = { messages: unknown[]; exhausted: boolean; cursor: string | null }

export type Collected = { messages: unknown[]; coverage: unknown }

function compare(left: string, right: string): number {
  const byLength = [...left].length - [...right].length

  if (byLength !== 0) {
    return byLength
  }

  return left < right ? -1 : left > right ? 1 : 0
}

export function totalLimit(asked: number | undefined, defaultLimit: number): number {
  return clamp(asked ?? defaultLimit, 1, MOST_MESSAGES)
}

export function coverage(
  returned: number,
  oldestId: string | null,
  newestId: string | null,
  foundOldest: boolean,
  foundNewest: boolean,
  next: string | null,
): unknown {
  return {
    returned,
    found_oldest: foundOldest,
    found_newest: foundNewest,
    oldest_id: oldestId,
    newest_id: newestId,
    next,
  }
}

export async function gather(
  total: number,
  pageSize: number,
  start: string | null,
  fetchPage: (size: number, cursor: string | null) => Promise<unknown[]>,
  advance: (messages: unknown[], count: number) => string | null,
): Promise<Gathered> {
  const messages: unknown[] = []
  let cursor = start
  let exhausted = false

  for (let page = 0; page < MOST_PAGES; page++) {
    const size = Math.min(total - messages.length, pageSize)
    const fetched = await fetchPage(size, cursor)
    const short = fetched.length < size

    messages.push(...fetched)

    if (short) {
      exhausted = true

      break
    }

    cursor = advance(messages, messages.length)

    if (messages.length >= total) {
      break
    }
  }

  return { messages, exhausted, cursor }
}

export async function collect(
  total: number,
  direction: Direction,
  start: string | null,
  idOf: (message: unknown) => string | null,
  fetchPage: (size: number, cursor: string | null) => Promise<unknown[]>,
): Promise<Collected> {
  const startedAtNewest = direction === 'backward' && start === null
  const gathered = await gather(total, PAGE_SIZE, start, fetchPage, (messages) =>
    edge(messages, direction, idOf),
  )
  const sorted = [...gathered.messages]

  sorted.sort((left, right) => compare(idOf(left) ?? '', idOf(right) ?? ''))

  const messages: unknown[] = []

  for (const message of sorted) {
    const previous = messages[messages.length - 1]

    if (previous === undefined || idOf(previous) !== idOf(message)) {
      messages.push(message)
    }
  }

  const oldestId = messages.length > 0 ? idOf(messages[0]) : null
  const newestId = messages.length > 0 ? idOf(messages[messages.length - 1]) : null
  const foundOldest = direction === 'backward' && gathered.exhausted
  const foundNewest = startedAtNewest || (direction === 'forward' && gathered.exhausted)
  let next: string | null = null

  if (!gathered.exhausted) {
    next = direction === 'backward' ? oldestId : newestId
  }

  return { messages, coverage: coverage(messages.length, oldestId, newestId, foundOldest, foundNewest, next) }
}

function edge(
  messages: unknown[],
  direction: Direction,
  idOf: (message: unknown) => string | null,
): string | null {
  let chosen: string | null = null

  for (const message of messages) {
    const id = idOf(message)

    if (id === null) {
      continue
    }

    if (chosen === null || (direction === 'backward' ? compare(id, chosen) < 0 : compare(id, chosen) >= 0)) {
      chosen = id
    }
  }

  return chosen
}

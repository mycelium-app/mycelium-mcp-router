import { DOMParser, type Document, type Element, type Node } from '@xmldom/xmldom'

import { textAt } from '../../common/values.js'
import { ServiceError, type Credentials } from '../service.js'
import { Failure, propfind } from './requests.js'
import { attempt } from './times.js'

const PRINCIPAL_QUERY = '<d:propfind xmlns:d="DAV:"><d:prop><d:current-user-principal/></d:prop></d:propfind>'
const HOME_QUERY =
  '<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav"><d:prop><c:calendar-home-set/></d:prop></d:propfind>'
const COLLECTIONS_QUERY =
  '<d:propfind xmlns:d="DAV:" xmlns:a="http://apple.com/ns/ical/"><d:prop><d:resourcetype/><d:displayname/><a:calendar-color/><d:current-user-privilege-set/></d:prop></d:propfind>'

export type Calendar = { href: URL; name: string; colour: string | null; readOnly: boolean }

export type Entry = {
  href: string
  principal: string | null
  home: string | null
  isCalendar: boolean
  name: string | null
  colour: string | null
  privileges: string[] | null
  etag: string | null
  data: string | null
}

function isNamed(node: Node, name: string): boolean {
  return node.nodeType === 1 && (node as Element).localName === name
}

function elementChildren(node: Node): Element[] {
  const out: Element[] = []

  for (let child = node.firstChild; child !== null; child = child.nextSibling) {
    if (child.nodeType === 1) {
      out.push(child as Element)
    }
  }

  return out
}

function descendantsOf(node: Node): Element[] {
  return Array.from(
    (node as unknown as { getElementsByTagName: (name: string) => ArrayLike<Element> }).getElementsByTagName(
      '*',
    ),
  )
}

function textOf(node: Node): string | null {
  const text = node.textContent?.trim() ?? ''

  return text === '' ? null : text
}

function hrefUnder(node: Node): string | null {
  const found = descendantsOf(node).find((child) => isNamed(child, 'href'))

  return found === undefined ? null : textOf(found)
}

function refuseBroken(level: 'warning' | 'error' | 'fatalError'): void {
  if (level !== 'warning') {
    throw new Error('The reply is not well formed.')
  }
}

export function entries(body: string): Entry[] {
  let parsed: Document

  try {
    parsed = new DOMParser({ onError: refuseBroken }).parseFromString(body, 'text/xml')
  } catch {
    return []
  }

  if (parsed.doctype !== null) {
    return []
  }

  return descendantsOf(parsed)
    .filter((node) => isNamed(node, 'response'))
    .map((response) => {
      const entry: Entry = {
        href: '',
        principal: null,
        home: null,
        isCalendar: false,
        name: null,
        colour: null,
        privileges: null,
        etag: null,
        data: null,
      }
      const hrefNode = elementChildren(response).find((child) => isNamed(child, 'href'))

      entry.href = hrefNode === undefined ? '' : (textOf(hrefNode) ?? '')

      for (const propstat of elementChildren(response).filter((child) => isNamed(child, 'propstat'))) {
        const status = elementChildren(propstat).find((child) => isNamed(child, 'status'))
        const accepted = status === undefined || (textOf(status) ?? '').includes(' 200')

        if (!accepted) {
          continue
        }

        for (const node of descendantsOf(propstat)) {
          const localName = (node as Element).localName ?? ''

          if (localName === 'current-user-principal') {
            entry.principal = hrefUnder(node)
          } else if (localName === 'calendar-home-set') {
            entry.home = hrefUnder(node)
          } else if (localName === 'resourcetype') {
            entry.isCalendar = elementChildren(node).some((child) => isNamed(child, 'calendar'))
          } else if (localName === 'displayname') {
            entry.name = textOf(node)
          } else if (localName === 'calendar-color') {
            entry.colour = textOf(node)
          } else if (localName === 'current-user-privilege-set') {
            entry.privileges = descendantsOf(node)
              .filter((child) => child.parentNode !== null && isNamed(child.parentNode, 'privilege'))
              .map((child) => (child as Element).localName ?? '')
          } else if (localName === 'getetag') {
            entry.etag = textOf(node)
          } else if (localName === 'calendar-data') {
            entry.data = node.textContent ?? null
          }
        }
      }

      return entry
    })
}

export function calendarsIn(body: string, base: string): Calendar[] {
  const out: Calendar[] = []

  for (const entry of entries(body)) {
    if (!entry.isCalendar) {
      continue
    }

    const href = attempt(() => new URL(entry.href, base))

    if (href === null) {
      continue
    }

    const writable =
      entry.privileges === null ||
      entry.privileges.some((privilege) => ['write', 'write-content', 'bind', 'all'].includes(privilege))
    const segments = href.pathname.split('/').filter((segment) => segment !== '')
    const fallback = segments[segments.length - 1] ?? 'calendar'

    out.push({ href, name: entry.name ?? fallback, colour: entry.colour, readOnly: !writable })
  }

  return out
}

export type Discovery = { principal: string; home: string; calendars: Calendar[] }

export async function discover(credentials: Credentials): Promise<Discovery> {
  const base = attempt(() => new URL(credentials.address))

  if (base === null) {
    throw new Failure('not-caldav')
  }

  const wellKnown = new URL('/.well-known/caldav', base).toString()
  let principal: string | null = null

  for (const candidate of [wellKnown, base.toString()]) {
    const reply = await propfind(credentials, candidate, '0', PRINCIPAL_QUERY)

    if (reply.status === 401 || reply.status === 403) {
      throw new Failure('rejected')
    }

    const found = entries(reply.body).find((entry) => entry.principal !== null)?.principal ?? null
    const joined = found === null ? null : attempt(() => new URL(found, reply.url).toString())

    if (joined !== null) {
      principal = joined
      break
    }
  }

  if (principal === null) {
    throw new Failure('not-caldav')
  }

  const homeReply = await propfind(credentials, principal, '0', HOME_QUERY)
  const home = entries(homeReply.body).find((entry) => entry.home !== null)?.home ?? null
  const homeUrl = home === null ? null : attempt(() => new URL(home, homeReply.url).toString())

  if (homeUrl === null) {
    throw new Failure('not-caldav')
  }

  const listing = await propfind(credentials, homeUrl, '1', COLLECTIONS_QUERY)
  const calendars = calendarsIn(listing.body, listing.url)

  if (calendars.length === 0) {
    throw new Failure('no-calendars')
  }

  return { principal, home: homeUrl, calendars }
}

export async function calendarsOf(credentials: Credentials): Promise<Calendar[]> {
  const stored = textAt(credentials.settings, 'calendar_home')
  const home = stored === undefined ? null : attempt(() => new URL(stored).toString())

  if (home === null) {
    return (await discover(credentials)).calendars
  }

  const listing = await propfind(credentials, home, '1', COLLECTIONS_QUERY)
  const calendars = calendarsIn(listing.body, listing.url)

  if (calendars.length === 0) {
    return (await discover(credentials)).calendars
  }

  return calendars
}

export function chosen(calendars: Calendar[], givenRaw: string): Calendar {
  const given = givenRaw.trim()
  const found =
    calendars.find((calendar) => calendar.href.pathname === given || calendar.href.toString() === given) ??
    calendars.find((calendar) => calendar.name.toLowerCase() === given.toLowerCase())

  if (found === undefined) {
    throw new ServiceError(`There is no calendar called ${given}. Use list_calendars to see the calendars.`)
  }

  return found
}

export function calendarJson(calendar: Calendar): Record<string, unknown> {
  return {
    id: calendar.href.pathname,
    name: calendar.name,
    colour: calendar.colour,
    read_only: calendar.readOnly,
  }
}

export function eventUrl(calendars: Calendar[], hrefRaw: string): { url: URL; calendar: Calendar } {
  const href = hrefRaw.trim()
  const base = calendars[0]?.href

  if (base === undefined) {
    throw new ServiceError('The account has no calendars.')
  }

  const url = attempt(() => new URL(href, base))

  if (url === null) {
    throw new ServiceError(`${href} is not an event href. Use the href from list_events.`)
  }

  const owner = calendars.find(
    (calendar) => url.origin === calendar.href.origin && url.pathname.startsWith(calendar.href.pathname),
  )

  if (owner === undefined) {
    throw new ServiceError(`${href} is not in one of the account's calendars.`)
  }

  return { url, calendar: owner }
}

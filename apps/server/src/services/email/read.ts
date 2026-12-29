import { Buffer } from 'node:buffer'

import {
  type FetchMessageObject,
  type ImapFlow,
  type MailboxObject,
  type MessageStructureObject,
  type SearchObject,
} from 'imapflow'
import { htmlToText, type HtmlToTextOptions } from 'html-to-text'
import PostalMime, { type Email } from 'postal-mime'

import { countAt } from '../../common/values.js'
import { ServiceError } from '../service.js'

import {
  MAX_BODY_BYTES,
  MAX_BODY_CHARACTERS,
  argText,
  errorText,
  folderOf,
  limitOf,
  uidOf,
} from './settings.js'

const HTML_TO_TEXT: HtmlToTextOptions = {
  wordwrap: false,
  selectors: [
    { selector: 'a', options: { ignoreHref: true } },
    { selector: 'img', format: 'skip' },
    ...['h1', 'h2', 'h3', 'h4', 'h5', 'h6'].map((selector) => ({ selector, options: { uppercase: false } })),
  ],
}

type AddressEntry = { name: string; address: string }

export function addressEntries(value: unknown): AddressEntry[] {
  const entries: AddressEntry[] = []
  const add = (item: unknown): void => {
    if (typeof item !== 'object' || item === null) {
      return
    }

    const record = item as Record<string, unknown>

    if (Array.isArray(record.group)) {
      for (const member of record.group) {
        add(member)
      }

      return
    }

    entries.push({
      name: typeof record.name === 'string' ? record.name : '',
      address: typeof record.address === 'string' ? record.address : '',
    })
  }

  if (Array.isArray(value)) {
    for (const item of value) {
      add(item)
    }
  } else {
    add(value)
  }

  return entries
}

function describeAddress(entry: AddressEntry): string {
  if (entry.name && entry.address) {
    return `${entry.name} <${entry.address}>`
  }

  if (entry.address) {
    return entry.address
  }

  return entry.name
}

function rfc3339(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value)

  return date.toISOString().replace(/\.\d{3}Z$/, 'Z')
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function rawDate(headers: Buffer): string | null {
  const lines: string[] = []

  for (const raw of headers.toString('latin1').split('\r\n')) {
    if (/^[ \t]/.test(raw) && lines.length > 0) {
      lines[lines.length - 1] += ` ${raw.trim()}`
    } else {
      lines.push(raw)
    }
  }

  const line = lines.find((entry) => entry.toLowerCase().startsWith('date:'))

  if (!line) {
    return null
  }

  const value = line.slice(5).trim()

  if (Number.isNaN(new Date(value).getTime())) {
    return null
  }

  const match =
    /(\d{1,2})\s+([A-Za-z]{3})\s+(\d{4})\s+(\d{2}):(\d{2})(?::(\d{2}))?(?:\s+([+-]\d{2}:?\d{2}|Z|[A-Za-z]+))?/.exec(
      value,
    )

  if (!match) {
    return null
  }

  const month = MONTHS.findIndex((name) => name.toLowerCase() === (match[2] ?? '').toLowerCase())

  if (month < 0) {
    return null
  }

  const pad = (part: string | undefined) => (part ?? '').padStart(2, '0')
  const offset = match[7]
  let zone: string

  if (!offset || offset === 'Z' || /^(UTC?|GMT)$/i.test(offset)) {
    zone = 'Z'
  } else if (/^[+-]\d{4}$/.test(offset)) {
    zone = `${offset.slice(0, 3)}:${offset.slice(3)}`
  } else if (/^[+-]\d{2}:\d{2}$/.test(offset)) {
    zone = offset
  } else {
    return null
  }

  if (zone === '+00:00' || zone === '-00:00') {
    zone = 'Z'
  }

  return `${match[3] ?? ''}-${pad(String(month + 1))}-${pad(match[1])}T${match[4] ?? ''}:${match[5] ?? ''}:${match[6] ?? '00'}${zone}`
}

async function summary(message: FetchMessageObject): Promise<unknown | null> {
  if (!message.headers) {
    return null
  }

  let parsed: Email

  try {
    parsed = await PostalMime.parse(message.headers)
  } catch {
    return null
  }

  const date = rawDate(message.headers) ?? (message.internalDate ? rfc3339(message.internalDate) : null)

  return {
    id: String(message.uid),
    from: addressEntries(parsed.from).map(describeAddress).join(', '),
    subject: parsed.subject ?? null,
    date,
  }
}

async function newestFirst(messages: FetchMessageObject[]): Promise<unknown[]> {
  const listed = await Promise.all(
    messages.map(async (message) => ({ uid: message.uid, value: await summary(message) })),
  )

  return listed
    .filter((entry) => entry.value !== null)
    .sort((left, right) => right.uid - left.uid)
    .map((entry) => entry.value)
}

export async function openRead(client: ImapFlow, name: string): Promise<MailboxObject> {
  try {
    return await client.mailboxOpen(name, { readOnly: true })
  } catch {
    throw new ServiceError(`There is no folder called ${name}. Use list_folders to see the folders.`)
  }
}

export async function fetchAll(
  client: ImapFlow,
  range: string,
  query: Parameters<ImapFlow['fetch']>[1],
  uid: boolean,
  failure?: string,
): Promise<FetchMessageObject[]> {
  const messages: FetchMessageObject[] = []

  try {
    for await (const message of client.fetch(range, query, { uid })) {
      messages.push(message)
    }
  } catch (error) {
    throw new ServiceError(failure ?? errorText(error))
  }

  return messages
}

export async function readHeaders(client: ImapFlow, name: string, id: number): Promise<Buffer> {
  await openRead(client, name)
  const messages = await fetchAll(client, String(id), { headers: true }, true)
  const header = messages.find((entry) => entry.uid === id)?.headers

  if (!header) {
    throw new ServiceError(`There is no message with id ${id} in ${name}.`)
  }

  return header
}

export async function listFolders(client: ImapFlow): Promise<unknown> {
  try {
    const folders = await client.list()

    return folders.map((folder) => folder.path)
  } catch (error) {
    throw new ServiceError(errorText(error))
  }
}

export async function listMessages(client: ImapFlow, args: unknown): Promise<unknown> {
  const name = folderOf(args, 'folder')
  const mailbox = await openRead(client, name)

  if (mailbox.exists === 0) {
    return []
  }

  const first = Math.max(mailbox.exists - (limitOf(args) - 1), 1)
  const messages = await fetchAll(
    client,
    `${first}:${mailbox.exists}`,
    { uid: true, internalDate: true, headers: true },
    false,
  )

  return newestFirst(messages)
}

function partOf(bodyParts: Map<string, Buffer> | undefined, key: string): Buffer | undefined {
  if (!bodyParts) {
    return undefined
  }

  for (const [part, value] of bodyParts) {
    if (part.toLowerCase() === key.toLowerCase()) {
      return value
    }
  }

  return undefined
}

function paramValue(params: Record<string, string> | undefined, name: string): string | undefined {
  if (!params) {
    return undefined
  }

  for (const key of Object.keys(params)) {
    if (key.toLowerCase() === name) {
      return params[key]
    }
  }

  return undefined
}

type BodyChoice = { part: string; html: boolean; size: number }

function describeParts(node: MessageStructureObject, bodies: BodyChoice[], attachments: unknown[]): void {
  const filename = paramValue(node.dispositionParameters, 'filename') ?? paramValue(node.parameters, 'name')
  const attached = filename !== undefined || node.disposition === 'attachment'

  if (node.type.startsWith('multipart/') && node.childNodes && !attached) {
    for (const child of node.childNodes) {
      describeParts(child, bodies, attachments)
    }

    return
  }

  if ((node.type === 'text/plain' || node.type === 'text/html') && !attached) {
    bodies.push({ part: node.part ?? '1', html: node.type === 'text/html', size: node.size ?? 0 })

    return
  }

  attachments.push({ name: filename ?? 'unnamed', size: node.size ?? null })
}

export async function readMessage(client: ImapFlow, args: unknown, saves: boolean): Promise<unknown> {
  const name = folderOf(args, 'folder')
  const id = uidOf(args, 'id')
  await openRead(client, name)

  const messages = await fetchAll(client, String(id), { uid: true, bodyStructure: true, headers: true }, true)
  const message = messages.find((entry) => entry.uid === id)

  if (!message) {
    throw new ServiceError(`There is no message with id ${id} in ${name}.`)
  }

  if (!message.headers) {
    throw new ServiceError('That message could not be read.')
  }

  let parsed: Email

  try {
    parsed = await PostalMime.parse(message.headers)
  } catch {
    throw new ServiceError('That message could not be read.')
  }

  if (!message.bodyStructure) {
    throw new ServiceError("The mail server did not describe that message's body.")
  }

  const bodies: BodyChoice[] = []
  const attachments: unknown[] = []
  describeParts(message.bodyStructure, bodies, attachments)
  bodies.sort((left, right) => Number(left.html) - Number(right.html))

  const from = Math.max(0, Math.trunc(countAt(args, 'text_from') ?? 0))
  let body = ''
  let cut = false
  let whole = ''
  const choice = bodies[0]

  if (choice) {
    const parts = await fetchAll(
      client,
      String(id),
      {
        bodyParts: [
          { key: `${choice.part}.MIME` },
          { key: choice.part, start: 0, maxLength: MAX_BODY_BYTES },
        ],
      },
      true,
    )
    const mime = partOf(parts[0]?.bodyParts, `${choice.part}.MIME`)
    const text = partOf(parts[0]?.bodyParts, choice.part)

    if (!mime) {
      throw new ServiceError("That message's text headers could not be read.")
    }

    if (!text) {
      throw new ServiceError("That message's text could not be read.")
    }

    let decoded: Email

    try {
      decoded = await PostalMime.parse(Buffer.concat([mime, text]))
    } catch {
      throw new ServiceError("That message's text could not be read.")
    }

    const raw = decoded.text ?? decoded.html ?? ''
    whole = choice.html ? htmlToText(raw, HTML_TO_TEXT) : raw
    const characters = [...whole]

    cut = choice.size > text.length || (!saves && characters.length > MAX_BODY_CHARACTERS)
    body = saves ? whole : characters.slice(from, from + MAX_BODY_CHARACTERS).join('')
  }

  const textNext = !saves && from + [...body].length < [...whole].length ? from + [...body].length : null

  return {
    id: String(id),
    folder: name,
    from: addressEntries(parsed.from).map(describeAddress).join(', '),
    to: addressEntries(parsed.to).map(describeAddress),
    cc: addressEntries(parsed.cc).map(describeAddress),
    subject: parsed.subject ?? null,
    date: rawDate(message.headers),
    message_id: parsed.messageId ? parsed.messageId.replace(/^<|>$/g, '') : null,
    body,
    body_truncated: cut,
    attachments,
    text_next: textNext,
  }
}

function searchCriteria(args: unknown): SearchObject {
  const criteria: SearchObject = {}

  for (const key of ['from', 'subject', 'text'] as const) {
    const value = argText(args, key)

    if (value !== undefined) {
      if (value.includes('\r') || value.includes('\n')) {
        throw new ServiceError('Search words cannot contain line breaks.')
      }

      criteria[key] = value
    }
  }

  const since = argText(args, 'since')

  if (since !== undefined) {
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(since)
    const date = match ? new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))) : null
    const valid =
      date !== null &&
      !Number.isNaN(date.getTime()) &&
      date.getUTCFullYear() === Number(match?.[1]) &&
      date.getUTCMonth() === Number(match?.[2]) - 1 &&
      date.getUTCDate() === Number(match?.[3])

    if (!valid) {
      throw new ServiceError('Enter since as a date like 2025-01-31.')
    }

    criteria.since = date
  }

  if (Object.keys(criteria).length === 0) {
    throw new ServiceError('Give at least one of from, subject, text or since to search for.')
  }

  return criteria
}

export async function searchMessages(client: ImapFlow, args: unknown): Promise<unknown> {
  const name = folderOf(args, 'folder')
  const criteria = searchCriteria(args)
  await openRead(client, name)

  let found: number[] | false | undefined

  try {
    found = await client.search(criteria, { uid: true })
  } catch (error) {
    throw new ServiceError(errorText(error))
  }

  if (!Array.isArray(found)) {
    throw new ServiceError('The mail server did not answer the search.')
  }

  const uids = [...found].sort((left, right) => right - left).slice(0, limitOf(args))

  if (uids.length === 0) {
    return []
  }

  const messages = await fetchAll(
    client,
    uids.join(','),
    { uid: true, internalDate: true, headers: true },
    true,
  )

  return newestFirst(messages)
}

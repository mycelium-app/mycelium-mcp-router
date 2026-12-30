import { at, booleanAt, countAt, listAt, textAt, trimmedAt } from '../common/values.js'
import { allRows, type Page } from './all-rows.js'
import { refuseOtherMethods } from './api-read.js'
import { ownNextRoute, ownRoute } from './api-route.js'
import { send, Unreachable, type HttpRequest, type Reply } from './http.js'
import { addressField, expiryField, nameField, secretField } from './form.js'
import type { CallContext, Credentials, Service, ToolDefinition, ToolOutput } from './service.js'
import { LoginRefused, ServiceError } from './service.js'

const UPDATE_DOCUMENT = 'update_document'
const DOWNLOAD_DOCUMENT = 'download_document'
const API = 'api'
const API_READ = 'api_read'
const API_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']
const TOKEN_REFUSED =
  'Paperless-ngx did not accept this API token. Copy it again from My Profile in Paperless-ngx, then try again.'
const DEFAULT_LIMIT = 20
const MAX_LIMIT = 100
const PAGE_SIZE = 100
const MAX_TEXT_CHARACTERS = 20_000

type Answer = { json: unknown } | { file: Buffer; mediaType: string }

const limit = {
  type: 'integer',
  description: `How many to return. Defaults to ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}.`,
}
const documentProperty = { type: 'integer', description: "The document's id, from search_documents." }

const tools: ToolDefinition[] = [
  {
    name: 'search_documents',
    description:
      'Search documents by words in their title and text, optionally narrowed by tag, correspondent or document type ids. Returns the best matches with their metadata, without the text.',
    inputSchema: {
      type: 'object',
      properties: {
        query: {
          type: 'string',
          description: 'Words to search for. Leave out to list the newest documents.',
        },
        tag: { type: 'integer', description: 'Only documents with this tag id.' },
        correspondent: { type: 'integer', description: 'Only documents from this correspondent id.' },
        document_type: { type: 'integer', description: 'Only documents of this document type id.' },
        limit,
      },
    },
    effect: 'read',
  },
  {
    name: 'get_document',
    description: `Read a document's metadata and its text. The text is cut at ${MAX_TEXT_CHARACTERS} characters; pass text_from to skip characters and text_next to read on.`,
    inputSchema: {
      type: 'object',
      properties: {
        document: documentProperty,
        text_from: {
          type: 'integer',
          description: 'The number of characters of the text to skip. Defaults to 0.',
        },
      },
      required: ['document'],
    },
    effect: 'read',
  },
  {
    name: DOWNLOAD_DOCUMENT,
    description:
      "Download a document's file, such as its PDF. The file is returned unchanged, so it can be sent on elsewhere.",
    inputSchema: {
      type: 'object',
      properties: {
        document: documentProperty,
        original: {
          type: 'boolean',
          description:
            'Download the file as it was uploaded. Defaults to true. Set to false for the archived version Paperless-ngx made.',
        },
      },
      required: ['document'],
    },
    effect: 'read',
  },
  {
    name: 'list_tags',
    description: 'List the tags, with their ids and how many documents have each.',
    inputSchema: { type: 'object', properties: { limit } },
    effect: 'read',
  },
  {
    name: 'list_correspondents',
    description: 'List the correspondents, with their ids and how many documents each has.',
    inputSchema: { type: 'object', properties: { limit } },
    effect: 'read',
  },
  {
    name: 'list_document_types',
    description: 'List the document types, with their ids and how many documents each has.',
    inputSchema: { type: 'object', properties: { limit } },
    effect: 'read',
  },
  {
    name: UPDATE_DOCUMENT,
    description:
      "Set a document's tags, its correspondent, or both. Tags replaces the whole list, so include the tags to keep.",
    inputSchema: {
      type: 'object',
      properties: {
        document: documentProperty,
        tags: {
          type: 'array',
          items: { type: 'integer' },
          description: 'The ids of every tag the document should have.',
        },
        correspondent: {
          type: ['integer', 'null'],
          description: "The correspondent's id, or null to clear it.",
        },
      },
      required: ['document'],
    },
    effect: 'write',
  },
  {
    name: API,
    description:
      'Call any Paperless-ngx API endpoint, for everything the other tools do not cover: filtering documents by date, tag or correspondent, custom fields, storage paths, notes and the rest. Give a path under /api, such as documents/ or tags/, or a full url of this Paperless-ngx from an earlier answer. With all_pages, a GET of a list follows every page and returns all the results. When the answer is a file, it is returned unchanged.',
    inputSchema: {
      type: 'object',
      properties: {
        method: { type: 'string', enum: API_METHODS },
        path: {
          type: 'string',
          description: 'The endpoint under /api, such as documents/, or a full url of this Paperless-ngx.',
        },
        query: {
          type: 'object',
          description:
            'Query parameters, such as {"created__date__gte": "2026-04-06", "created__date__lte": "2027-04-05", "tags__id__all": [3, 4]}. A list is sent as comma separated ids.',
        },
        body: { type: 'object', description: 'The JSON body for POST, PUT and PATCH.' },
        all_pages: {
          type: 'boolean',
          description:
            'For a GET of a list, follow every page and return all the results. Defaults to false.',
        },
      },
      required: ['method', 'path'],
    },
    effect: 'delete',
  },
  {
    name: API_READ,
    description:
      'Call a Paperless-ngx API endpoint with GET only, for everything the other tools do not cover: filtering documents by date, tag or correspondent, custom fields, storage paths, notes and the rest. Give a path under /api, such as documents/, or a full url of this Paperless-ngx from an earlier answer. With all_pages, a GET of a list follows every page and returns all the results. When the answer is a file, it is returned unchanged.',
    inputSchema: {
      type: 'object',
      properties: {
        path: {
          type: 'string',
          description: 'The endpoint under /api, such as documents/, or a full url of this Paperless-ngx.',
        },
        query: {
          type: 'object',
          description:
            'Query parameters, such as {"created__date__gte": "2026-04-06", "created__date__lte": "2027-04-05", "tags__id__all": [3, 4]}. A list is sent as comma separated ids.',
        },
        all_pages: {
          type: 'boolean',
          description:
            'For a GET of a list, follow every page and return all the results. Defaults to false.',
        },
      },
      required: ['path'],
    },
    effect: 'read',
  },
]

export const paperless: Service = {
  kind: 'paperless',
  title: 'Paperless',
  icon: [
    'M6 22a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h8a2.4 2.4 0 0 1 1.704.706l3.588 3.588A2.4 2.4 0 0 1 20 8v12a2 2 0 0 1-2 2z',
    'M14 2v5a1 1 0 0 0 1 1h5',
    'M10 9H8',
    'M16 13H8',
    'M16 17H8',
  ],
  rows: [[nameField()], [addressField()], [secretField('API token', 'Enter the API token')], [expiryField()]],

  needsAddress: true,
  secretPrompt: 'Enter your Paperless-ngx API token.',
  secretSettings: [],
  tools,
  readSettings: () => ({}),
  verify: async (credentials) => {
    await sendJson(request(credentials, 'GET', 'documents/?page_size=1'))

    return {}
  },
  call: (context: CallContext, tool: string, args: unknown) => callTool(context, tool, args),
}

function base(credentials: Credentials): string {
  return credentials.address.replace(/\/+$/, '')
}

function signedRequest(credentials: Credentials, method: string, url: string): HttpRequest {
  return {
    url,
    method,
    headers: { authorization: `Token ${credentials.secret}`, accept: 'application/json; version=9' },
  }
}

function request(
  credentials: Credentials,
  method: string,
  path: string,
  extra: { headers?: Record<string, string>; body?: string } = {},
): HttpRequest {
  const signed = signedRequest(credentials, method, `${base(credentials)}/api/${path}`)

  return { ...signed, headers: { ...signed.headers, ...extra.headers }, body: extra.body }
}

async function fetchAnswer(httpRequest: HttpRequest): Promise<{ status: number; answer: Answer }> {
  let reply: Reply

  try {
    reply = await send(httpRequest)
  } catch (error) {
    if (error instanceof Unreachable) {
      throw new ServiceError(
        'Mycelium could not reach Paperless-ngx. Check the Paperless-ngx address and that the server is running, then try again.',
        'address',
      )
    }

    throw error
  }

  const contentType = reply.headers.get('content-type') ?? ''
  const answer: Answer =
    contentType.includes('json') || reply.body.length === 0
      ? { json: reply.json }
      : { file: reply.body, mediaType: contentType }

  return { status: reply.status, answer }
}

function checked(status: number, answer: Answer): Answer {
  if (status >= 200 && status < 300) {
    return answer
  }

  if (status === 401) {
    throw new LoginRefused(TOKEN_REFUSED)
  }

  if (status === 403) {
    throw new ServiceError(TOKEN_REFUSED)
  }

  const body = 'json' in answer ? answer.json : null
  const reason = textAt(body, 'detail') ?? `status ${status}`

  throw new ServiceError(`Paperless-ngx answered with an error: ${reason}`)
}

async function sendAny(httpRequest: HttpRequest): Promise<Answer> {
  const { status, answer } = await fetchAnswer(httpRequest)

  if (status === 404) {
    throw new ServiceError('Paperless-ngx has no document with that id.')
  }

  return checked(status, answer)
}

async function sendJson(httpRequest: HttpRequest): Promise<unknown> {
  const answer = await sendAny(httpRequest)

  return 'json' in answer ? answer.json : null
}

function limitOf(args: unknown): number {
  return Math.min(Math.max(countAt(args, 'limit') ?? DEFAULT_LIMIT, 1), MAX_LIMIT)
}

function summary(document: unknown): Record<string, unknown> {
  return {
    id: at(document, 'id'),
    title: at(document, 'title'),
    created: at(document, 'created'),
    added: at(document, 'added'),
    correspondent: at(document, 'correspondent'),
    document_type: at(document, 'document_type'),
    tags: at(document, 'tags'),
    original_file_name: at(document, 'original_file_name'),
  }
}

function pageOf(credentials: Credentials, body: unknown): Page {
  const next = textAt(body, 'next')

  return {
    rows: listAt(body, 'results'),
    next: next === undefined ? null : ownNextRoute(credentials.address, 'api/', next, 'Paperless-ngx'),
  }
}

function queryValue(value: unknown): string {
  if (typeof value === 'string') {
    return value
  }

  if (Array.isArray(value)) {
    return value.map(queryValue).join(',')
  }

  return JSON.stringify(value) ?? ''
}

async function apiCall(credentials: Credentials, args: unknown, readOnly: boolean): Promise<ToolOutput> {
  let method = 'GET'

  if (readOnly) {
    refuseOtherMethods(args)
  } else {
    const given = textAt(args, 'method')?.toUpperCase()

    if (given === undefined || !API_METHODS.includes(given)) {
      throw new ServiceError(`Choose a method: ${API_METHODS.join(', ')}.`)
    }

    method = given
  }

  const path = textAt(args, 'path')
  const route = path === undefined ? null : ownRoute(credentials.address, 'api/', path)

  if (route === null) {
    throw new ServiceError(
      'Give a path under /api, such as documents/, or a Paperless-ngx url. Do not use "..".',
    )
  }

  let url: URL

  try {
    url = new URL(`${base(credentials)}/api/${route}`)
  } catch {
    throw new ServiceError('That path is not a Paperless-ngx address.')
  }

  const allPages = method === 'GET' && booleanAt(args, 'all_pages') === true
  const queryArgs = at(args, 'query')

  if (typeof queryArgs === 'object' && queryArgs !== null) {
    for (const [key, value] of Object.entries(queryArgs)) {
      url.searchParams.append(key, queryValue(value))
    }
  }

  if (allPages && !url.searchParams.has('page_size')) {
    url.searchParams.append('page_size', String(PAGE_SIZE))
  }

  const httpRequest = signedRequest(credentials, method, url.toString())
  const bodyArg = at(args, 'body')

  if (bodyArg !== null && bodyArg !== undefined && method !== 'GET') {
    httpRequest.headers = { ...httpRequest.headers, 'content-type': 'application/json' }
    httpRequest.body = JSON.stringify(bodyArg)
  }

  const { status, answer } = await fetchAnswer(httpRequest)
  const checkedAnswer = checked(status, answer)

  if (!('json' in checkedAnswer)) {
    return { file: checkedAnswer.file, mediaType: checkedAnswer.mediaType }
  }

  const body = checkedAnswer.json

  if (!allPages || !Array.isArray(at(body, 'results'))) {
    return { json: { status, body } }
  }

  const first = pageOf(credentials, body)
  const asked = url.search === '' ? '' : url.search.slice(1)
  const { rows, pages } = await allRows(
    first,
    asked,
    async (nextPageRoute) => {
      const reply = await fetchAnswer(request(credentials, 'GET', nextPageRoute))
      const page = checked(reply.status, reply.answer)

      if (!('json' in page)) {
        throw new ServiceError('Paperless-ngx answered a page with a file instead of a list.')
      }

      return pageOf(credentials, page.json)
    },
    (reason) => new ServiceError(reason),
  )

  return { json: { status, pages, rows: rows.length, body: { count: at(body, 'count'), results: rows } } }
}

async function callTool(context: CallContext, tool: string, args: unknown): Promise<ToolOutput> {
  const credentials = context.credentials

  switch (tool) {
    case 'search_documents': {
      const params = new URLSearchParams()

      params.append('page_size', String(limitOf(args)))

      const words = trimmedAt(args, 'query')

      if (words !== undefined) {
        params.append('query', words)
      }

      for (const [argument, filter] of [
        ['tag', 'tags__id__all'],
        ['correspondent', 'correspondent__id'],
        ['document_type', 'document_type__id'],
      ] as const) {
        const id = countAt(args, argument)

        if (id !== undefined) {
          params.append(filter, String(id))
        }
      }

      const body = await sendJson(request(credentials, 'GET', `documents/?${params.toString()}`))

      return { json: { total: at(body, 'count'), documents: listAt(body, 'results').map(summary) } }
    }
    case 'get_document': {
      const id = countAt(args, 'document')

      if (id === undefined) {
        throw new ServiceError("Give the document's id in document.")
      }

      const document = await sendJson(request(credentials, 'GET', `documents/${id}/`))
      const content = textAt(document, 'content') ?? ''
      const from = countAt(args, 'text_from') ?? 0
      const characters = [...content]
      const text = context.saves ? content : characters.slice(from, from + MAX_TEXT_CHARACTERS).join('')
      const truncated = !context.saves && from + [...text].length < characters.length

      return {
        json: {
          ...summary(document),
          notes: at(document, 'notes'),
          text,
          text_truncated: truncated,
          text_next: truncated ? from + [...text].length : null,
        },
      }
    }
    case DOWNLOAD_DOCUMENT: {
      const id = countAt(args, 'document')

      if (id === undefined) {
        throw new ServiceError("Give the document's id in document.")
      }

      const original = booleanAt(args, 'original') ?? true
      const answer = await sendAny(
        request(credentials, 'GET', `documents/${id}/download/?original=${original}`),
      )

      return 'json' in answer ? { json: answer.json } : { file: answer.file, mediaType: answer.mediaType }
    }
    case 'list_tags':
    case 'list_correspondents':
    case 'list_document_types': {
      const path =
        tool === 'list_tags' ? 'tags' : tool === 'list_correspondents' ? 'correspondents' : 'document_types'
      const body = await sendJson(request(credentials, 'GET', `${path}/?page_size=${limitOf(args)}`))

      return {
        json: listAt(body, 'results').map((entry) => ({
          id: at(entry, 'id'),
          name: at(entry, 'name'),
          document_count: at(entry, 'document_count'),
        })),
      }
    }
    case UPDATE_DOCUMENT: {
      const id = countAt(args, 'document')

      if (id === undefined) {
        throw new ServiceError("Give the document's id in document.")
      }

      const changes: Record<string, unknown> = {}
      const tags = at(args, 'tags')

      if (Array.isArray(tags)) {
        changes['tags'] = tags.filter(
          (tag) => typeof tag === 'number' && Number.isSafeInteger(tag) && tag >= 0,
        )
      }

      const correspondent = at(args, 'correspondent')
      const hasCorrespondent =
        typeof args === 'object' && args !== null && Object.hasOwn(args, 'correspondent')
      const isId = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0

      if (hasCorrespondent && (correspondent === null || isId(correspondent))) {
        changes['correspondent'] = correspondent
      }

      if (Object.keys(changes).length === 0) {
        throw new ServiceError('Give tags, correspondent or both to change.')
      }

      const body = await sendJson(
        request(credentials, 'PATCH', `documents/${id}/`, {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(changes),
        }),
      )

      return { json: summary(body) }
    }
    case API:
      return apiCall(credentials, args, false)
    case API_READ:
      return apiCall(credentials, args, true)
    default:
      throw new ServiceError(`Paperless-ngx has no tool called ${tool}.`)
  }
}

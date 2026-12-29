import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connectAgent, type TestAgent } from '../testing/agent.js'
import { startStandIn, type StandIn } from '../testing/stand-in.js'
import { createTestApp, type TestApp } from '../testing/test-app.js'
import { paperless } from './paperless.js'

const TOKEN = 'paperless-token-1234'
const NOT_TEXT = Buffer.from([0xff, 0xfe, 0x00, 0x25, 0x50, 0x44, 0x46, 0x80])
const LONG_DOCUMENT = 6
const LONG_TEXT_CHARACTERS = 25_000

function document(): Record<string, unknown> {
  return {
    id: 5,
    title: 'Boiler invoice',
    created: '2026-09-01',
    added: '2026-09-02T10:00:00Z',
    correspondent: 2,
    document_type: 3,
    tags: [1],
    original_file_name: 'boiler.pdf',
    content: 'Boiler service, total 120 pounds',
    notes: [],
  }
}

function authorised(request: { headers: Record<string, string | string[] | undefined> }): boolean {
  return request.headers.authorization === `Token ${TOKEN}`
}

let test: TestApp
let standIn: StandIn
let other: StandIn
let agent: TestAgent
let foreignBase = ''

beforeAll(async () => {
  test = await createTestApp({}, { services: [paperless] })
})

beforeEach(async () => {
  await test.clear()
  standIn = await startStandIn((app) => {
    app.get('/api/documents/', (request, response) => {
      if (!authorised(request)) {
        response.status(401).json({ detail: 'Invalid token.' })

        return
      }

      response.json({ count: 1, results: [document()] })
    })
    app.get('/api/documents/:id/', (request, response) => {
      const id = Number(request.params.id)

      if (id === 5) {
        response.json(document())
      } else if (id === LONG_DOCUMENT) {
        response.json({
          id: LONG_DOCUMENT,
          title: 'Long scan',
          content: 'a'.repeat(LONG_TEXT_CHARACTERS),
          notes: [],
        })
      } else {
        response.status(404).json({ detail: 'Not found.' })
      }
    })
    app.patch('/api/documents/:id/', (request, response) => {
      response.json({ ...document(), ...(request.body as Record<string, unknown>) })
    })
    app.get('/api/documents/:id/download/', (request, response) => {
      if (Number(request.params.id) === 5 && request.query.original === 'true') {
        response.set('content-type', 'application/pdf').send(NOT_TEXT)
      } else {
        response.status(404).send()
      }
    })
    app.get('/api/paged/', (request, response) => {
      const page = Number(
        new URL(request.originalUrl, 'http://stand-in.test').searchParams.get('page') ?? '1',
      )
      const host = String(request.headers.host ?? '')
      const next = page < 3 ? `http://${host}/api/paged/?page=${page + 1}` : null

      response.json({ count: 3, next, previous: null, results: [{ id: page }] })
    })
    app.get('/api/paged_foreign/', (_request, response) => {
      response.json({
        count: 3,
        next: `${foreignBase}/api/paged/?page=2`,
        previous: null,
        results: [{ id: 1 }],
      })
    })
    app.get('/api/redirect/', (_request, response) => {
      response.redirect(`${foreignBase}/api/documents/`)
    })
    app.get('/api/tags/', (_request, response) => {
      response.json({ count: 1, results: [{ id: 1, name: 'Home', document_count: 4 }] })
    })
    app.post('/api/tags/', (request, response) => {
      const body = request.body as { name: string }

      response.json({ id: 9, name: body.name })
    })
  })
  other = await startStandIn((app) => {
    app.get('/api/documents/', (_request, response) => response.json({ count: 0, results: [] }))
  })
  foreignBase = other.url
  agent = await connectAgent(test)
  await test.runtime
    .post('/api/accounts', {
      kind: 'paperless',
      name: 'Paperless',
      address: standIn.url,
      secret: TOKEN,
      settings: {},
    })
    .expect(201)
})

afterEach(async () => {
  await agent.close()
  await standIn.close()
  await other.close()
})

afterAll(() => test.close())

async function call(tool: string, args: Record<string, unknown>, options?: { saves?: boolean }) {
  return agent.call(`paperless__${tool}`, args, options)
}

function seenRequests(method: string, path: string) {
  return standIn.seen.filter((request) => request.method === method && request.path === path)
}

describe('paperless', () => {
  it('checks the API token with the Paperless-ngx headers and refuses one it does not accept without showing it', async () => {
    const verify = standIn.seen[0]

    expect(verify).toMatchObject({ method: 'GET', path: '/api/documents/' })
    expect(verify?.query.get('page_size')).toBe('1')
    expect(verify?.headers.authorization).toBe(`Token ${TOKEN}`)
    expect(verify?.headers.accept).toBe('application/json; version=9')

    const refused = await test.runtime
      .post('/api/accounts', {
        kind: 'paperless',
        name: 'Other',
        address: standIn.url,
        secret: 'invented-wrong-token',
        settings: {},
      })
      .expect(400)

    expect(refused.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'secret',
          message:
            'Paperless-ngx did not accept this API token. Copy it again from My Profile in Paperless-ngx, then try again.',
        },
      ],
    })
    expect(refused.text).not.toContain('invented-wrong-token')

    const unreachable = await test.runtime
      .post('/api/accounts', {
        kind: 'paperless',
        name: 'Unreachable',
        address: 'http://127.0.0.1:1',
        secret: TOKEN,
        settings: {},
      })
      .expect(400)

    expect(unreachable.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'address',
          message:
            'Mycelium could not reach Paperless-ngx. Check the Paperless-ngx address and that the server is running, then try again.',
        },
      ],
    })
  })

  it('searches, reads and lists documents and tags', async () => {
    const found = await call('search_documents', { query: 'boiler', tag: 1 })
    const search = seenRequests('GET', '/api/documents/').find(
      (request) => request.query.get('query') === 'boiler',
    )

    expect(search?.query.get('tags__id__all')).toBe('1')
    expect(search?.query.get('page_size')).toBe('20')
    expect(JSON.stringify(found.json)).toContain('Boiler invoice')
    expect(JSON.stringify(found.json)).not.toContain('Boiler service')

    const read = await call('get_document', { document: 5 })

    expect(read.isError).toBe(false)
    expect(JSON.stringify(read.json)).toContain('Boiler service, total 120 pounds')

    const missing = await call('get_document', { document: 404 })

    expect(missing.isError).toBe(true)
    expect(missing.text).toBe('Paperless-ngx has no document with that id.')

    const listed = await call('list_tags', {})

    expect(listed.json).toEqual([{ id: 1, name: 'Home', document_count: 4 }])
  })

  it('updates only the tags and correspondent it was given', async () => {
    const changed = await call('update_document', { document: 5, tags: [1, 7], correspondent: null })
    const patch = seenRequests('PATCH', '/api/documents/5/')[0]

    expect(changed.isError).toBe(false)
    expect(changed.json).toMatchObject({ id: 5, title: 'Boiler invoice', tags: [1, 7], correspondent: null })
    expect(patch?.json).toEqual({ tags: [1, 7], correspondent: null })

    const nothing = await call('update_document', { document: 5 })

    expect(nothing.isError).toBe(true)
    expect(nothing.text).toBe('Give tags, correspondent or both to change.')
  })

  it('follows every page of a list when all_pages is set', async () => {
    const result = await call('api', { method: 'GET', path: 'paged/', all_pages: true })
    const paged = seenRequests('GET', '/api/paged/')

    expect(result.isError).toBe(false)
    expect(result.json).toEqual({
      status: 200,
      pages: 3,
      rows: 3,
      body: { count: 3, results: [{ id: 1 }, { id: 2 }, { id: 3 }] },
    })
    expect(paged).toHaveLength(3)
    expect(paged[0]?.query.get('page_size')).toBe('100')
    expect(paged[1]?.query.get('page')).toBe('2')
    expect(paged[1]?.query.get('page_size')).toBe('100')
  })

  it('passes query parameters through and sends a JSON body on a write', async () => {
    const read = await call('api', {
      method: 'GET',
      path: '/api/documents/',
      query: { created__date__gte: '2026-04-06', created__date__lte: '2027-04-05', tags__id__all: [3, 4] },
    })
    const documents = seenRequests('GET', '/api/documents/').filter(
      (request) => request.query.get('created__date__gte') !== null,
    )

    expect(read.isError).toBe(false)
    expect(read.json).toMatchObject({ status: 200, body: { count: 1 } })
    expect(documents[0]?.query.get('created__date__gte')).toBe('2026-04-06')
    expect(documents[0]?.query.get('created__date__lte')).toBe('2027-04-05')
    expect(documents[0]?.query.get('tags__id__all')).toBe('3,4')

    const posted = await call('api', { method: 'POST', path: 'tags/', body: { name: 'Receipts' } })
    const tags = seenRequests('POST', '/api/tags/')

    expect(posted.isError).toBe(false)
    expect(posted.json).toEqual({ status: 200, body: { id: 9, name: 'Receipts' } })
    expect(tags[0]?.json).toEqual({ name: 'Receipts' })
  })

  it('returns a downloaded file unchanged', async () => {
    const answer = await call('download_document', { document: 5 })
    const download = seenRequests('GET', '/api/documents/5/download/')[0]

    expect(answer.isError).toBe(false)
    expect(answer.file).toEqual(NOT_TEXT)
    expect(download?.query.get('original')).toBe('true')
  })

  it('cuts a long text at 20000 characters and offers text_from and text_next, unless the call saves', async () => {
    const cut = await call('get_document', { document: LONG_DOCUMENT })
    const cutJson = cut.json as Record<string, unknown>

    expect(cut.isError).toBe(false)
    expect([...String(cutJson['text'])].length).toBe(20_000)
    expect(cutJson['text_truncated']).toBe(true)
    expect(cutJson['text_next']).toBe(20_000)

    const rest = await call('get_document', { document: LONG_DOCUMENT, text_from: 20_000 })
    const restJson = rest.json as Record<string, unknown>

    expect([...String(restJson['text'])].length).toBe(5_000)
    expect(restJson['text_truncated']).toBe(false)
    expect(restJson['text_next']).toBeNull()

    const saved = await call('get_document', { document: LONG_DOCUMENT }, { saves: true })
    const savedJson = saved.json as Record<string, unknown>

    expect([...String(savedJson['text'])].length).toBe(LONG_TEXT_CHARACTERS)
    expect(savedJson['text_truncated']).toBe(false)
    expect(savedJson['text_next']).toBeNull()
  })

  it('api_read always sends GET and refuses anything that would change the method', async () => {
    const before = standIn.seen.length

    const method = await call('api_read', { method: 'POST', path: 'documents/' })

    expect(method.isError).toBe(true)
    expect(method.text).toContain('api')
    expect(standIn.seen).toHaveLength(before)

    for (const key of [
      '_method',
      'method_override',
      'x-http-method-override',
      'x-method-override',
      'X-HTTP-Method-Override',
    ]) {
      const override = await call('api_read', { path: 'documents/', query: { [key]: 'DELETE' } })

      expect(override.isError).toBe(true)
      expect(override.text).toContain('api')
    }

    const inPath = await call('api_read', { path: 'documents/?_method=DELETE' })

    expect(inPath.isError).toBe(true)
    expect(standIn.seen).toHaveLength(before)

    const read = await call('api_read', { path: 'documents/', query: { page_size: 5 } })

    expect(read.isError).toBe(false)
    expect(read.json).toMatchObject({ status: 200 })
    expect(seenRequests('GET', '/api/documents/').at(-1)?.query.get('page_size')).toBe('5')
  })

  it('api_read never sends the login to another server, a redirect or the host a next page names', async () => {
    const before = standIn.seen.length

    const otherServer = await call('api_read', { path: `${other.url}/api/documents/` })

    expect(otherServer.isError).toBe(true)
    expect(otherServer.text).toBe(
      'Give a path under /api, such as documents/, or a Paperless-ngx url. Do not use "..".',
    )
    expect(other.seen).toEqual([])

    const redirected = await call('api_read', { path: 'redirect/' })

    expect(redirected.isError).toBe(true)
    expect(redirected.text).toBe('Paperless-ngx answered with an error: status 302')
    expect(other.seen).toEqual([])
    expect(standIn.seen).toHaveLength(before + 1)

    const foreignNext = await call('api_read', { path: 'paged_foreign/', all_pages: true })

    expect(foreignNext.isError).toBe(false)
    expect(foreignNext.json).toMatchObject({ pages: 3, body: { results: [{ id: 1 }, { id: 2 }, { id: 3 }] } })
    expect(other.seen).toEqual([])
  })

  it('refuses a method it does not know and a path that is not plain', async () => {
    const method = await call('api', { method: 'FETCH', path: 'documents/' })

    expect(method.isError).toBe(true)
    expect(method.text).toBe('Choose a method: GET, POST, PUT, PATCH, DELETE.')

    const path = await call('api', { method: 'GET', path: '../etc' })

    expect(path.isError).toBe(true)
    expect(path.text).toBe(
      'Give a path under /api, such as documents/, or a Paperless-ngx url. Do not use "..".',
    )
  })
})

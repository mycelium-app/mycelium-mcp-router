import { createHash, randomUUID } from 'node:crypto'

import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { createTestApp, ORIGIN, type TestApp } from '../testing/test-app.js'

const REDIRECT = 'http://127.0.0.1/callback'
const LIST_TOOLS = { jsonrpc: '2.0', id: 1, method: 'tools/list' }

let test: TestApp

beforeAll(async () => {
  test = await createTestApp()
})
afterAll(() => test.close())

type Registered = { clientId: string; redirectUri: string }

const verifier = (): string => randomUUID().replaceAll('-', '')
const challengeOf = (given: string): string => createHash('sha256').update(given).digest('base64url')

async function register(name = 'Mycelium Runtime'): Promise<Registered> {
  const { body } = await test.sam
    .post('/oauth/register', { client_name: name, redirect_uris: [REDIRECT] })
    .expect(201)

  return { clientId: body.client_id, redirectUri: REDIRECT }
}

function query(app: Registered, extra: Record<string, string> = {}): Record<string, string> {
  return {
    response_type: 'code',
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    code_challenge: challengeOf(verifier()),
    code_challenge_method: 'S256',
    ...extra,
  }
}

function exchange(app: Registered, code: string, given: string): request.Test {
  return test.sam.post('/oauth/token', {
    grant_type: 'authorization_code',
    code,
    client_id: app.clientId,
    redirect_uri: app.redirectUri,
    code_verifier: given,
  })
}

function refresh(token: string): request.Test {
  return test.sam.post('/oauth/token', { grant_type: 'refresh_token', refresh_token: token })
}

function listTools(token: string): request.Test {
  return test.sam
    .post('/mcp', LIST_TOOLS)
    .set('Authorization', `Bearer ${token}`)
    .set('Accept', 'application/json, text/event-stream')
}

type Granted = { access: string; refresh: string }

async function granted(app: Registered, extra: Record<string, string> = {}): Promise<Granted> {
  const given = verifier()
  const { body } = await test.sam
    .post('/api/oauth/authorization', {
      request: query(app, { ...extra, code_challenge: challengeOf(given) }),
      allow: true,
    })
    .expect(200)
  const code = new URL(body.address).searchParams.get('code') ?? ''
  const answered = await exchange(app, code, given).expect(200)

  return { access: answered.body.access_token, refresh: answered.body.refresh_token }
}

describe('what the router says about itself', () => {
  it('describes the protected resource and the authorization server', async () => {
    for (const path of [
      '/.well-known/oauth-protected-resource',
      '/.well-known/oauth-protected-resource/mcp',
    ]) {
      const { body } = await test.sam.get(path).expect(200)

      expect(body).toEqual({
        resource: `${ORIGIN}/mcp`,
        resource_name: 'MCP router',
        authorization_servers: [ORIGIN],
        bearer_methods_supported: ['header'],
        'mycelium/extensions': ['mycelium/router'],
      })
    }

    const { body } = await test.sam.get('/.well-known/oauth-authorization-server').expect(200)

    expect(body).toMatchObject({
      issuer: ORIGIN,
      authorization_endpoint: `${ORIGIN}/oauth/authorize`,
      token_endpoint: `${ORIGIN}/oauth/token`,
      registration_endpoint: `${ORIGIN}/oauth/register`,
      revocation_endpoint: `${ORIGIN}/oauth/revoke`,
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
    })
  })

  it('registers an app and answers it with a client ID', async () => {
    const { body } = await test.sam
      .post('/oauth/register', { client_name: 'Mycelium Runtime', redirect_uris: [REDIRECT] })
      .expect(201)

    expect(body).toMatchObject({
      client_name: 'Mycelium Runtime',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    })
    expect(body.client_id).toEqual(expect.any(String))
  })

  it('refuses a return address it cannot trust', async () => {
    const { body } = await test.sam
      .post('/oauth/register', { client_name: 'App', redirect_uris: ['http://elsewhere.example/callback'] })
      .expect(400)

    expect(body.error).toBe('invalid_client_metadata')
  })
})

describe('letting an app in', () => {
  it('describes the Runtime by its machines, and where the code returns to', async () => {
    const app = await register()
    const asked = query(app, { network: 'harbour', machines: '["atlas", "orion"]' })
    const { body } = await test.sam.get(`/api/oauth/authorization?${new URLSearchParams(asked)}`).expect(200)

    expect(body).toEqual({
      appName: 'Mycelium Runtime',
      isRuntime: true,
      machines: ['atlas', 'orion'],
      returnsTo: '127.0.0.1',
    })
  })

  it('describes any other app by the name it registered', async () => {
    const app = await register('Workspaces')
    const { body } = await test.sam
      .get(`/api/oauth/authorization?${new URLSearchParams(query(app))}`)
      .expect(200)

    expect(body).toMatchObject({ appName: 'Workspaces', isRuntime: false, machines: [] })
  })

  it('matches a loopback return address on any port', async () => {
    const app = await register()
    const asked = query(app, { redirect_uri: 'http://127.0.0.1:49999/callback' })

    await test.sam.get(`/api/oauth/authorization?${new URLSearchParams(asked)}`).expect(200)
  })

  it.each([
    ['a return address it does not know', { redirect_uri: 'http://127.0.0.1:49999/other' }],
    ['machines that are not a JSON list', { machines: 'atlas' }],
    ['a machine name that is too long', { machines: JSON.stringify(['a'.repeat(101)]) }],
    ['too many machines', { machines: JSON.stringify(Array(21).fill('atlas')) }],
    ['a network name that is too long', { network: 'h'.repeat(201) }],
  ])('refuses %s', async (_, change) => {
    const app = await register()

    await test.sam.get(`/api/oauth/authorization?${new URLSearchParams(query(app, change))}`).expect(400)
  })

  it('refuses a resource that is another address', async () => {
    const app = await register()

    await test.sam
      .post('/api/oauth/authorization', {
        request: query(app, { resource: 'https://elsewhere.example/mcp' }),
        allow: true,
      })
      .expect(400, {
        code: 'wrong_resource',
        message: `The app asked for another address. In the app, use ${ORIGIN}/mcp.`,
      })
  })

  it('says no by returning an error to the app', async () => {
    const app = await register()
    const { body } = await test.sam
      .post('/api/oauth/authorization', { request: query(app, { state: 'invented-state' }), allow: false })
      .expect(200)
    const address = new URL(body.address)

    expect(address.searchParams.get('error')).toBe('access_denied')
    expect(address.searchParams.get('state')).toBe('invented-state')
    expect(address.searchParams.get('iss')).toBe(ORIGIN)
  })

  it('needs a person, and the router own page, to let an app in', async () => {
    const app = await register()

    await request(test.server)
      .get(`/api/oauth/authorization?${new URLSearchParams(query(app))}`)
      .expect(401)
    await request(test.server)
      .post('/api/oauth/authorization')
      .set('Cookie', test.sam.cookie)
      .set('Origin', 'https://elsewhere.example')
      .send({ request: query(app), allow: true })
      .expect(403)
  })
})

describe('the tokens an app gets', () => {
  it('exchanges a code for a pair that opens the router', async () => {
    const app = await register()
    const given = verifier()
    const { body: allowed } = await test.sam
      .post('/api/oauth/authorization', {
        request: query(app, { code_challenge: challengeOf(given) }),
        allow: true,
      })
      .expect(200)
    const code = new URL(allowed.address).searchParams.get('code') ?? ''
    const { body } = await exchange(app, code, given).expect(200)

    expect(body).toMatchObject({ expires_in: 3600, token_type: 'Bearer' })
    await listTools(body.access_token).expect(200)
  })

  it('uses a code once only', async () => {
    const app = await register()
    const given = verifier()
    const { body: allowed } = await test.sam
      .post('/api/oauth/authorization', {
        request: query(app, { code_challenge: challengeOf(given) }),
        allow: true,
      })
      .expect(200)
    const code = new URL(allowed.address).searchParams.get('code') ?? ''

    await exchange(app, code, given).expect(200)
    await exchange(app, code, given).expect(400, {
      error: 'invalid_grant',
      error_description: 'The code or the token was used, has expired or does not match.',
    })
  })

  it('refuses a code with the wrong verifier', async () => {
    const app = await register()
    const given = verifier()
    const { body: allowed } = await test.sam
      .post('/api/oauth/authorization', {
        request: query(app, { code_challenge: challengeOf(given) }),
        allow: true,
      })
      .expect(200)
    const code = new URL(allowed.address).searchParams.get('code') ?? ''

    const { body } = await exchange(app, code, verifier()).expect(400)

    expect(body).toMatchObject({ error: 'invalid_grant' })
  })

  it('refuses a grant it does not serve', async () => {
    await test.sam.post('/oauth/token', { grant_type: 'client_credentials' }).expect(400, {
      error: 'unsupported_grant_type',
    })
  })

  it('refreshes, and lets the app try again when the answer was lost', async () => {
    const app = await register()
    const first = await granted(app)
    const second = (await refresh(first.refresh).expect(200)).body
    const third = (await refresh(first.refresh).expect(200)).body

    expect(second.access_token).not.toBe(first.access)
    expect(third.access_token).not.toBe(second.access_token)
    await listTools(second.access_token).expect(200)
  })

  it('keeps the pair it replaced working until the new access token is used', async () => {
    const app = await register()
    const first = await granted(app)

    await refresh(first.refresh).expect(200)
    await listTools(first.access).expect(200)
  })

  it('drops the pair it replaced once the new access token is used', async () => {
    const app = await register()
    const first = await granted(app)
    const second = (await refresh(first.refresh).expect(200)).body

    await listTools(second.access_token).expect(200)

    const ended = await listTools(first.access)

    expect(ended.status).toBe(401)
    expect(ended.headers['www-authenticate']).toContain(
      `resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
    )
  })

  it('ends the app when either token is revoked', async () => {
    const app = await register()
    const pair = await granted(app)

    await test.sam.post('/oauth/revoke', { token: pair.refresh }).expect(200)
    await listTools(pair.access).expect(401)

    const other = await granted(app)

    await test.sam.post('/oauth/revoke', { token: other.access }).expect(200)
    await listTools(other.access).expect(401)
  })

  it('refuses an access token once it has expired', async () => {
    const app = await register()
    const pair = await granted(app)

    test.clock.advance(3601)

    await listTools(pair.access).expect(401, {
      code: 'connection_refused',
      message: 'This connection has ended. Connect the router again in the app.',
    })
  })
})

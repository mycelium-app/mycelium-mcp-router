import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { SESSION_COOKIE, SIGN_IN_COOKIE } from '../constants.js'
import { createTestApp, ORIGIN, type TestApp } from '../testing/test-app.js'

let test: TestApp

beforeAll(async () => {
  test = await createTestApp()
})
afterAll(() => test.close())

const cookieValue = (answered: request.Response, name: string): string => {
  const cookies = answered.headers['set-cookie'] as unknown as string[]
  const wanted = cookies.find((cookie) => cookie.startsWith(`${name}=`)) ?? ''

  return wanted.split(';')[0] ?? ''
}

async function startedSignIn(next = '/'): Promise<{ pending: string; provider: string; authorize: URL }> {
  const started = await request(test.server)
    .get(`/api/auth/sign-in?next=${encodeURIComponent(next)}`)
    .expect(302)
  const provider = String(started.headers['location'])
  const answered = await fetch(provider, { redirect: 'manual' })

  return {
    pending: cookieValue(started, SIGN_IN_COOKIE),
    provider,
    authorize: new URL(String(answered.headers.get('location'))),
  }
}

async function signedIn(next = '/'): Promise<request.Response> {
  const { pending, authorize } = await startedSignIn(next)

  return request(test.server)
    .get(`${authorize.pathname}${authorize.search}`)
    .set('Cookie', pending)
    .expect(302)
}

describe('signing in', () => {
  it('sends the browser to the provider, and back to the page it started from', async () => {
    const { provider } = await startedSignIn('/accounts')

    expect(new URL(provider).origin).toBe(new URL(test.issuer.url).origin)

    const answered = await signedIn('/accounts')

    expect(answered.headers['location']).toBe('/accounts')

    const session = cookieValue(answered, SESSION_COOKIE)
    const me = await request(test.server).get('/api/auth/me').set('Cookie', session).expect(200)

    expect(me.body).toEqual({ name: 'Sam' })
  })

  it('keeps the person it knows, and says who is signed in', async () => {
    const session = cookieValue(await signedIn(), SESSION_COOKIE)
    const me = await request(test.server).get('/api/auth/me').set('Cookie', session).expect(200)

    expect(me.body).toEqual({ name: 'Sam' })
  })

  it.each([
    ['https://elsewhere.example/accounts', '/'],
    ['//elsewhere.example', '/'],
    [`${ORIGIN}//elsewhere.example`, '/elsewhere.example'],
    ['/a/..//elsewhere.example', '/elsewhere.example'],
  ])('never goes to another site after the sign-in, as with %s', async (next, location) => {
    const answered = await signedIn(next)

    expect(answered.headers['location']).toBe(location)
  })

  it('answers 400 when the provider refuses the sign-in', async () => {
    test.issuer.refuses = true
    const { pending, authorize } = await startedSignIn()

    await request(test.server)
      .get(`${authorize.pathname}${authorize.search}`)
      .set('Cookie', pending)
      .expect(400, {
        code: 'sign_in_refused',
        message: 'The identity provider did not sign you in. Start again.',
      })
    test.issuer.refuses = false
  })

  it('answers 400 when the sign-in was started in another browser', async () => {
    const { authorize } = await startedSignIn()

    await request(test.server).get(`${authorize.pathname}${authorize.search}`).expect(400, {
      code: 'sign_in_expired',
      message: 'The sign-in took too long or was opened in another browser. Start again.',
    })
  })

  it('answers 503 when the provider cannot be reached', async () => {
    const unreachable = await createTestApp({ OIDC_ISSUER: 'http://127.0.0.1:49998/' })

    await request(unreachable.server).get('/api/auth/sign-in').expect(503, {
      code: 'provider_unreachable',
      message: 'The identity provider cannot be reached. Try again in a minute.',
    })
    await unreachable.close()
  })

  it('says nobody is signed in without a session', async () => {
    await request(test.server).get('/api/auth/me').expect(401)
  })

  it('signs out, and refuses a sign-out from another site', async () => {
    const session = cookieValue(await signedIn(), SESSION_COOKIE)

    await request(test.server)
      .post('/api/auth/sign-out')
      .set('Cookie', session)
      .set('Origin', ORIGIN)
      .expect(204)
    await request(test.server).get('/api/auth/me').set('Cookie', session).expect(401)

    const other = cookieValue(await signedIn(), SESSION_COOKIE)

    await request(test.server)
      .post('/api/auth/sign-out')
      .set('Cookie', other)
      .set('Origin', 'https://elsewhere.example')
      .expect(403, { code: 'other_site', message: "Make this change from the router's own page." })
  })
})

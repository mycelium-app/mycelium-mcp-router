import { createHash } from 'node:crypto'

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'

import { connectAgent, type TestAgent } from '../testing/agent.js'
import { startStandIn, type SeenRequest, type StandIn } from '../testing/stand-in.js'
import { createTestApp, type TestApp } from '../testing/test-app.js'
import { lastfm } from './lastfm.js'

const API_KEY = 'key-1234'
const SECRET = 'secret-5678'
const SESSION = 'session-abcd'
const SIGN_IN_FIRST = 'Sign in to Last.fm to love tracks and scrobble.'

let revoked = false

function value(parameters: [string, string][], name: string): string | undefined {
  return parameters.find(([key]) => key === name)?.[1]
}

function signedCorrectly(parameters: [string, string][]): boolean {
  const joined = parameters
    .filter(([name]) => name !== 'format' && name !== 'api_sig')
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
    .map(([name, entry]) => `${name}${entry}`)
    .join('')
  const expected = createHash('md5').update(`${joined}${SECRET}`).digest('hex')

  return value(parameters, 'api_sig') === expected
}

let test: TestApp
let standIn: StandIn
let agent: TestAgent

beforeAll(async () => {
  test = await createTestApp({}, { services: [lastfm] })
})

beforeEach(async () => {
  revoked = false
  await test.clear()
  standIn = await startStandIn((app) => {
    app.all('/', (_request, response) => {
      const seen = standIn.seen.at(-1)
      const source = seen?.method === 'POST' ? seen.body.toString() : (seen?.query.toString() ?? '')
      const parameters = [...new URLSearchParams(source).entries()]

      if (value(parameters, 'api_key') !== API_KEY) {
        response.json({ error: 10, message: 'Invalid API key' })

        return
      }

      const name = value(parameters, 'method') ?? ''

      if ((name.startsWith('track.') && name !== 'track.getInfo') || name === 'auth.getSession') {
        if (!signedCorrectly(parameters)) {
          response.json({ error: 13, message: 'Invalid method signature supplied' })

          return
        }

        if (revoked && name !== 'auth.getSession') {
          response.json({ error: 9, message: 'Invalid session key - Please re-authenticate' })

          return
        }
      }

      switch (name) {
        case 'user.getInfo':
          response.json({ user: { name: 'sam' } })
          return
        case 'user.getRecentTracks':
          response.json({
            recenttracks: {
              track: [
                {
                  name: 'Lantern Parade',
                  artist: { '#text': 'Vela Nine' },
                  album: { '#text': 'Slow Meridian' },
                  '@attr': { nowplaying: 'true' },
                },
                {
                  name: 'Ember Quay',
                  artist: { '#text': 'Vela Nine' },
                  album: { '#text': 'Slow Meridian' },
                  date: { uts: '1700000000' },
                },
              ],
            },
          })
          return
        case 'user.getTopArtists':
          response.json({ topartists: { artist: [{ name: 'Vela Nine', playcount: '42' }] } })
          return
        case 'user.getTopTracks':
          response.json({
            toptracks: { track: [{ name: 'Ember Quay', artist: { name: 'Vela Nine' }, playcount: '7' }] },
          })
          return
        case 'track.getInfo':
          response.json({
            track: {
              name: 'Ember Quay',
              artist: { name: 'Vela Nine' },
              listeners: '100',
              playcount: '1000',
              userplaycount: '7',
              userloved: '1',
            },
          })
          return
        case 'auth.getSession':
          if (value(parameters, 'token') === 'token-1') {
            response.json({ session: { name: 'sam', key: SESSION } })
          } else {
            response.json({ error: 4, message: 'Invalid authentication token' })
          }
          return
        case 'track.love':
        case 'track.unlove':
        case 'track.scrobble':
        case 'track.updateNowPlaying':
          response.json({})
          return
        default:
          response.json({ error: 3, message: 'Invalid Method' })
      }
    })
  })
  agent = await connectAgent(test)
  await test.sam
    .post('/api/accounts', {
      kind: 'lastfm',
      name: 'Last.fm',
      address: standIn.url,
      account: 'sam',
      secret: SECRET,
      settings: { api_key: API_KEY },
    })
    .expect(201)
})

afterEach(async () => {
  await agent.close()
  await standIn.close()
})

afterAll(() => test.close())

async function call(tool: string, args: Record<string, unknown> = {}) {
  return agent.call(`last_fm__${tool}`, args)
}

function parametersOf(request: SeenRequest): [string, string][] {
  const source = request.method === 'POST' ? request.body.toString() : request.query.toString()

  return [...new URLSearchParams(source).entries()]
}

function lastSeen(methodName: string): SeenRequest | undefined {
  return standIn.seen.findLast((request) => value(parametersOf(request), 'method') === methodName)
}

async function accountId(): Promise<string> {
  const listed = await test.sam.get('/api/accounts').expect(200)
  const row = listed.body.find((entry: { kind: string }) => entry.kind === 'lastfm')

  return row.id
}

async function signedIn(): Promise<boolean> {
  const listed = await test.sam.get('/api/accounts').expect(200)

  return listed.body.find((entry: { kind: string }) => entry.kind === 'lastfm').signedIn
}

async function signIn(id: string, token: string) {
  const started = await test.sam.post(`/api/accounts/${id}/sign-in`).expect(200)
  const authorise = new URL(started.body.address)

  expect(authorise.host).toBe('www.last.fm')
  expect(authorise.searchParams.get('api_key')).toBe(API_KEY)

  const callback = authorise.searchParams.get('cb') ?? ''
  const state = new URL(callback).searchParams.get('state') ?? ''

  return test.sam.get(`/api/accounts/callback/lastfm?token=${token}&state=${encodeURIComponent(state)}`)
}

describe('lastfm', () => {
  it('reads without signing in', async () => {
    const created = await test.sam
      .post('/api/accounts', {
        kind: 'lastfm',
        name: 'Second',
        address: standIn.url,
        account: 'sam',
        secret: SECRET,
        settings: { api_key: API_KEY },
      })
      .expect(201)

    expect(created.body.settings).toEqual({ api_key: API_KEY })
    expect(created.body.signedIn).toBe(false)

    const recent = await call('get_recent_tracks')
    const playing = await call('get_now_playing')
    const artists = await call('get_top_artists', { period: '7day' })
    const tracks = await call('get_top_tracks')
    const info = await call('get_track_info', { artist: 'Vela Nine', track: 'Ember Quay' })

    expect(JSON.stringify(recent.json)).toContain('Lantern Parade')
    expect(JSON.stringify(recent.json)).toContain('Ember Quay')
    expect(JSON.stringify(playing.json)).toContain('Lantern Parade')
    expect(JSON.stringify(playing.json)).not.toContain('Ember Quay')
    expect(JSON.stringify(artists.json)).toContain('Vela Nine')
    expect(JSON.stringify(tracks.json)).toContain('Ember Quay')
    expect(JSON.stringify(info.json)).toContain('"loved":true')

    const topArtists = lastSeen('user.getTopArtists')
    expect(topArtists && value(parametersOf(topArtists), 'period')).toBe('7day')

    const stored = await test.sam.get('/api/accounts').expect(200)
    expect(stored.text).not.toContain(SECRET)
  })

  it('checks the key on connect and names what is missing', async () => {
    const post = (body: Record<string, unknown>) => test.sam.post('/api/accounts', body)

    const wrongKey = await post({
      kind: 'lastfm',
      name: 'Wrong key',
      address: standIn.url,
      account: 'sam',
      secret: SECRET,
      settings: { api_key: 'wrong-key' },
    }).expect(400)

    expect(wrongKey.body).toMatchObject({
      code: 'service_refused',
      errors: [
        { field: 'api_key', message: 'Last.fm did not accept this API key and username: Invalid API key' },
      ],
    })
    expect(wrongKey.text).not.toContain('wrong-key')
    expect(wrongKey.text).not.toContain(SECRET)

    const noKey = await post({
      kind: 'lastfm',
      name: 'No key',
      address: standIn.url,
      account: 'sam',
      secret: SECRET,
    }).expect(400)

    expect(noKey.body).toMatchObject({
      code: 'settings_invalid',
      errors: [{ field: 'api_key', message: 'Enter your Last.fm API key.' }],
    })

    const noUser = await post({
      kind: 'lastfm',
      name: 'No user',
      address: standIn.url,
      secret: SECRET,
      settings: { api_key: API_KEY },
    }).expect(400)

    expect(noUser.body).toMatchObject({
      code: 'account_required',
      errors: [{ field: 'account', message: 'Enter your Last.fm username.' }],
    })

    const unreachable = await post({
      kind: 'lastfm',
      name: 'Unreachable',
      address: 'http://127.0.0.1:1',
      account: 'sam',
      secret: SECRET,
      settings: { api_key: API_KEY },
    }).expect(400)

    expect(unreachable.body).toMatchObject({
      code: 'service_refused',
      errors: [
        {
          field: 'address',
          message:
            'Last.fm did not accept this API key and username: Mycelium could not reach Last.fm. Try again in a moment.',
        },
      ],
    })
  })

  it('asks to sign in for a write without a session', async () => {
    const result = await call('love_track', { artist: 'Vela Nine', track: 'Ember Quay' })

    expect(result.isError).toBe(true)
    expect(result.text).toBe(SIGN_IN_FIRST)
    expect(lastSeen('track.love')).toBeUndefined()
  })

  it('stores the session from the browser sign-in and signs writes', async () => {
    const id = await accountId()
    const callback = await signIn(id, 'token-1')

    expect([callback.status, callback.headers['location']]).toEqual([302, `/accounts/${id}`])
    expect(await signedIn()).toBe(true)

    const listed = await test.sam.get('/api/accounts').expect(200)
    expect(listed.text).not.toContain(SESSION)

    const loved = await call('love_track', { artist: 'Vela Nine', track: 'Ember Quay' })
    const scrobbled = await call('scrobble', {
      artist: 'Vela Nine',
      track: 'Ember Quay',
      timestamp: 1700000000,
    })

    expect(loved.isError).toBe(false)
    expect(scrobbled.isError).toBe(false)

    const love = lastSeen('track.love')
    expect(love?.method).toBe('POST')
    expect(love && value(parametersOf(love), 'sk')).toBe(SESSION)
    expect(love && value(parametersOf(love), 'api_sig')).toMatch(/^[0-9a-f]{32}$/)

    const scrobble = lastSeen('track.scrobble')
    expect(scrobble && value(parametersOf(scrobble), 'timestamp')).toBe('1700000000')

    expect(lastSeen('auth.getSession')).toBeDefined()

    await test.sam.delete(`/api/accounts/${id}/sign-in`).expect(204)
    expect(await signedIn()).toBe(false)
  })

  it('clears a revoked session and keeps reads working', async () => {
    const id = await accountId()
    await signIn(id, 'token-1').then((response) => expect(response.status).toBe(302))
    revoked = true

    const loved = await call('love_track', { artist: 'Vela Nine', track: 'Ember Quay' })

    expect(loved.isError).toBe(true)
    expect(loved.text).toBe(SIGN_IN_FIRST)

    const recent = await call('get_recent_tracks')
    expect(JSON.stringify(recent.json)).toContain('Lantern Parade')

    expect(await signedIn()).toBe(false)
  })

  it('stores nothing for an expired or rejected sign-in', async () => {
    const unknown = await test.sam
      .get('/api/accounts/callback/lastfm?state=unknown&token=token-1')
      .expect(400)

    expect(unknown.text).toMatch(/expired/)

    const id = await accountId()
    const rejected = await signIn(id, 'bad-token')

    expect(rejected.headers['location']).toBe(`/accounts/${id}`)

    const { body } = await test.sam.get(`/api/accounts/${id}`).expect(200)

    expect(body.lastError).toBe('Last.fm did not give access. Start the sign-in again.')

    expect(await signedIn()).toBe(false)
  })
})

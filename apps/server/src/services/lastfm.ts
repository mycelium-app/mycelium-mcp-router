import { createHash } from 'node:crypto'

import { at, countAt, listAt, numberAt, textAt, trimmedAt } from '../common/values.js'
import { send, Unreachable, type HttpRequest, type Reply } from './http.js'
import { accountField, field, nameField, secretField } from './form.js'
import type { CallContext, Credentials, Service, ToolDefinition, ToolOutput } from './service.js'
import { LoginRefused, ServiceError, SessionRefused } from './service.js'

const DEFAULT_ADDRESS = 'https://ws.audioscrobbler.com/2.0/'
const AUTHORISE_ADDRESS = 'https://www.last.fm/api/auth/'
const DEFAULT_LIMIT = 10
const MAX_LIMIT = 50
const REVOKED = 9
const KEY_REFUSED = 10
const FIELD_OF_CODE: Record<number, string> = { 6: 'account' }
const SIGN_IN_FIRST = 'Sign in to Last.fm to love tracks and scrobble.'
const UNREACHABLE = 'Mycelium could not reach Last.fm. Try again in a moment.'
const WRITE_METHODS: Record<string, string> = {
  love_track: 'track.love',
  unlove_track: 'track.unlove',
  scrobble: 'track.scrobble',
  update_now_playing: 'track.updateNowPlaying',
}

const period = {
  type: 'string',
  enum: ['overall', '7day', '1month', '3month', '6month', '12month'],
  description: 'How far back to look. Defaults to overall.',
}
const limit = {
  type: 'integer',
  description: `How many to return. Defaults to ${DEFAULT_LIMIT}, at most ${MAX_LIMIT}.`,
}
const track: ToolDefinition['inputSchema'] = {
  type: 'object',
  properties: { artist: { type: 'string' }, track: { type: 'string' } },
  required: ['artist', 'track'],
}
const song = track.properties

const tools: ToolDefinition[] = [
  {
    name: 'get_recent_tracks',
    description: 'Get the tracks the account listened to most recently, newest first.',
    inputSchema: { type: 'object', properties: { limit } },
    effect: 'read',
  },
  {
    name: 'get_top_artists',
    description: 'Get the artists the account listened to most.',
    inputSchema: { type: 'object', properties: { period, limit } },
    effect: 'read',
  },
  {
    name: 'get_top_tracks',
    description: 'Get the tracks the account listened to most.',
    inputSchema: { type: 'object', properties: { period, limit } },
    effect: 'read',
  },
  {
    name: 'get_now_playing',
    description: 'Get the track the account is playing now, if any.',
    inputSchema: { type: 'object', properties: {} },
    effect: 'read',
  },
  {
    name: 'get_track_info',
    description: 'Get details of a track, including how often the account played it.',
    inputSchema: track,
    effect: 'read',
  },
  {
    name: 'love_track',
    description: 'Love a track. The person must have signed in to Last.fm.',
    inputSchema: { type: 'object', properties: song, required: ['artist', 'track'] },
    effect: 'write',
  },
  {
    name: 'unlove_track',
    description: 'Remove a track from the loved tracks. The person must have signed in to Last.fm.',
    inputSchema: { type: 'object', properties: song, required: ['artist', 'track'] },
    effect: 'write',
  },
  {
    name: 'scrobble',
    description: 'Record that a track was played. The person must have signed in to Last.fm.',
    inputSchema: {
      type: 'object',
      properties: {
        artist: { type: 'string' },
        track: { type: 'string' },
        timestamp: {
          type: 'integer',
          description: 'When playback started, in Unix seconds. Defaults to now.',
        },
      },
      required: ['artist', 'track'],
    },
    effect: 'write',
  },
  {
    name: 'update_now_playing',
    description: 'Set the track shown as playing now. The person must have signed in to Last.fm.',
    inputSchema: { type: 'object', properties: song, required: ['artist', 'track'] },
    effect: 'write',
  },
]

export const lastfm: Service = {
  kind: 'lastfm',
  title: 'Last.fm',
  icon: [
    'M2 12a10 10 0 1 0 20 0a10 10 0 1 0 -20 0',
    'M6 12c0-1.7.7-3.2 1.8-4.2',
    'M10 12a2 2 0 1 0 4 0a2 2 0 1 0 -4 0',
    'M18 12c0 1.7-.7 3.2-1.8 4.2',
  ],
  rows: [
    [nameField()],
    [accountField('Username', 'Enter the username')],
    [field({ key: 'api_key', label: 'API key', kind: 'secret', missing: 'Enter the API key' })],
    [secretField('Shared secret', 'Enter the shared secret')],
  ],
  accountLabel: 'Username',
  needsAddress: true,
  defaultAddress: DEFAULT_ADDRESS,
  accountPrompt: 'Enter your Last.fm username.',
  secretPrompt: 'Enter your Last.fm shared secret.',
  secretSettings: [],
  tools,
  signIn: {
    stateLabel: 'Loving and scrobbling',
    required: SIGN_IN_FIRST,
    address: (credentials, callback, state) => {
      const authorise = new URL(AUTHORISE_ADDRESS)

      authorise.searchParams.append('api_key', apiKey(credentials))
      authorise.searchParams.append('cb', `${callback}?state=${state}`)

      return authorise.toString()
    },
    finish: async (credentials, query) => {
      const token = query.get('token')

      if (!token) {
        throw new ServiceError('Last.fm did not sign you in. Start the sign-in again.')
      }

      let body: unknown

      try {
        body = await sendApi(credentials, 'auth.getSession', [['token', token]], true, false)
      } catch {
        throw new ServiceError('Last.fm did not give access. Start the sign-in again.')
      }

      const key = textAt(body, 'session', 'key')

      if (!key) {
        throw new ServiceError('Last.fm did not give access. Start the sign-in again.')
      }

      return { access: key, refresh: null, expiresAt: null }
    },
  },
  readSettings: (settings) => {
    const key = typeof settings['api_key'] === 'string' ? settings['api_key'].trim() : ''

    if (!key) {
      throw new ServiceError('Enter your Last.fm API key.', 'api_key')
    }

    return { api_key: key }
  },
  verify: async (credentials) => {
    try {
      await sendApi(credentials, 'user.getInfo', [['user', credentials.account]], false, false)
    } catch (error) {
      if (error instanceof ServiceError) {
        throw new ServiceError(
          `Last.fm did not accept this API key and username: ${error.message}`,
          error.field,
        )
      }

      if (error instanceof SessionRefused) {
        throw new ServiceError(`Last.fm did not accept this API key and username: ${error.message}`)
      }

      throw error
    }

    return {}
  },
  call: (context, tool, args) => callTool(context, tool, args),
}

function apiKey(credentials: Credentials): string {
  return textAt(credentials.settings, 'api_key') ?? ''
}

function signature(parameters: [string, string][], secret: string): string {
  const joined = parameters
    .filter(([name]) => name !== 'format')
    .sort((left, right) => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
    .map(([name, value]) => `${name}${value}`)
    .join('')

  return createHash('md5').update(`${joined}${secret}`).digest('hex')
}

async function sendApi(
  credentials: Credentials,
  method: string,
  extra: [string, string][],
  signed: boolean,
  post: boolean,
): Promise<unknown> {
  const parameters: [string, string][] = [['method', method], ['api_key', apiKey(credentials)], ...extra]

  if (signed) {
    parameters.push(['api_sig', signature(parameters, credentials.secret)])
  }

  parameters.push(['format', 'json'])

  let request: HttpRequest

  if (post) {
    request = {
      url: credentials.address,
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(parameters).toString(),
    }
  } else {
    const url = new URL(credentials.address)

    for (const [name, value] of parameters) {
      url.searchParams.append(name, value)
    }

    request = { url: url.toString(), method: 'GET' }
  }

  let reply: Reply

  try {
    reply = await send(request)
  } catch (error) {
    if (error instanceof Unreachable) {
      throw new ServiceError(UNREACHABLE, 'address')
    }

    throw error
  }

  const body = reply.json

  if (typeof body !== 'object' || body === null) {
    throw new ServiceError(UNREACHABLE, 'address')
  }

  const code = numberAt(body, 'error')

  if (code !== undefined) {
    const message = textAt(body, 'message') ?? 'Last.fm refused the request.'

    if (code === REVOKED) {
      throw new SessionRefused(message)
    }

    if (code === KEY_REFUSED) {
      throw new LoginRefused(message, 'api_key')
    }

    throw new ServiceError(message, FIELD_OF_CODE[code])
  }

  return body
}

function limitOf(args: unknown): string {
  return String(Math.min(Math.max(countAt(args, 'limit') ?? DEFAULT_LIMIT, 1), MAX_LIMIT))
}

function textArgument(args: unknown, key: string): string {
  const value = trimmedAt(args, key)

  if (value === undefined) {
    throw new ServiceError(`Give the ${key}.`)
  }

  return value
}

function trackOf(track: unknown): Record<string, unknown> {
  return {
    artist: textAt(track, 'artist', '#text') ?? textAt(track, 'artist', 'name'),
    track: at(track, 'name'),
    album: at(track, 'album', '#text'),
    playing_now: textAt(track, '@attr', 'nowplaying') === 'true',
    played_at: at(track, 'date', 'uts'),
    play_count: at(track, 'playcount'),
  }
}

function listed(body: unknown, container: string, item: string): Record<string, unknown>[] {
  return listAt(body, container, item).map(trackOf)
}

async function writeTrack(context: CallContext, tool: string, args: unknown): Promise<ToolOutput> {
  const credentials = context.credentials
  const method = WRITE_METHODS[tool]

  if (!method) {
    throw new ServiceError(`Last.fm has no tool called ${tool}.`)
  }

  const session = credentials.session

  if (!session) {
    throw new ServiceError(SIGN_IN_FIRST)
  }

  const parameters: [string, string][] = [
    ['artist', textArgument(args, 'artist')],
    ['track', textArgument(args, 'track')],
    ['sk', session],
  ]

  if (tool === 'scrobble') {
    const timestamp = countAt(args, 'timestamp') ?? Math.floor(Date.now() / 1000)

    parameters.push(['timestamp', String(timestamp)])
  }

  await sendApi(credentials, method, parameters, true, true)

  return { json: { done: true } }
}

async function callTool(context: CallContext, tool: string, args: unknown): Promise<ToolOutput> {
  const credentials = context.credentials
  const user: [string, string] = ['user', credentials.account]

  switch (tool) {
    case 'get_recent_tracks': {
      const body = await sendApi(
        credentials,
        'user.getRecentTracks',
        [user, ['limit', limitOf(args)]],
        false,
        false,
      )

      return { json: listed(body, 'recenttracks', 'track') }
    }
    case 'get_now_playing': {
      const body = await sendApi(credentials, 'user.getRecentTracks', [user, ['limit', '1']], false, false)
      const tracks = listed(body, 'recenttracks', 'track')
      const playing = tracks.find((track) => track['playing_now'] === true) ?? null

      return { json: { now_playing: playing } }
    }
    case 'get_top_artists':
    case 'get_top_tracks': {
      const period = textAt(args, 'period') ?? 'overall'
      const top =
        tool === 'get_top_artists'
          ? { method: 'user.getTopArtists', container: 'topartists', item: 'artist' }
          : { method: 'user.getTopTracks', container: 'toptracks', item: 'track' }
      const body = await sendApi(
        credentials,
        top.method,
        [user, ['period', period], ['limit', limitOf(args)]],
        false,
        false,
      )
      const entries = listAt(body, top.container, top.item)

      return {
        json: entries.map((entry) => ({
          name: at(entry, 'name'),
          artist: at(entry, 'artist', 'name'),
          play_count: at(entry, 'playcount'),
        })),
      }
    }
    case 'get_track_info': {
      const body = await sendApi(
        credentials,
        'track.getInfo',
        [
          ['artist', textArgument(args, 'artist')],
          ['track', textArgument(args, 'track')],
          ['username', credentials.account],
        ],
        false,
        false,
      )
      const info = at(body, 'track')

      return {
        json: {
          artist: at(info, 'artist', 'name'),
          track: at(info, 'name'),
          listeners: at(info, 'listeners'),
          play_count: at(info, 'playcount'),
          your_play_count: at(info, 'userplaycount'),
          loved: at(info, 'userloved') === '1',
        },
      }
    }
    case 'love_track':
    case 'unlove_track':
    case 'scrobble':
    case 'update_now_playing':
      return writeTrack(context, tool, args)
    default:
      throw new ServiceError(`Last.fm has no tool called ${tool}.`)
  }
}

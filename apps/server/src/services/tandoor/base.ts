import { at, countAt, textAt, trimmedAt } from '../../common/values.js'
import { FormData } from 'undici'

import { send as httpSend, Unreachable, type HttpRequest, type Reply } from '../http.js'
import type { Credentials } from '../service.js'
import { LoginRefused, ServiceError } from '../service.js'

export const DEFAULT_LIMIT = 20
export const MAX_LIMIT = 100
export const CHECK_PATH = 'space/'

export function failure(kind: 'unreachable' | 'refused' | 'other', message: string): ServiceError {
  return new ServiceError(message, kind === 'refused' ? 'secret' : 'address')
}

export function hostOf(address: string): string {
  try {
    return new URL(address).hostname
  } catch {
    return address
  }
}

function base(credentials: Credentials): string {
  return credentials.address.replace(/\/+$/, '')
}

export function limitOf(args: unknown): number {
  return Math.min(Math.max(countAt(args, 'limit') ?? DEFAULT_LIMIT, 1), MAX_LIMIT)
}

export function named(value: string): { name: string } {
  return { name: value }
}

export function items(body: unknown): unknown[] {
  if (Array.isArray(body)) {
    return body
  }

  const results = at(body, 'results')

  return Array.isArray(results) ? results : []
}

export function withName(candidates: unknown[], name: string): unknown {
  const wanted = name.toLowerCase()

  return candidates.find((candidate) => textAt(candidate, 'name')?.toLowerCase() === wanted)
}

export function chooseByName(candidates: unknown[], name: string, what: string): unknown {
  const found = withName(candidates, name)

  if (found === undefined) {
    const names = candidates
      .map((candidate) => textAt(candidate, 'name'))
      .filter((entry) => entry !== undefined)

    throw failure('other', `Tandoor has no ${what} called ${name}. Use one of: ${names.join(', ')}.`)
  }

  return found
}

export async function send(
  credentials: Credentials,
  method: string,
  path: string,
  options: { json?: unknown; form?: FormData } = {},
): Promise<unknown> {
  const host = hostOf(credentials.address)
  const headers: Record<string, string> = {
    authorization: `Bearer ${credentials.secret}`,
    accept: 'application/json',
  }
  const httpRequest: HttpRequest = { url: `${base(credentials)}/api/${path}`, method, headers }

  if (options.json !== undefined) {
    headers['content-type'] = 'application/json'
    httpRequest.body = JSON.stringify(options.json)
  }

  if (options.form !== undefined) {
    httpRequest.body = options.form
  }

  let reply: Reply

  try {
    reply = await httpSend(httpRequest)
  } catch (error) {
    if (error instanceof Unreachable) {
      throw failure('unreachable', `Could not reach ${host}. Check the address and that Tandoor is running.`)
    }

    throw error
  }

  const status = reply.status
  const body = reply.json

  if (status === 401 || status === 403) {
    const text = `${host} did not accept the API token. Check the token has the scope read write and has not expired, or create a new one in Tandoor under Settings, then API.`
    const isAccepted = status === 403 && path !== CHECK_PATH && (await accepts(credentials))

    throw isAccepted ? failure('refused', text) : new LoginRefused(text)
  }

  if (status === 404) {
    throw failure('other', 'Tandoor has no entry with that id.')
  }

  if (!(status >= 200 && status < 300)) {
    const detail = at(body, 'detail')
    let reason: string

    if (typeof detail === 'string') {
      reason = detail
    } else if (typeof body === 'object' && body !== null && Object.keys(body).length > 0) {
      reason = JSON.stringify(body)
    } else {
      reason = `status ${status}`
    }

    throw failure('other', `Tandoor answered with an error: ${reason}`)
  }

  return body
}

function accepts(credentials: Credentials): Promise<boolean> {
  return send(credentials, 'GET', CHECK_PATH).then(
    () => true,
    (error: unknown) => !(error instanceof LoginRefused),
  )
}

export function textArgument(args: unknown, key: string, message: string): string {
  const value = trimmedAt(args, key)

  if (value === undefined) {
    throw failure('other', message)
  }

  return value
}

export function idArgument(args: unknown, key: string, message: string): number {
  const id = countAt(args, key)

  if (id === undefined) {
    throw failure('other', message)
  }

  return id
}

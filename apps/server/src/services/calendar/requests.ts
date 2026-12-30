import { basicAuth, send, Unreachable, type HttpRequest, type Reply as HttpReply } from '../http.js'
import type { Credentials } from '../service.js'
import { LoginRefused, ServiceError } from '../service.js'
import { attempt } from './times.js'

const REDIRECT_HOPS = 5
const BODY_LIMIT = 16 * 1024 * 1024

export type FailureKind = 'rejected' | 'unreachable' | 'not-caldav' | 'no-calendars'

export class Failure extends Error {
  constructor(
    readonly kind: FailureKind,
    readonly reason = '',
  ) {
    super(kind)
  }
}

export function hostOf(address: string): string {
  try {
    return new URL(address).hostname || address
  } catch {
    return address
  }
}

export function failureText(failure: Failure, credentials: Credentials): string {
  const host = hostOf(credentials.address)

  switch (failure.kind) {
    case 'rejected':
      return `${host} did not accept the username or app password. Check them, or create a new app password.`
    case 'unreachable':
      return `Could not reach ${host}: ${failure.reason}. Check the address and that the server is running.`
    case 'not-caldav':
      return `${host} does not look like a CalDAV server. Enter the address your calendar provider gives for CalDAV.`
    case 'no-calendars':
      return `Signed in to ${host}, but found no calendars for ${credentials.account}. Check the address points at your calendar server.`
  }
}

export function failureError(failure: Failure, credentials: Credentials): ServiceError {
  const text = failureText(failure, credentials)

  return failure.kind === 'rejected' ? new LoginRefused(text) : new ServiceError(text, 'address')
}

export type Reply = { status: number; url: string; etag: string | null; body: string }

async function sendOnce(
  credentials: Credentials,
  method: string,
  url: string,
  headers: Record<string, string>,
  body: string | null,
): Promise<Reply> {
  let target = url
  const origin = new URL(url).origin

  for (let hop = 0; hop <= REDIRECT_HOPS; hop += 1) {
    const requestHeaders = { ...headers }

    if (new URL(target).origin === origin) {
      requestHeaders['authorization'] = basicAuth(credentials.account, credentials.secret)
    }

    const httpRequest: HttpRequest = { url: target, method, headers: requestHeaders }

    if (body !== null) {
      httpRequest.body = body
    }

    let reply: HttpReply

    try {
      reply = await send(httpRequest)
    } catch (error) {
      if (error instanceof Unreachable) {
        throw new Failure('unreachable', error.message)
      }

      throw error
    }

    const location = reply.headers.get('location')

    if (location !== null && reply.status >= 300 && reply.status < 400) {
      const next = attempt(() => new URL(location, target).toString())

      if (next !== null) {
        target = next
        continue
      }
    }

    return {
      status: reply.status,
      url: target,
      etag: reply.headers.get('etag'),
      body: reply.body.toString('utf8'),
    }
  }

  throw new Failure('unreachable', 'it redirected too many times')
}

export async function request(
  credentials: Credentials,
  method: string,
  url: string,
  headers: Record<string, string>,
  body: string | null,
): Promise<Reply> {
  let response = await sendOnce(credentials, method, url, headers, body)

  if (response.status === 401 && response.url !== url) {
    response = await sendOnce(credentials, method, response.url, headers, body)
  }

  if (response.status === 401) {
    throw new Failure('rejected')
  }

  if (Buffer.byteLength(response.body, 'utf8') > BODY_LIMIT) {
    throw new Failure('unreachable', 'its reply was larger than 16 MiB')
  }

  return response
}

export function propfind(credentials: Credentials, url: string, depth: string, body: string): Promise<Reply> {
  return request(
    credentials,
    'PROPFIND',
    url,
    { depth, 'content-type': 'application/xml; charset=utf-8' },
    body,
  )
}

import { Buffer } from 'node:buffer'
import { lookup } from 'node:dns'
import { BlockList, isIP, type LookupFunction } from 'node:net'

import { Agent, type BodyInit, fetch } from 'undici'

import { MOST_REPLY_BYTES, REQUEST_TIMEOUT_MS } from '../constants.js'

export type Reply = { status: number; url: string; headers: Headers; body: Buffer; json: unknown }

export type HttpRequest = {
  url: string
  method?: string
  headers?: Record<string, string>
  body?: BodyInit
  timeoutMs?: number
}

export class Unreachable extends Error {}

const refused = new BlockList()
refused.addSubnet('169.254.0.0', 16, 'ipv4')
refused.addSubnet('224.0.0.0', 4, 'ipv4')
refused.addAddress('0.0.0.0', 'ipv4')
refused.addAddress('255.255.255.255', 'ipv4')
refused.addSubnet('fe80::', 10, 'ipv6')
refused.addSubnet('ff00::', 8, 'ipv6')
refused.addAddress('::', 'ipv6')
refused.addAddress('fd00:ec2::254', 'ipv6')

export function isRefusedAddress(address: string): boolean {
  return refused.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4')
}

export const guardedLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (error, addresses) => {
    const allowed = error ? [] : addresses.filter(({ address }) => !isRefusedAddress(address))
    const first = allowed[0]

    if (error || !first) {
      callback(error ?? new Error('That address is not allowed.'), '', 0)
    } else if (options.all) {
      callback(null, allowed)
    } else {
      callback(null, first.address, first.family)
    }
  })
}

export const agent = new Agent({ connect: { lookup: guardedLookup } })

export function basicAuth(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`).toString('base64')}`
}

export async function send(request: HttpRequest): Promise<Reply> {
  const host = new URL(request.url).hostname.replace(/^\[|\]$/g, '')

  if (isIP(host) && isRefusedAddress(host)) {
    throw new Unreachable('it is a link-local or metadata address')
  }

  try {
    const response = await fetch(request.url, {
      method: request.method ?? 'GET',
      headers: request.headers ?? {},
      body: request.body ?? null,
      redirect: 'manual',
      signal: AbortSignal.timeout(request.timeoutMs ?? REQUEST_TIMEOUT_MS),
      dispatcher: agent,
    })
    const chunks: Uint8Array[] = []
    let length = 0

    for await (const chunk of response.body ?? []) {
      length += chunk.length

      if (length > MOST_REPLY_BYTES) {
        throw new Unreachable('its reply was too large')
      }

      chunks.push(chunk)
    }

    const body = Buffer.concat(chunks)

    return {
      status: response.status,
      url: request.url,
      headers: new Headers([...response.headers]),
      body,
      json: parsed(body),
    }
  } catch (error) {
    throw error instanceof Unreachable ? error : new Unreachable('it did not answer')
  }
}

export function isSuccess(reply: Reply): boolean {
  return reply.status >= 200 && reply.status < 300
}

export function parsed(body: Buffer | string): unknown {
  try {
    return JSON.parse(body.toString())
  } catch {
    return null
  }
}

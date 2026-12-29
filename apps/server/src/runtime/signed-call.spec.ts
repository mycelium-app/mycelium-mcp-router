import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

import { NETWORK, PUBLIC_KEY, signCall } from '../testing/signing.js'
import { canonicalJson, hashArguments, verifyCall } from './signed-call.js'

describe('the published test vectors', async () => {
  const vectors = JSON.parse(
    await readFile(new URL('../../../../docs/signed-call-vectors.json', import.meta.url), 'utf8'),
  )

  it.each<{ name: string; arguments: unknown; canonical: string; hash: string }>(vectors.arguments)(
    'hash $name',
    (vector) => {
      expect(canonicalJson(vector.arguments)).toBe(vector.canonical)
      expect(hashArguments(vector.arguments)).toBe(vector.hash)
    },
  )

  it.each<{ name: string; token: string; accepted: boolean; accounts?: string[] }>(vectors.calls)(
    'verify $name',
    async (vector) => {
      const call = await verifyCall(vector.token, {
        purpose: 'chat',
        network: vectors.network,
        audience: vectors.audience,
        tool: vectors.tool,
        args: vectors.arguments[0].arguments,
        publicKeys: [vectors.publicKey],
        now: new Date(vectors.now),
      })

      expect(call !== undefined).toBe(vector.accepted)
      expect(call?.accounts ?? []).toEqual(vector.accounts ?? [])
    },
  )
})

describe('the test vectors for managing accounts', async () => {
  const vectors = JSON.parse(
    await readFile(new URL('../../../../docs/accounts-call-vectors.json', import.meta.url), 'utf8'),
  )

  it.each<{
    name: string
    at: 'accounts' | 'mcp'
    audience: string
    tool: string
    arguments: unknown
    token: string
    accepted: boolean
  }>(vectors.calls)('verify $name', async (vector) => {
    const call = await verifyCall(vector.token, {
      purpose: vector.at === 'mcp' ? 'chat' : 'accounts',
      network: vectors.network,
      audience: vector.audience,
      tool: vector.tool,
      args: vector.arguments,
      publicKeys: [vectors.publicKey],
      now: new Date(vectors.now),
    })

    expect(call !== undefined).toBe(vector.accepted)
  })
})

describe('the test vectors for mentions', async () => {
  const vectors = JSON.parse(
    await readFile(new URL('../../../../docs/mentions-vectors.json', import.meta.url), 'utf8'),
  )

  it.each<{ name: string; token: string; accepted: boolean }>(vectors.openings)(
    'verify $name',
    async (vector) => {
      const call = await verifyCall(vector.token, {
        purpose: 'accounts',
        network: vectors.network,
        audience: vectors.audience,
        tool: vectors.tool,
        args: {},
        publicKeys: [vectors.publicKey],
        now: new Date(vectors.now),
      })

      expect(call !== undefined).toBe(vector.accepted)
    },
  )
})

it('accepts a call signed with any of the keys, so that a key can be replaced', async () => {
  const now = new Date('2027-01-04T12:00:00Z')
  const other = { ...PUBLIC_KEY, x: 'PUAXw-hDiVqStwqnTRt-vJyYLM8uxJaMwM1V8Sr0Zgw' }
  const expected = { purpose: 'chat', network: NETWORK, tool: 'read', args: {}, now } as const
  const audience = 'https://router.example.com/mcp'
  const token = signCall({ tool: 'read', args: {}, audience, now })

  expect(await verifyCall(token, { ...expected, audience, publicKeys: [other, PUBLIC_KEY] })).toBeDefined()
  expect(await verifyCall(token, { ...expected, audience, publicKeys: [other] })).toBeUndefined()
})

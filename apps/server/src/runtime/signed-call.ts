import { createHash } from 'node:crypto'

import { calculateJwkThumbprint, decodeProtectedHeader, importJWK, type JWK, jwtVerify } from 'jose'
import { z } from 'zod'

import { ACCOUNTS_PURPOSE, CLOCK_TOLERANCE_SECONDS, LONGEST_CALL_SECONDS } from '../constants.js'

const common = {
  iat: z.number(),
  exp: z.number(),
  jti: z.string().min(16).max(200),
  tool: z.string().min(1),
  args: z.string().min(1),
}
const absent = z.never().optional()

const claims = {
  chat: z.object({
    ...common,
    purpose: absent,
    group: z.string().min(1).max(200).nullable(),
    chat: z.string().min(1).max(200),
    agent: z.string().trim().min(1).max(200),
    accounts: z.array(z.uuid()).default([]),
  }),
  accounts: z.object({
    ...common,
    purpose: z.literal(ACCOUNTS_PURPOSE),
    group: absent,
    chat: absent,
    agent: absent,
    accounts: absent,
  }),
}

export type CallPurpose = keyof typeof claims

export type SignedCall = { id: string; keyId: string; expiresAt: Date; accounts: string[] }

export type ExpectedCall = {
  purpose: CallPurpose
  network: string
  audience: string
  tool: string
  args: unknown
  publicKeys: JWK[]
  now: Date
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(',')}]`
  }

  if (typeof value === 'object' && value !== null) {
    const fields = Object.entries(value)
      .filter(([, field]) => field !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : 1))
      .map(([name, field]) => `${JSON.stringify(name)}:${canonicalJson(field)}`)

    return `{${fields.join(',')}}`
  }

  return JSON.stringify(value)
}

export function hashArguments(args: unknown): string {
  return createHash('sha256').update(canonicalJson(args)).digest('base64url')
}

function keyIdOf(token: string): string | undefined {
  try {
    return decodeProtectedHeader(token).kid
  } catch {
    return undefined
  }
}

export async function verifyCall(token: string, expected: ExpectedCall): Promise<SignedCall | undefined> {
  const keyId = keyIdOf(token)
  const thumbprints = await Promise.all(expected.publicKeys.map((key) => calculateJwkThumbprint(key)))
  const publicKey = expected.publicKeys[thumbprints.findIndex((thumbprint) => thumbprint === keyId)]

  if (!keyId || !publicKey) {
    return undefined
  }

  const payload = await importJWK(publicKey, 'EdDSA')
    .then((key) =>
      jwtVerify(token, key, {
        algorithms: ['EdDSA'],
        issuer: expected.network,
        audience: expected.audience,
        clockTolerance: CLOCK_TOLERANCE_SECONDS,
        maxTokenAge: LONGEST_CALL_SECONDS,
        currentDate: expected.now,
      }),
    )
    .then(
      (verified) => claims[expected.purpose].safeParse(verified.payload).data,
      () => undefined,
    )

  if (
    !payload ||
    payload.exp - payload.iat > LONGEST_CALL_SECONDS ||
    payload.tool !== expected.tool ||
    payload.args !== hashArguments(expected.args)
  ) {
    return undefined
  }

  return {
    id: payload.jti,
    keyId,
    expiresAt: new Date((payload.exp + CLOCK_TOLERANCE_SECONDS) * 1000),
    accounts: payload.accounts ?? [],
  }
}

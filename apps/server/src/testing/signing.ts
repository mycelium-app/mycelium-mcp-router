import { createHash, createPrivateKey, randomUUID, sign } from 'node:crypto'

import { hashArguments } from '../runtime/signed-call.js'
import { ACCOUNTS_PATH, ACCOUNTS_PURPOSE, MCP_PATH } from '../constants.js'
import { ORIGIN } from './test-app.js'

export const PUBLIC_KEY = {
  kty: 'OKP',
  crv: 'Ed25519',
  x: '11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo',
} as const
const PRIVATE_KEY = { ...PUBLIC_KEY, d: 'nWGxne_9WmC6hEr0kuwsxERJxWl7MmkZcDusAxyuf2A' }

export const NETWORK = 'harbour'
export const TOKEN = 'an-invented-token-for-tests-only-0123456789abcdef'

export type CallToSign = {
  tool: string
  args: unknown
  now: Date
  group?: string | null
  chat?: string
  agent?: string
  accounts?: string[]
  id?: string
  seconds?: number
  audience?: string
  network?: string
  keyId?: string
}

const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
const thumbprint = createHash('sha256')
  .update(JSON.stringify({ crv: PUBLIC_KEY.crv, kty: PUBLIC_KEY.kty, x: PUBLIC_KEY.x }))
  .digest('base64url')
const privateKey = createPrivateKey({ key: PRIVATE_KEY, format: 'jwk' })

function signed(
  call: Omit<CallToSign, 'group' | 'chat' | 'agent'>,
  audience: string,
  claims: object,
): string {
  const issuedAt = Math.floor(call.now.getTime() / 1000)
  const content = [
    encoded({ alg: 'EdDSA', kid: call.keyId ?? thumbprint }),
    encoded({
      ...claims,
      tool: call.tool,
      args: hashArguments(call.args),
      iss: call.network ?? NETWORK,
      aud: call.audience ?? `${ORIGIN}${audience}`,
      iat: issuedAt,
      exp: issuedAt + (call.seconds ?? 60),
      jti: call.id ?? randomUUID(),
    }),
  ].join('.')

  return `${content}.${sign(null, Buffer.from(content), privateKey).toString('base64url')}`
}

export function signCall(call: CallToSign): string {
  return signed(call, MCP_PATH, {
    group: call.group === undefined ? 'g-work' : call.group,
    chat: call.chat ?? 'chat-1',
    agent: call.agent ?? 'Release captain',
    accounts: call.accounts,
  })
}

export function signAccountsCall(call: Omit<CallToSign, 'group' | 'chat' | 'agent'>): string {
  return signed(call, ACCOUNTS_PATH, { purpose: ACCOUNTS_PURPOSE })
}

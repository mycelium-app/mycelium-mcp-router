import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'

export function newToken(): string {
  return randomBytes(32).toString('base64url')
}

export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex')
}

function signature(secret: string, purpose: string, value: string): string {
  return createHmac('sha256', secret).update(`${purpose}:${value}`).digest('base64url')
}

export function seal(secret: string, purpose: string, content: unknown): string {
  const value = Buffer.from(JSON.stringify(content)).toString('base64url')

  return `${value}.${signature(secret, purpose, value)}`
}

export function unseal(secret: string, purpose: string, sealed: string): unknown {
  const [value = '', given = ''] = sealed.split('.')
  const expected = Buffer.from(signature(secret, purpose, value))
  const actual = Buffer.from(given)

  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return undefined
  }

  return JSON.parse(Buffer.from(value, 'base64url').toString())
}

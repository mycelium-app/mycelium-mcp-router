import { createHmac, timingSafeEqual } from 'node:crypto'

function signature(key: Buffer, purpose: string, value: string): string {
  return createHmac('sha256', key).update(`${purpose}:${value}`).digest('base64url')
}

export function seal(key: Buffer, purpose: string, content: unknown): string {
  const value = Buffer.from(JSON.stringify(content)).toString('base64url')

  return `${value}.${signature(key, purpose, value)}`
}

export function unseal(key: Buffer, purpose: string, sealed: string): unknown {
  const [value = '', given = ''] = sealed.split('.')
  const expected = Buffer.from(signature(key, purpose, value))
  const actual = Buffer.from(given)

  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return undefined
  }

  return JSON.parse(Buffer.from(value, 'base64url').toString())
}

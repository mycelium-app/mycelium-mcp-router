import { randomUUID } from 'node:crypto'

import { expect, it } from 'vitest'

import type { Config } from '../config/config.js'
import { SealingService } from './sealing.js'

const withKey = (fill: number) => new SealingService({ sealingKey: Buffer.alloc(32, fill) } as Config)
const place = { accountId: randomUUID(), field: 'secret' } as const

it('opens what it sealed, and seals the same login differently each time', () => {
  const sealing = withKey(1)
  const sealed = sealing.seal(place, 'invented-login')

  expect(sealing.open(place, sealed)).toBe('invented-login')
  expect(sealed).not.toContain(Buffer.from('invented-login').toString('base64'))
  expect(sealing.seal(place, 'invented-login')).not.toBe(sealed)
})

it.each([
  ['with another key', withKey(2), place],
  ['for another account', withKey(1), { ...place, accountId: randomUUID() }],
  ['in another field', withKey(1), { ...place, field: 'session' } as const],
])('does not open a login %s', (_, sealing, from) => {
  const sealed = withKey(1).seal(place, 'invented-login')

  expect(() => sealing.open(from, sealed)).toThrow()
})
